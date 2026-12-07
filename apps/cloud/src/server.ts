import { once } from "node:events";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { Sql } from "postgres";
import { createCloudAuth } from "./auth.ts";
import { type CloudAppConfig, loadCloudAppConfig } from "./config.ts";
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
    return htmlResponse(renderWorkspacePage(session.user), 200);
  }

  app.get("/", (context) => serveWorkspace(context.req.raw.headers));
  app.get("/workspace", (context) => serveWorkspace(context.req.raw.headers));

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
  const server = serve({
    fetch: (request) => {
      if (!activeApp) {
        return new Response("Service starting", { status: 503 });
      }
      return activeApp.fetch(request);
    },
    port,
    hostname: "0.0.0.0",
  });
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
