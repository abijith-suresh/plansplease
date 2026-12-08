import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { it } from "node:test";
import { getRequestListener } from "@hono/node-server";
import {
  Client,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { packCloudBundle } from "@plansplease/core/cloud-bundle";
import postgres from "postgres";
import { issueCliCredential } from "../src/cli-credentials.ts";
import { loadCloudAppConfig } from "../src/config.ts";
import { migrate } from "../src/migrate.ts";
import { createApp } from "../src/server.ts";

const { TEST_DATABASE_URL, DATABASE_URL } = process.env;
const databaseUrl = TEST_DATABASE_URL || DATABASE_URL;
const callbackUrl = "http://127.0.0.1:19283/callback";
const password = "a-local-example-password";

function localOAuthClient(origin: string) {
  let clientInformation: StoredOAuthClientInformation | undefined;
  let tokens: StoredOAuthTokens | undefined;
  let verifier = "";
  let discoveryState: OAuthDiscoveryState | undefined;
  let redirect: URL | undefined;
  const state = randomUUID();

  const provider: OAuthClientProvider = {
    redirectUrl: callbackUrl,
    clientMetadata: {
      client_name: "plansplease MCP integration test",
      redirect_uris: [callbackUrl],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    },
    state: () => state,
    clientInformation: () => clientInformation,
    saveClientInformation: (value) => {
      clientInformation = value;
    },
    tokens: () => tokens,
    saveTokens: (value) => {
      tokens = value;
    },
    redirectToAuthorization: (url) => {
      redirect = url;
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    discoveryState: () => discoveryState,
    saveDiscoveryState: (value) => {
      discoveryState = value;
    },
  };
  const resource = new URL("/mcp", origin);
  const makeTransport = () =>
    new StreamableHTTPClientTransport(resource, { authProvider: provider });

  return {
    async connect(authenticate: (login: URL) => Promise<Response>) {
      const client = new Client(
        { name: "plansplease-test", version: "1.0.0" },
        { versionNegotiation: { mode: "auto" } }
      );
      const transport = makeTransport();
      await assert.rejects(client.connect(transport), UnauthorizedError);
      assert.ok(redirect);
      assert.equal(redirect.searchParams.get("resource"), resource.href);
      assert.equal(redirect.searchParams.get("code_challenge_method"), "S256");

      const authorize = await fetch(redirect, {
        headers: { accept: "application/json" },
        redirect: "manual",
      });
      assert.equal(authorize.status, 200);
      const { url: loginLocation } = (await authorize.json()) as { url?: string };
      assert.ok(loginLocation);
      const login = new URL(loginLocation, origin);
      assert.equal(login.pathname, "/sign-in");
      const signedIn = await authenticate(login);
      const cookie = signedIn.headers
        .getSetCookie()
        .find((value) => value.startsWith("better-auth.session_token="))
        ?.split(";", 1)[0];
      const consentLocation = signedIn.headers.get("location");
      assert.ok(
        cookie && consentLocation,
        `Sign-in did not redirect with a session (${signedIn.status})`
      );

      const consent = new URL(consentLocation, origin);
      assert.equal(consent.pathname, "/mcp/consent");
      const consentPage = await fetch(consent, { headers: { cookie } });
      assert.equal(consentPage.status, 200);
      assert.match(
        consentPage.headers.get("content-security-policy") ?? "",
        /form-action 'self' http:\/\/127\.0\.0\.1:19283;/
      );
      assert.match(await consentPage.text(), /list, read, upload, and delete/);

      const accepted = await fetch(consent, {
        method: "POST",
        headers: { cookie, origin },
        body: new URLSearchParams({ decision: "allow", oauth_query: consent.search.slice(1) }),
        redirect: "manual",
      });
      assert.equal(accepted.status, 303, await accepted.clone().text());
      const callback = new URL(accepted.headers.get("location") ?? "");
      assert.equal(callback.origin + callback.pathname, callbackUrl);
      assert.equal(callback.searchParams.get("state"), state);
      assert.equal(callback.searchParams.get("iss"), `${origin}/api/auth`);
      assert.ok(callback.searchParams.has("code"));

      await transport.finishAuth(callback.searchParams);
      assert.ok(tokens?.access_token);
      await client.connect(makeTransport());
      return { client, cookie };
    },
  };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const [item] = result.content ?? [];
  assert.ok(item?.type === "text");
  assert.ok(!result.isError, item.text);
  return JSON.parse(item.text);
}

it("authenticates MCP clients and scopes all six tools to their account", {
  skip: !databaseUrl && "Set TEST_DATABASE_URL or DATABASE_URL to run the MCP integration test",
}, async (test) => {
  assert.ok(databaseUrl);
  const admin = postgres(databaseUrl, { connect_timeout: 5, onnotice: () => {} });
  const schema = `cloud_mcp_${randomUUID().replaceAll("-", "")}`;
  await admin`create schema ${admin(schema)}`;
  const sql = postgres(databaseUrl, {
    connect_timeout: 5,
    connection: { search_path: schema },
    onnotice: () => {},
  });
  const server = createServer();
  test.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await sql.end({ timeout: 1 });
    await admin`drop schema ${admin(schema)} cascade`;
    await admin.end();
  });

  await migrate(sql);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const bound = server.address();
  assert.ok(bound && typeof bound !== "string");
  const origin = `http://127.0.0.1:${bound.port}`;
  const app = createApp(
    sql,
    loadCloudAppConfig({
      BETTER_AUTH_URL: origin,
      ALLOW_EMAIL_PASSWORD: "true",
      MCP_ALLOW_LEGACY_CLIENTS: "true",
      GITHUB_CLIENT_ID: "test-github-client",
      GITHUB_CLIENT_SECRET: "test-github-secret",
    })
  );
  server.on("request", getRequestListener(app.fetch));

  async function signUp(email: string) {
    const response = await fetch(`${origin}/auth/sign-up`, {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ email, name: "MCP test", password }),
      redirect: "manual",
    });
    assert.equal(response.status, 303);
    const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
    assert.ok(cookie);
    return cookie;
  }

  const ownerEmail = "owner@example.test";
  const ownerCookie = await signUp(ownerEmail);
  for (const method of ["GET", "POST", "DELETE"]) {
    const noToken = await fetch(`${origin}/mcp`, { method, headers: { cookie: ownerCookie } });
    assert.equal(noToken.status, 401);
    assert.match(noToken.headers.get("www-authenticate") ?? "", /oauth-protected-resource\/mcp/);
  }

  const forgedToken = await fetch(`${origin}/mcp`, {
    headers: { authorization: "Bearer fake" },
  });
  assert.equal(forgedToken.status, 401);

  await test.test("rejects a valid CLI credential for MCP tool requests", async () => {
    const [account] = await sql<
      { id: string }[]
    >`select id from "user" where email = ${ownerEmail}`;
    assert.ok(account);
    const secret = await issueCliCredential(sql, account.id);
    const authorization = `Bearer plansplease_cli_${secret}`;
    const cliList = await fetch(`${origin}/api/documents`, { headers: { authorization } });
    assert.equal(cliList.status, 200);

    const response = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(response.status, 401);
    const { error, result } = (await response.json()) as { error?: unknown; result?: unknown };
    assert.ok(error);
    assert.equal(result, undefined);
  });

  const metadata = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
  assert.equal(metadata.status, 200);
  const { scopes_supported: scopes } = (await metadata.json()) as { scopes_supported: string[] };
  assert.deepEqual(scopes, ["cloud:documents"]);
  const discovery = await fetch(`${origin}/.well-known/oauth-authorization-server/api/auth`);
  assert.equal(discovery.status, 200);
  const { client_id_metadata_document_supported: cimdSupported } = (await discovery.json()) as {
    client_id_metadata_document_supported: boolean;
  };
  assert.equal(cimdSupported, true);

  const { client: owner } = await localOAuthClient(origin).connect(async (login) => {
    const loginPage = await fetch(login);
    assert.equal(loginPage.status, 200);
    assert.match(
      loginPage.headers.get("content-security-policy") ?? "",
      /form-action 'self' http:\/\/127\.0\.0\.1:19283;/
    );
    assert.match(await loginPage.text(), /name="oauth_query"/);
    return fetch(new URL("/auth/sign-in", origin), {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({
        email: ownerEmail,
        password,
        oauth_query: login.search.slice(1),
      }),
      redirect: "manual",
    });
  });
  const realFetch = globalThis.fetch;
  test.mock.method(
    globalThis,
    "fetch",
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const email = "github@example.test";
      if (url === "https://github.com/login/oauth/access_token") {
        return Promise.resolve(
          Response.json({ access_token: "test-github-access-token", token_type: "bearer" })
        );
      }
      if (url === "https://api.github.com/user") {
        return Promise.resolve(
          Response.json({ id: 1, login: "github-test", name: "GitHub Test", email })
        );
      }
      if (url === "https://api.github.com/user/emails") {
        return Promise.resolve(Response.json([{ email, primary: true, verified: true }]));
      }
      return realFetch(input, init);
    }
  );
  const { client: other, cookie: otherCookie } = await localOAuthClient(origin).connect(
    async (login) => {
      const page = await fetch(login);
      assert.equal(page.status, 200);
      const githubLink = /href="(\/auth\/github\?oauth_query=[^"]+)"/.exec(await page.text())?.[1];
      assert.ok(githubLink);
      const start = await fetch(new URL(githubLink, origin), {
        headers: { referer: login.href },
        redirect: "manual",
      });
      assert.equal(start.status, 302);
      const github = new URL(start.headers.get("location") ?? "");
      assert.equal(github.origin, "https://github.com");
      const state = github.searchParams.get("state");
      assert.ok(state);
      const callback = new URL("/api/auth/callback/github", origin);
      callback.search = new URLSearchParams({ state, code: "test-github-code" }).toString();
      const cookie = start.headers
        .getSetCookie()
        .map((value) => value.split(";", 1)[0])
        .join("; ");
      return app.request(callback, {
        headers: { cookie, "sec-fetch-mode": "navigate", accept: "text/html" },
      });
    }
  );
  test.after(async () => {
    await Promise.all([owner.close(), other.close()]);
  });

  const { tools } = await owner.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), [
    "delete_document",
    "list_bundle_files",
    "list_documents",
    "read_document",
    "upload_bundle",
    "upload_document",
  ]);

  const longHtml = `<h1>${"é".repeat(33_000)}</h1>`;
  const html = await call(owner, "upload_document", { title: "Owner HTML", html: longHtml });
  assert.deepEqual(html, { id: html.id, url: `${origin}/api/documents/${html.id}` });
  const files = [
    { path: "style.css", content: "body{color:navy}" },
    { path: "index.html", content: longHtml },
    { path: `${"nested/".repeat(80)}theme.css`, content: "body{background:white}" },
  ];
  const bundle = await call(owner, "upload_bundle", { title: "Owner bundle", files });
  assert.deepEqual(bundle, {
    id: bundle.id,
    url: `${origin}/api/documents/${bundle.id}`,
    kind: "bundle",
    fileCount: files.length,
  });
  const otherHtml = await call(other, "upload_document", {
    title: "Other HTML",
    html: "<h1>Other</h1>",
  });
  const otherBundle = await call(other, "upload_bundle", {
    title: "Other bundle",
    files: [{ path: "index.html", content: "<h1>Another bundle</h1>" }],
  });

  const latest = await call(owner, "list_documents", { limit: 1 });
  assert.deepEqual(
    latest.documents.map(({ id }: { id: string }) => id),
    [bundle.id]
  );
  assert.equal(latest.documents[0].sizeBytes, packCloudBundle(files).byteLength);
  assert.equal(latest.documents[0].kind, "bundle");
  assert.equal(typeof latest.documents[0].createdAt, "number");
  assert.ok(latest.nextCursor);
  const next = await call(owner, "list_documents", { cursor: latest.nextCursor });
  assert.deepEqual(
    next.documents.map(({ id }: { id: string }) => id),
    [html.id]
  );
  assert.equal(next.nextCursor, null);
  const otherDocs = await call(other, "list_documents");
  assert.deepEqual(
    otherDocs.documents.map(({ id }: { id: string }) => id),
    [otherBundle.id, otherHtml.id]
  );
  const otherNext = await call(other, "list_documents", { cursor: latest.nextCursor });
  assert.deepEqual(otherNext, { documents: [], nextCursor: null });

  for (const id of [html.id, bundle.id]) {
    const first = await call(owner, "read_document", { id });
    assert.equal(first.html, longHtml.slice(0, 32_768));
    assert.equal(first.nextOffset, 32_768);
    assert.equal(first.totalCharacters, longHtml.length);
    const tail = await call(owner, "read_document", { id, offset: first.nextOffset });
    assert.equal(first.html + tail.html, longHtml);
    assert.equal(tail.nextOffset, null);
    assert.equal(await call(other, "read_document", { id }), null);
  }
  assert.equal(
    (await call(owner, "read_document", { id: bundle.id, path: "style.css", maxCharacters: 4 }))
      .html,
    "body"
  );
  const tooLong = await owner.callTool({
    name: "read_document",
    arguments: { id: html.id, maxCharacters: 32_769 },
  });
  assert.equal(tooLong.isError, true);

  assert.deepEqual(await call(owner, "list_bundle_files", { id: bundle.id, limit: 1 }), {
    id: bundle.id,
    kind: "bundle",
    files: [{ path: files[0]?.path, sizeBytes: Buffer.byteLength(files[0]?.content ?? "") }],
    nextOffset: 1,
  });
  const secondFile = await call(owner, "list_bundle_files", { id: bundle.id, offset: 1 });
  assert.deepEqual(
    secondFile.files,
    files.slice(1).map(({ path, content }) => ({
      path,
      sizeBytes: Buffer.byteLength(content),
    }))
  );
  assert.equal(secondFile.nextOffset, null);
  assert.equal(await call(other, "list_bundle_files", { id: bundle.id }), null);

  const preview = await fetch(bundle.url, { headers: { cookie: ownerCookie }, redirect: "manual" });
  assert.equal(preview.status, 303);
  assert.match(preview.headers.get("location") ?? "", /^\/p\//);
  const forbiddenPreview = await fetch(bundle.url, { headers: { cookie: otherCookie } });
  assert.equal(forbiddenPreview.status, 404);

  assert.equal(await call(other, "delete_document", { id: html.id }), "not_found");
  assert.equal(await call(other, "delete_document", { id: bundle.id }), "not_found");
  assert.equal(await call(owner, "delete_document", { id: html.id }), "accepted");
  assert.equal(await call(owner, "delete_document", { id: bundle.id }), "accepted");
  assert.equal(await call(owner, "read_document", { id: html.id }), null);
  assert.deepEqual(await call(owner, "list_documents"), { documents: [], nextCursor: null });
});
