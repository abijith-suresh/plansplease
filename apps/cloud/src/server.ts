import { once } from "node:events";
import { createServer } from "node:http";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Sql } from "postgres";
import { APP_CSS, getFontAsset, WORKSPACE_JS } from "./assets.ts";
import { type CloudSession, createCloudAuth } from "./auth.ts";
import {
  cliTokenHash,
  issueCliCredential,
  parseCliAuthorization,
  revokeCliCredential,
} from "./cli-credentials.ts";
import { createCliDocumentRoutes } from "./cli-documents.ts";
import { type CloudAppConfig, loadCloudAppConfig } from "./config.ts";
import {
  derivePreviewSigningKey,
  hasPreviewTraversal,
  openDocumentPreview,
  previewNotFound,
  serveDocumentPreview,
} from "./document-preview.ts";
import { deleteDocument, listDocuments } from "./documents.ts";
import { createHostedMcpHandler } from "./hosted-mcp.ts";
import { migrate } from "./migrate.ts";
import {
  renderCliAuthorizationPage,
  renderErrorPage,
  renderMcpConsentPage,
  renderSignInPage,
  renderWorkspacePage,
} from "./pages.ts";

const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' https:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function assetResponse(
  body: string | Uint8Array<ArrayBuffer>,
  contentType: string,
  maxAge = 300
): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": `public, max-age=${maxAge}`,
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
    },
  });
}

function errorResponse(
  status: number,
  title: string,
  message: string,
  options?: { readonly backHref?: string; readonly backLabel?: string }
): Response {
  return htmlResponse(renderErrorPage({ status, title, message, ...options }), status);
}

// Browser navigations get a styled page; API, MCP and CLI clients keep Hono's
// plain-text defaults.
function wantsHtml(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

function htmlResponse(html: string, status = 200, signedOAuthQuery?: string): Response {
  const redirectUri = new URLSearchParams(signedOAuthQuery).get("redirect_uri");
  const callback = redirectUri ? URL.parse(redirectUri) : null;
  const callbackSource = callback?.origin === "null" ? callback.protocol : callback?.origin;
  // Some browsers apply form-action to the 303 after the same-origin OAuth form POST.
  const csp =
    callbackSource && !/[\s;,]/.test(callbackSource)
      ? PAGE_CSP.replace("form-action 'self'", `form-action 'self' ${callbackSource}`)
      : PAGE_CSP;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": csp,
      "referrer-policy": "same-origin",
    },
  });
}

function redirectResponse(
  location: string,
  status: 302 | 303 = 302,
  cookies: readonly string[] = []
): Response {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
  });
  for (const cookie of cookies) {
    headers.append("set-cookie", cookie);
  }
  return new Response(null, { status, headers });
}

function isTrustedSameOriginPost(request: Request, trustedOrigin: string): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }

  const origin = request.headers.get("origin");
  if (origin !== null) {
    if (origin === "null" || !URL.canParse(origin)) return false;
    return new URL(origin).origin === trustedOrigin;
  }

  const referer = request.headers.get("referer");
  if (referer !== null) {
    if (!URL.canParse(referer)) return false;
    return new URL(referer).origin === trustedOrigin;
  }

  return !request.headers.has("cookie") && !secFetchSite;
}

async function extractAuthError(response: Response, fallback: string): Promise<string> {
  try {
    const payload = (await response.json()) as { message?: unknown };
    if (typeof payload.message === "string" && payload.message.trim()) {
      return payload.message.trim();
    }
  } catch {
    // Ignore non-JSON error responses.
  }
  return fallback;
}

async function oauthRedirectLocation(response: Response): Promise<string | null> {
  const location = response.headers.get("location");
  if (location) return location;
  if (!response.ok) return null;
  const result = (await response.json()) as { redirect?: unknown; url?: unknown };
  return result.redirect === true && typeof result.url === "string" ? result.url : null;
}

function formField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

