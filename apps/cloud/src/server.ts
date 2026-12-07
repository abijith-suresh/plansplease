import { once } from "node:events";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import type { Sql } from "postgres";
import { type CloudSession, createCloudAuth } from "./auth.ts";
import { type CloudAppConfig, loadCloudAppConfig } from "./config.ts";
import {
  derivePreviewSigningKey,
  hasPreviewTraversal,
  openDocumentPreview,
  previewNotFound,
  serveDocumentPreview,
} from "./document-preview.ts";
import { prepareDocumentUpload, readUploadForm } from "./document-upload.ts";
import {
  ACCOUNT_QUOTA_BYTES,
  createDocument,
  deleteDocument,
  DOCUMENT_MAX_BYTES,
  DocumentQuotaExceededError,
  DocumentSizeLimitError,
  DocumentValidationError,
  getOwnerUsedBytes,
  listDocuments,
} from "./documents.ts";
import { migrate } from "./migrate.ts";
import { renderSignInPage, renderWorkspacePage } from "./pages.ts";

const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": PAGE_CSP,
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

  app.get("/health", async (context) => {
    try {
      await sql`select 1`;
      return context.json({ ok: true, database: "ok" }, 200);
    } catch {
      return context.json({ ok: false, database: "unavailable" }, 503);
    }
  });

  app.on(["GET", "POST"], "/api/auth/*", (context) => auth.handler(context.req.raw));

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

  app.post("/documents", async (context) => {
    const request = context.req.raw;
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return redirectResponse("/sign-in", 303);
    if (!isTrustedSameOriginPost(request, trustedOrigin)) {
      return context.text("Cross-origin request blocked", 403);
    }

    const rawLength = request.headers.get("content-length");
    if (rawLength === null) {
      return workspaceResponse(session.user, 411, "Upload requires Content-Length.");
    }
    if (!/^\d+$/.test(rawLength)) {
      return workspaceResponse(session.user, 400, "Invalid Content-Length.");
    }

    try {
      const length = Number(rawLength);
      // The multipart request includes the file bytes plus its envelope.
      if (length > DOCUMENT_MAX_BYTES) throw new DocumentSizeLimitError();
      if ((await getOwnerUsedBytes(sql, session.user.id)) + length > ACCOUNT_QUOTA_BYTES) {
        throw new DocumentQuotaExceededError();
      }

      const form = await readUploadForm(request, length);
      await createDocument(sql, await prepareDocumentUpload(session.user.id, form));
      return redirectResponse("/", 303);
    } catch (error) {
      if (error instanceof DocumentSizeLimitError || error instanceof DocumentQuotaExceededError) {
        return workspaceResponse(session.user, 413, error.message);
      }
      if (error instanceof DocumentValidationError) {
        return workspaceResponse(session.user, 400, error.message);
      }
      throw error;
    }
  });

  app.post("/documents/:id/delete", async (context) => {
    const request = context.req.raw;
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return redirectResponse("/sign-in", 303);
    if (!isTrustedSameOriginPost(request, trustedOrigin)) {
      return context.text("Cross-origin request blocked", 403);
    }
    return (await deleteDocument(sql, session.user.id, context.req.param("id")))
      ? redirectResponse("/", 303)
      : context.text("Not found", 404);
  });

  app.get("/d/*", (context) => openDocumentPreview(sql, auth, previewSigningKey, context.req.raw));
  app.get("/p/*", (context) => serveDocumentPreview(sql, previewSigningKey, context.req.raw));

  app.get("/sign-in", async (context) => {
    const session = await auth.api.getSession({ headers: context.req.raw.headers });
    if (session) {
      return redirectResponse("/", 302);
    }
    const hasError = Boolean(context.req.query("error"));
    return htmlResponse(
      renderSignInPage({
        githubEnabled,
        emailAndPasswordEnabled: config.emailAndPasswordEnabled,
        error: hasError ? "Sign-in could not be completed. Try again." : undefined,
      }),
      200
    );
  });

  app.get("/auth/github", async (context) => {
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

    const authResponse = await auth.api.signInSocial({
      headers: context.req.raw.headers,
      body: {
        provider: "github",
        callbackURL: "/",
      },
      asResponse: true,
    });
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
  });

  app.post("/auth/sign-in", async (context) => {
    if (!config.emailAndPasswordEnabled) {
      return context.text("Not found", 404);
    }
    if (!isTrustedSameOriginPost(context.req.raw, trustedOrigin)) {
      return context.text("Cross-origin request blocked", 403);
    }

    const body = (await context.req.parseBody()) as Record<string, unknown>;
    const email = formField(body, "email").trim();
    const password = formField(body, "password");

    const authResponse = await auth.api.signInEmail({
      headers: context.req.raw.headers,
      body: { email, password },
      asResponse: true,
    });

    if (authResponse.ok) {
      return redirectResponse("/", 303, authResponse.headers.getSetCookie());
    }

    const message = await extractAuthError(authResponse, "Invalid email or password.");
    return htmlResponse(
      renderSignInPage({
        githubEnabled,
        emailAndPasswordEnabled: true,
        email,
        error: message,
      }),
      authResponse.status === 401 ? 401 : 400
    );
  });

  app.post("/auth/sign-up", async (context) => {
    if (!config.emailAndPasswordEnabled) {
      return context.text("Not found", 404);
    }
    if (!isTrustedSameOriginPost(context.req.raw, trustedOrigin)) {
      return context.text("Cross-origin request blocked", 403);
    }

    const body = (await context.req.parseBody()) as Record<string, unknown>;
    const name = formField(body, "name").trim();
    const email = formField(body, "email").trim();
    const password = formField(body, "password");

    const authResponse = await auth.api.signUpEmail({
      headers: context.req.raw.headers,
      body: { name, email, password },
      asResponse: true,
    });

    if (authResponse.ok) {
      return redirectResponse("/", 303, authResponse.headers.getSetCookie());
    }

    const message = await extractAuthError(authResponse, "Could not create account.");
    return htmlResponse(
      renderSignInPage({
        githubEnabled,
        emailAndPasswordEnabled: true,
        email,
        error: message,
      }),
      400
    );
  });

  app.post("/auth/sign-out", async (context) => {
    if (!isTrustedSameOriginPost(context.req.raw, trustedOrigin)) {
      return context.text("Cross-origin request blocked", 403);
    }

    const authResponse = await auth.api.signOut({
      headers: context.req.raw.headers,
      asResponse: true,
    });

    return redirectResponse("/sign-in", 303, authResponse.headers.getSetCookie());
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
