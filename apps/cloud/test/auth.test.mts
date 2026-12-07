import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it, type TestContext } from "node:test";
import { getMigrations } from "better-auth/db/migration";
import { PostgresJSDialect } from "kysely-postgres-js";
import postgres, { type Sql } from "postgres";
import { type CloudAppConfig, loadCloudAppConfig, loadCloudConfig } from "../src/config.ts";
import { migrate } from "../src/migrate.ts";
import { createApp, startCloud } from "../src/server.ts";

const PROD_SECRET = "0123456789abcdef0123456789abcdef";
const BASE_PROD_ENV = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://plansplease:plansplease@127.0.0.1:5432/plansplease",
  BETTER_AUTH_SECRET: PROD_SECRET,
  BETTER_AUTH_URL: "https://cloud.plansplease.example",
  GITHUB_CLIENT_ID: "prod-github-client-id",
  GITHUB_CLIENT_SECRET: "prod-github-client-secret",
};

function mergeCookies(jar: Map<string, string>, setCookies: readonly string[]) {
  for (const header of setCookies) {
    const [pair] = header.split(";");
    if (!pair) continue;
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = pair.slice(0, eqIndex).trim();
    const value = pair.slice(eqIndex + 1).trim();
    if (!value) jar.delete(name);
    else jar.set(name, value);
  }
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

describe("cloud auth configuration", () => {
  it("disables email/password by default outside production", () => {
    const config = loadCloudConfig({
      DATABASE_URL: BASE_PROD_ENV.DATABASE_URL,
    });
    assert.equal(config.isProduction, false);
    assert.equal(config.emailAndPasswordEnabled, false);
    assert.equal(config.betterAuthUrl, "http://localhost:3001");
    assert.equal(config.github, undefined);
  });

  it("enables email/password only when explicitly allowed outside production", () => {
    const config = loadCloudConfig({
      DATABASE_URL: BASE_PROD_ENV.DATABASE_URL,
      ALLOW_EMAIL_PASSWORD: "true",
    });
    assert.equal(config.emailAndPasswordEnabled, true);
  });

  it("fails fast on missing required production variables", () => {
    for (const key of [
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "BETTER_AUTH_URL",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
    ] as const) {
      const env = { ...BASE_PROD_ENV };
      delete env[key];
      assert.throws(() => loadCloudConfig(env), Error, `Expected missing ${key} to throw`);
    }

    assert.throws(
      () =>
        loadCloudConfig({
          ...BASE_PROD_ENV,
          BETTER_AUTH_SECRET: "too-short",
        }),
      /BETTER_AUTH_SECRET/
    );
  });

  it("rejects ALLOW_EMAIL_PASSWORD in production config", () => {
    assert.throws(
      () =>
        loadCloudConfig({
          ...BASE_PROD_ENV,
          ALLOW_EMAIL_PASSWORD: "true",
        }),
      /ALLOW_EMAIL_PASSWORD/
    );
  });

  it("rejects partial GitHub OAuth configuration", () => {
    assert.throws(
      () =>
        loadCloudAppConfig({
          GITHUB_CLIENT_ID: "only-id",
        }),
      /GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET/
    );
  });
});

const { TEST_DATABASE_URL, DATABASE_URL } = process.env;
const databaseUrl = TEST_DATABASE_URL || DATABASE_URL;

if (!databaseUrl) {
  it("cloud auth integration tests", {
    skip: "Set TEST_DATABASE_URL or DATABASE_URL to run them",
  }, () => {});
} else {
  const testDatabaseUrl = databaseUrl;
  describe("cloud auth routes with PostgreSQL", () => {
    const admin = postgres(testDatabaseUrl, { connect_timeout: 5, onnotice: () => {} });
    after(() => admin.end());

    async function createSchema(test: TestContext) {
      const schema = `cloud_auth_${randomUUID().replaceAll("-", "")}`;
      await admin`create schema ${admin(schema)}`;
      const clients: Sql[] = [];
      test.after(async () => {
        await Promise.all(clients.map((client) => client.end({ timeout: 1 })));
        await admin`drop schema ${admin(schema)} cascade`;
      });
      return () => {
        const client = postgres(testDatabaseUrl, {
          connect_timeout: 5,
          connection: { search_path: schema },
          onnotice: () => {},
        });
        clients.push(client);
        return client;
      };
    }

    async function bootWithConfig(
      test: TestContext,
      sql: Sql,
      buildConfig: (baseUrl: string) => CloudAppConfig
    ) {
      const boundServer = await startCloud(sql, 0);
      const boundAddress = boundServer.address();
      assert.ok(boundAddress && typeof boundAddress !== "string");
      const baseUrl = `http://127.0.0.1:${boundAddress.port}`;
      const config = buildConfig(baseUrl);
      const activeApp = createApp(sql, config);

      boundServer.removeAllListeners("request");
      const { getRequestListener } = await import("@hono/node-server");
      boundServer.on("request", getRequestListener(activeApp.fetch));
      test.after(() => new Promise<void>((resolve) => boundServer.close(() => resolve())));

      return { baseUrl, config };
    }

    it("matches Better Auth's expected PostgreSQL schema via SQL migrations", async (test) => {
      const connect = await createSchema(test);
      const sql = connect();
      await migrate(sql);

      const { toBeCreated, toBeAdded, toBeAddedIndexes } = await getMigrations({
        database: {
          dialect: new PostgresJSDialect({ postgres: sql }),
          type: "postgres",
          transaction: true,
        },
        emailAndPassword: { enabled: true, minPasswordLength: 12 },
        socialProviders: {
          github: { clientId: "id", clientSecret: "secret" },
        },
      });
      assert.equal(toBeCreated.length, 0);
      assert.equal(toBeAdded.length, 0);
      assert.equal(toBeAddedIndexes.length, 0);
    });

    it("redirects signed-out workspace requests to /sign-in and renders without secrets", async (test) => {
      const connect = await createSchema(test);
      const sql = connect();
      const { baseUrl } = await bootWithConfig(test, sql, (url) => ({
        isProduction: false,
        betterAuthSecret: PROD_SECRET,
        betterAuthUrl: url,
        github: {
          clientId: "test-github-client-id",
          clientSecret: "super-secret-github-value",
        },
        emailAndPasswordEnabled: false,
      }));

      for (const path of ["/", "/workspace"]) {
        const res = await fetch(`${baseUrl}${path}`, { redirect: "manual" });
        assert.equal(res.status, 302);
        assert.equal(res.headers.get("location"), "/sign-in");
      }

      const signInRes = await fetch(`${baseUrl}/sign-in`);
      assert.equal(signInRes.status, 200);
      const html = await signInRes.text();
      assert.match(html, /Continue with GitHub/);
      assert.match(html, /href="\/auth\/github"/);
      assert.doesNotMatch(html, /\/auth\/sign-in/);
      assert.doesNotMatch(html, /super-secret-github-value/);
      assert.doesNotMatch(html, new RegExp(PROD_SECRET));
    });

    it("signs up, visits workspace, signs out, and blocks cross-origin sign-out", async (test) => {
      const connect = await createSchema(test);
      const sql = connect();
      const { baseUrl } = await bootWithConfig(test, sql, (url) => ({
        isProduction: false,
        betterAuthSecret: PROD_SECRET,
        betterAuthUrl: url,
        github: {
          clientId: "test-github-client-id",
          clientSecret: "super-secret-github-value",
        },
        emailAndPasswordEnabled: true,
      }));

      const cookies = new Map<string, string>();
      const signInPage = await fetch(`${baseUrl}/sign-in`);
      assert.equal(signInPage.status, 200);
      const signInHtml = await signInPage.text();
      assert.match(signInHtml, /action="\/auth\/sign-in"/);
      assert.match(signInHtml, /action="\/auth\/sign-up"/);

      const signUpRes = await fetch(`${baseUrl}/auth/sign-up`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: baseUrl,
        },
        body: new URLSearchParams({
          name: "Ada Lovelace",
          email: "ada@example.com",
          password: "correct-horse-battery-staple",
        }),
        redirect: "manual",
      });
      assert.equal(signUpRes.status, 303);
      assert.equal(signUpRes.headers.get("location"), "/");
      mergeCookies(cookies, signUpRes.headers.getSetCookie());
      assert.ok(cookies.size > 0);

      const workspaceRes = await fetch(`${baseUrl}/`, {
        headers: { cookie: cookieHeader(cookies) },
        redirect: "manual",
      });
      assert.equal(workspaceRes.status, 200);
      const workspaceHtml = await workspaceRes.text();
      assert.match(workspaceHtml, /Ada Lovelace/);
      assert.match(workspaceHtml, /ada@example\.com/);
      assert.match(workspaceHtml, /action="\/auth\/sign-out"/);
      assert.doesNotMatch(workspaceHtml, /super-secret-github-value/);
      assert.doesNotMatch(workspaceHtml, new RegExp(PROD_SECRET));

      const altWorkspaceRes = await fetch(`${baseUrl}/workspace`, {
        headers: { cookie: cookieHeader(cookies) },
        redirect: "manual",
      });
      assert.equal(altWorkspaceRes.status, 200);

      // Cross-origin POST to sign-out is blocked.
      const crossOriginSignOut = await fetch(`${baseUrl}/auth/sign-out`, {
        method: "POST",
        headers: {
          cookie: cookieHeader(cookies),
          origin: "https://evil.example",
        },
        redirect: "manual",
      });
      assert.equal(crossOriginSignOut.status, 403);

      // Same-origin sign-out clears the session and redirects to /sign-in.
      const signOutRes = await fetch(`${baseUrl}/auth/sign-out`, {
        method: "POST",
        headers: {
          cookie: cookieHeader(cookies),
          origin: baseUrl,
        },
        redirect: "manual",
      });
      assert.equal(signOutRes.status, 303);
      assert.equal(signOutRes.headers.get("location"), "/sign-in");
      const previousCookieHeader = cookieHeader(cookies);
      mergeCookies(cookies, signOutRes.headers.getSetCookie());

      // Both the cleared jar and the old session token are rejected.
      const afterSignOut = await fetch(`${baseUrl}/`, {
        headers: { cookie: previousCookieHeader },
        redirect: "manual",
      });
      assert.equal(afterSignOut.status, 302);
      assert.equal(afterSignOut.headers.get("location"), "/sign-in");

      // Invalid password is rejected cleanly.
      const badLogin = await fetch(`${baseUrl}/auth/sign-in`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: baseUrl,
        },
        body: new URLSearchParams({
          email: "ada@example.com",
          password: "wrong-password-1234",
        }),
        redirect: "manual",
      });
      assert.equal(badLogin.status, 401);
      assert.match(await badLogin.text(), /role="alert"/);

      // Valid email/password sign-in opens the workspace again.
      const goodLogin = await fetch(`${baseUrl}/auth/sign-in`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: baseUrl,
        },
        body: new URLSearchParams({
          email: "ada@example.com",
          password: "correct-horse-battery-staple",
        }),
        redirect: "manual",
      });
      assert.equal(goodLogin.status, 303);
      assert.equal(goodLogin.headers.get("location"), "/");
    });

    it("disables email/password in production config", async (test) => {
      const connect = await createSchema(test);
      const sql = connect();
      await migrate(sql);

      const prodApp = createApp(
        sql,
        loadCloudAppConfig({
          ...BASE_PROD_ENV,
        })
      );

      const signInRes = await prodApp.request("/sign-in");
      assert.equal(signInRes.status, 200);
      const html = await signInRes.text();
      assert.match(html, /Continue with GitHub/);
      assert.doesNotMatch(html, /\/auth\/sign-in/);
      assert.doesNotMatch(html, /\/auth\/sign-up/);

      const formSignUp = await prodApp.request("/auth/sign-up", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: BASE_PROD_ENV.BETTER_AUTH_URL,
        },
        body: new URLSearchParams({
          name: "Prod User",
          email: "prod@example.com",
          password: "correct-horse-battery-staple",
        }),
      });
      assert.equal(formSignUp.status, 404);

      const formSignIn = await prodApp.request("/auth/sign-in", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: BASE_PROD_ENV.BETTER_AUTH_URL,
        },
        body: new URLSearchParams({
          email: "prod@example.com",
          password: "correct-horse-battery-staple",
        }),
      });
      assert.equal(formSignIn.status, 404);

      const apiSignUp = await prodApp.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: BASE_PROD_ENV.BETTER_AUTH_URL,
        },
        body: JSON.stringify({
          name: "Prod User",
          email: "prod@example.com",
          password: "correct-horse-battery-staple",
        }),
      });
      assert.equal(apiSignUp.ok, false);

      const apiSignIn = await prodApp.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: BASE_PROD_ENV.BETTER_AUTH_URL,
        },
        body: JSON.stringify({
          email: "prod@example.com",
          password: "correct-horse-battery-staple",
        }),
      });
      assert.equal(apiSignIn.ok, false);

      const users = await sql<{ count: number }[]>`select count(*)::int as count from "user"`;
      assert.equal(users[0]?.count, 0);
    });

    it("redirects /auth/github to github.com with the configured client_id and callback", async (test) => {
      const connect = await createSchema(test);
      const sql = connect();
      const { baseUrl } = await bootWithConfig(test, sql, (url) => ({
        isProduction: false,
        betterAuthSecret: PROD_SECRET,
        betterAuthUrl: url,
        github: {
          clientId: "test-github-client-id",
          clientSecret: "super-secret-github-value",
        },
        emailAndPasswordEnabled: false,
      }));

      const res = await fetch(`${baseUrl}/auth/github`, { redirect: "manual" });
      assert.equal(res.status, 302);
      const location = res.headers.get("location");
      assert.ok(location);
      const githubUrl = new URL(location);
      assert.equal(githubUrl.origin, "https://github.com");
      assert.equal(githubUrl.pathname, "/login/oauth/authorize");
      assert.equal(githubUrl.searchParams.get("client_id"), "test-github-client-id");
      assert.equal(
        githubUrl.searchParams.get("redirect_uri"),
        `${baseUrl}/api/auth/callback/github`
      );
      assert.ok(githubUrl.searchParams.get("state"));
      assert.ok(res.headers.getSetCookie().length > 0);
      assert.doesNotMatch(location, /super-secret-github-value/);
    });
  });
}