export function createApp(sql: Sql, config: CloudAppConfig = loadCloudAppConfig({})) {
  const app = new Hono();
  const auth = createCloudAuth(sql, config);
  const previewSigningKey = derivePreviewSigningKey(config.betterAuthSecret);
  const trustedOrigin = new URL(config.betterAuthUrl).origin;
  const githubEnabled = Boolean(config.github);
  const hostedMcp = createHostedMcpHandler(
    sql,
    auth,
    trustedOrigin,
    config.mcpAllowLegacyClients ?? false
  );

  async function isSignedOAuthQuery(query: string) {
    return query.length <= 16_384 && verifyOAuthQueryParams(query, config.betterAuthSecret);
  }

  function postAuth(path: string, sourceHeaders: Headers, body: object) {
    // The OAuth provider resumes authorization with the originating HTTP request context.
    const headers = new Headers(sourceHeaders);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    return auth.handler(
      new Request(new URL(path, trustedOrigin), {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
    );
  }

  app.get("/assets/app.css", () => assetResponse(APP_CSS, "text/css; charset=utf-8"));
  app.get("/assets/workspace.js", () =>
    assetResponse(WORKSPACE_JS, "text/javascript; charset=utf-8")
  );
  app.get("/assets/fonts/:file", (context) => {
    const font = getFontAsset(context.req.param("file"));
    return font
      ? assetResponse(new Uint8Array(font), "font/woff2", 86_400)
      : context.text("Not found", 404);
  });

  app.get("/health", async (context) => {
    try {
      await sql`select 1`;
      return context.json({ ok: true, database: "ok" }, 200);
    } catch {
      return context.json({ ok: false, database: "unavailable" }, 503);
    }
  });

  app.on(["GET", "POST"], "/api/auth/*", (context) => auth.handler(context.req.raw));
  app.on(
    ["GET", "HEAD"],
    [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server/api/auth",
    ],
    (context) => auth.handler(context.req.raw)
  );
  app.on(["GET", "POST", "DELETE"], "/mcp", (context) => hostedMcp(context.req.raw));

  app.get("/mcp/consent", async (context) => {
    const url = new URL(context.req.url);
    const query = url.search.slice(1);
    if (!(await isSignedOAuthQuery(query)))
      return errorResponse(
        400,
        "Invalid authorization request",
        "The authorization request is missing or invalid. Start the sign-in flow again.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );
    const session = await auth.api.getSession({ headers: context.req.raw.headers });
    if (!session) return redirectResponse(`/sign-in?${query}`);
    return htmlResponse(renderMcpConsentPage(session.user.email, query), 200, query);
  });

  app.post("/mcp/consent", async (context) => {
    const request = context.req.raw;
    if (!isTrustedSameOriginPost(request, trustedOrigin)) {
      return errorResponse(
        403,
        "Request blocked",
        "Cross-origin form submissions are not allowed."
      );
    }
    const body = await context.req.parseBody();
    const decision = formField(body, "decision");
    if (decision !== "allow" && decision !== "deny") {
      return errorResponse(400, "Invalid decision", "Choose Allow access or Deny to continue.");
    }
    const oauthQuery = formField(body, "oauth_query");
    if (!(await isSignedOAuthQuery(oauthQuery))) {
      return errorResponse(
        400,
        "Invalid authorization request",
        "The authorization request is missing or invalid. Start the sign-in flow again.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );
    }
    const response = await postAuth("/api/auth/oauth2/consent", request.headers, {
      accept: decision === "allow",
      oauth_query: oauthQuery,
    });
    const location = await oauthRedirectLocation(response);
    return location
      ? redirectResponse(location, 303, response.headers.getSetCookie())
      : errorResponse(
          response.status === 401 ? 401 : 400,
          "Authorization failed",
          "Could not complete authorization. Try signing in again.",
          { backHref: "/sign-in", backLabel: "Go to sign in" }
        );
  });

  async function serveWorkspace(headers: Headers): Promise<Response> {
    const session = await auth.api.getSession({ headers });
    if (!session) {
      return redirectResponse("/sign-in", 302);
    }
    return workspaceResponse(session.user);
  }

  async function workspaceResponse(
    user: CloudSession["user"],
    status = 200,
    error?: string
  ): Promise<Response> {
    const list = await listDocuments(sql, user.id);
    return htmlResponse(renderWorkspacePage(user, { ...list, error }), status);
  }

  app.get("/", (context) => serveWorkspace(context.req.raw.headers));
  app.get("/workspace", (context) => serveWorkspace(context.req.raw.headers));

  app.post("/documents/:id/delete", async (context) => {
    const request = context.req.raw;
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return redirectResponse("/sign-in", 303);
    if (!isTrustedSameOriginPost(request, trustedOrigin)) {
      return errorResponse(
        403,
        "Request blocked",
        "Cross-origin form submissions are not allowed."
      );
    }
    return (await deleteDocument(sql, session.user.id, context.req.param("id")))
      ? redirectResponse("/", 303)
      : errorResponse(
          404,
          "Document not found",
          "That document does not exist or has already been deleted."
        );
  });

  app.get("/d/*", (context) => openDocumentPreview(sql, auth, previewSigningKey, context.req.raw));
  app.get("/p/*", (context) => serveDocumentPreview(sql, previewSigningKey, context.req.raw));
  app.get("/api/documents/:id", (context) =>
    openDocumentPreview(sql, auth, previewSigningKey, context.req.raw)
  );
  app.route("/api/documents", createCliDocumentRoutes(sql));

  app.delete("/api/cli/session", async (context) => {
    context.header("Cache-Control", "private, no-store");
    const hash = cliTokenHash(context.req.raw);
    if (!hash) return context.json({ error: "CLI credential required" }, 401);
    await revokeCliCredential(sql, hash);
    return context.body(null, 204);
  });

  app.get("/cli/authorize", async (context) => {
    const authorization = parseCliAuthorization(new URL(context.req.url));
    if (!authorization)
      return errorResponse(
        400,
        "Invalid CLI authorization request",
        "The CLI authorization parameters are missing or invalid. Run plansplease login again."
      );

    const session = await auth.api.getSession({ headers: context.req.raw.headers });
    if (!session?.session.signedInWithGitHub) {
      const query = new URLSearchParams({ returnTo: authorization.path });
      return redirectResponse(`/auth/login?${query}`);
    }

    const response = htmlResponse(renderCliAuthorizationPage(session.user, authorization.path));
    // Allow the form's redirect to the validated loopback callback in browsers that check it.
    response.headers.set(
      "content-security-policy",
      PAGE_CSP.replace("form-action 'self'", `form-action 'self' ${authorization.callback.origin}`)
    );
    response.headers.set("referrer-policy", "same-origin");
    return response;
  });

  app.post("/cli/authorize", async (context) => {
    const request = context.req.raw;
    const authorization = parseCliAuthorization(new URL(request.url));
    if (!authorization)
      return errorResponse(
        400,
        "Invalid CLI authorization request",
        "The CLI authorization parameters are missing or invalid. Run plansplease login again."
      );
    if (
      request.headers.get("origin") !== trustedOrigin ||
      !isTrustedSameOriginPost(request, trustedOrigin)
    ) {
      return errorResponse(
        403,
        "Request blocked",
        "Cross-origin form submissions are not allowed."
      );
    }

    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.session.signedInWithGitHub)
      return errorResponse(
        401,
        "GitHub sign-in required",
        "Sign in with GitHub to authorize the local CLI.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );

    const token = await issueCliCredential(sql, session.user.id);
    authorization.callback.hash = new URLSearchParams({
      state: authorization.state,
      token,
    }).toString();
    const response = redirectResponse(authorization.callback.href, 303);
    response.headers.set("referrer-policy", "no-referrer");
    return response;
  });

  app.get("/sign-in", async (context) => {
    const url = new URL(context.req.url);
    const oauthQuery = url.searchParams.has("sig") ? url.search.slice(1) : undefined;
    if (oauthQuery && !(await isSignedOAuthQuery(oauthQuery))) {
      return errorResponse(
        400,
        "Invalid authorization request",
        "The authorization request is missing or invalid. Start the sign-in flow again.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );
    }
    const session = await auth.api.getSession({ headers: context.req.raw.headers });
    if (session && !oauthQuery) {
      return redirectResponse("/", 302);
    }
    const hasError = Boolean(context.req.query("error"));
    return htmlResponse(
      renderSignInPage({
        githubEnabled,
        emailAndPasswordEnabled: config.emailAndPasswordEnabled,
        error: hasError ? "Sign-in could not be completed. Try again." : undefined,
        oauthQuery,
      }),
      200,
      oauthQuery
    );
  });

  async function startGitHubSignIn(headers: Headers, callbackURL: string, oauthQuery?: string) {
    if (!config.github) {
      return htmlResponse(
        renderSignInPage({
          githubEnabled: false,
          emailAndPasswordEnabled: config.emailAndPasswordEnabled,
          error: "GitHub sign-in is not configured.",
        }),
        503
      );
    }

    const body = { provider: "github" as const, callbackURL };
    const authResponse = oauthQuery
      ? await postAuth("/api/auth/sign-in/social", headers, { ...body, oauth_query: oauthQuery })
      : await auth.api.signInSocial({ headers, body, asResponse: true });
    const location = authResponse.headers.get("location");
    if (!authResponse.ok || !location) {
      return htmlResponse(
        renderSignInPage({
          githubEnabled: true,
          emailAndPasswordEnabled: config.emailAndPasswordEnabled,
          error: "Could not start GitHub sign-in.",
        }),
        502
      );
    }
    return redirectResponse(location, 302, authResponse.headers.getSetCookie());
  }

  app.get("/auth/github", (context) =>
    startGitHubSignIn(context.req.raw.headers, "/", context.req.query("oauth_query"))
  );

  app.get("/auth/login", (context) => {
    const returnTo = context.req.query("returnTo");
    if (returnTo === undefined) return startGitHubSignIn(context.req.raw.headers, "/");

    const returnUrl = URL.parse(returnTo, trustedOrigin);
    const authorization = returnUrl?.origin === trustedOrigin && parseCliAuthorization(returnUrl);
    if (!authorization)
      return errorResponse(
        400,
        "Invalid CLI sign-in return URL",
        "The CLI sign-in return URL is not valid.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );
    return startGitHubSignIn(context.req.raw.headers, authorization.path);
  });

  app.post("/auth/sign-in", async (context) => {
    if (!config.emailAndPasswordEnabled) {
      return errorResponse(404, "Not found", "Local email and password sign-in is disabled.", {
        backHref: "/sign-in",
        backLabel: "Go to sign in",
      });
    }
    if (!isTrustedSameOriginPost(context.req.raw, trustedOrigin)) {
      return errorResponse(
        403,
        "Request blocked",
        "Cross-origin form submissions are not allowed.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );
    }

    const body = (await context.req.parseBody()) as Record<string, unknown>;
    const email = formField(body, "email").trim();
    const password = formField(body, "password");
    const oauthQuery = formField(body, "oauth_query") || undefined;
    if (oauthQuery && !(await isSignedOAuthQuery(oauthQuery))) {
      return errorResponse(
        400,
        "Invalid authorization request",
        "The authorization request is missing or invalid. Start the sign-in flow again.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );
    }

    const credentials = { email, password };
    const authResponse = oauthQuery
      ? await postAuth("/api/auth/sign-in/email", context.req.raw.headers, {
          ...credentials,
          oauth_query: oauthQuery,
        })
      : await auth.api.signInEmail({
          headers: context.req.raw.headers,
          body: credentials,
          asResponse: true,
        });

    const location = oauthQuery
      ? await oauthRedirectLocation(authResponse)
      : authResponse.ok
        ? "/"
        : null;
    if (location) {
      return redirectResponse(location, 303, authResponse.headers.getSetCookie());
    }

    const message = await extractAuthError(authResponse, "Invalid email or password.");
    return htmlResponse(
      renderSignInPage({
        githubEnabled,
        emailAndPasswordEnabled: true,
        email,
        error: message,
        oauthQuery,
      }),
      authResponse.status === 401 ? 401 : 400,
      oauthQuery
    );
  });

  app.post("/auth/sign-up", async (context) => {
    if (!config.emailAndPasswordEnabled) {
      return errorResponse(404, "Not found", "Local email and password sign-in is disabled.", {
        backHref: "/sign-in",
        backLabel: "Go to sign in",
      });
    }
    if (!isTrustedSameOriginPost(context.req.raw, trustedOrigin)) {
      return errorResponse(
        403,
        "Request blocked",
        "Cross-origin form submissions are not allowed.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );
    }

    const body = (await context.req.parseBody()) as Record<string, unknown>;
    const name = formField(body, "name").trim();
    const email = formField(body, "email").trim();
    const password = formField(body, "password");
    const oauthQuery = formField(body, "oauth_query") || undefined;
    if (oauthQuery && !(await isSignedOAuthQuery(oauthQuery))) {
      return errorResponse(
        400,
        "Invalid authorization request",
        "The authorization request is missing or invalid. Start the sign-in flow again.",
        { backHref: "/sign-in", backLabel: "Go to sign in" }
      );
    }

    const credentials = { name, email, password };
    const authResponse = oauthQuery
      ? await postAuth("/api/auth/sign-up/email", context.req.raw.headers, {
          ...credentials,
          oauth_query: oauthQuery,
        })
      : await auth.api.signUpEmail({
          headers: context.req.raw.headers,
          body: credentials,
          asResponse: true,
        });

    const location = oauthQuery
      ? await oauthRedirectLocation(authResponse)
      : authResponse.ok
        ? "/"
        : null;
    if (location) {
      return redirectResponse(location, 303, authResponse.headers.getSetCookie());
    }

    const message = await extractAuthError(authResponse, "Could not create account.");
    return htmlResponse(
      renderSignInPage({
        githubEnabled,
        emailAndPasswordEnabled: true,
        email,
        error: message,
        oauthQuery,
      }),
      400,
      oauthQuery
    );
  });

  app.post("/auth/sign-out", async (context) => {
    if (!isTrustedSameOriginPost(context.req.raw, trustedOrigin)) {
      return errorResponse(
        403,
        "Request blocked",
        "Cross-origin form submissions are not allowed."
      );
    }

    const authResponse = await auth.api.signOut({
      headers: context.req.raw.headers,
      asResponse: true,
    });

    return redirectResponse("/sign-in", 303, authResponse.headers.getSetCookie());
  });

  app.notFound((context) =>
    wantsHtml(context.req.raw)
      ? errorResponse(404, "Page not found", "Check the address, or go back to your documents.")
      : context.text("404 Not Found", 404)
  );

  app.onError((error, context) => {
    if (error instanceof HTTPException) return error.getResponse();
    // biome-ignore lint/suspicious/noConsole: Matches Hono's default logging for unexpected errors.
    console.error(error);
    return wantsHtml(context.req.raw)
      ? errorResponse(
          500,
          "Something went wrong",
          "An unexpected server error occurred. Try again in a moment."
        )
      : context.text("Internal Server Error", 500);
  });

  return app;
}

export async function startCloud(sql: Sql, port: number, config?: CloudAppConfig) {
  await migrate(sql);

  let activeApp: ReturnType<typeof createApp> | undefined = config
    ? createApp(sql, config)
    : undefined;
  const hostname = "0.0.0.0";
  const listener = getRequestListener(
    (request) => {
      if (!activeApp) return new Response("Service starting", { status: 503 });
      return activeApp.fetch(request);
    },
    { hostname }
  );
  const server = createServer((request, response) => {
    // The Node Fetch adapter can normalize dot segments before routing.
    if (request.url && hasPreviewTraversal(request.url)) {
      const rejected = previewNotFound();
      response.writeHead(rejected.status, Object.fromEntries(rejected.headers));
      response.end("Not found");
      return;
    }
    void listener(request, response);
  });
  server.listen(port, hostname);
  await once(server, "listening");

  if (!activeApp) {
    const address = server.address();
    const boundPort = address && typeof address !== "string" ? address.port : port;
    activeApp = createApp(sql, {
      ...loadCloudAppConfig({}, boundPort),
      betterAuthUrl: `http://127.0.0.1:${boundPort}`,
    });
  }

  return server;
}
