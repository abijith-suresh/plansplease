import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it, type TestContext } from "node:test";
import { getRequestListener } from "@hono/node-server";
import postgres from "postgres";
import { loginToCloud, removeCloudCredentials, uploadCloudDocument } from "../../cli/dist/cloud.js";
import { loadCloudAppConfig } from "../src/config.ts";
import { ACCOUNT_QUOTA_BYTES, createDocument, DOCUMENT_MAX_BYTES } from "../src/documents.ts";
import { migrate } from "../src/migrate.ts";
import { createApp } from "../src/server.ts";

const { TEST_DATABASE_URL, DATABASE_URL } = process.env;
const databaseUrl = TEST_DATABASE_URL || DATABASE_URL;
const dataDirEnvKey = "PLANSPLEASE_APP_DATA_DIR";

function redirectTarget(response: Response, status: number, base: string) {
  assert.equal(response.status, status);
  const location = response.headers.get("location");
  assert.ok(location);
  return new URL(location, base);
}

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .join("; ");
}

function mockGitHub(test: TestContext) {
  const realFetch = globalThis.fetch;
  test.mock.method(globalThis, "fetch", async (...[input, init]: Parameters<typeof fetch>) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    switch (url.href) {
      case "https://github.com/login/oauth/access_token":
        assert.equal(init?.method, "POST");
        return Response.json({ access_token: "test-access-token", token_type: "bearer" });
      case "https://api.github.com/user":
        return Response.json({ id: 185, name: "CLI owner", email: "cli@example.test" });
      case "https://api.github.com/user/emails":
        return Response.json([{ email: "cli@example.test", primary: true, verified: true }]);
      default:
        assert.equal(url.hostname, "127.0.0.1");
        return realFetch(input, init);
    }
  });
}

async function runCliLogin(origin: string) {
  let sessionCookie = "";
  await loginToCloud({
    cloudUrl: origin,
    writeStatus: () => {},
    openBrowser: async (url) => {
      const signIn = await fetch(url, { redirect: "manual" });
      const github = redirectTarget(signIn, 302, origin);
      assert.equal(
        `${github.origin}${github.pathname}`,
        "https://github.com/login/oauth/authorize"
      );
      const callbackUrl = github.searchParams.get("redirect_uri");
      const oauthState = github.searchParams.get("state");
      assert.equal(callbackUrl, `${origin}/api/auth/callback/github`);
      assert.ok(oauthState);

      const callback = new URL(callbackUrl);
      callback.search = new URLSearchParams({ code: "test-code", state: oauthState }).toString();
      const signedIn = await fetch(callback, {
        redirect: "manual",
        headers: { cookie: cookies(signIn) },
      });
      const authorizeUrl = redirectTarget(signedIn, 302, origin);
      assert.equal(authorizeUrl.pathname, "/cli/authorize");
      sessionCookie = cookies(signedIn);
      assert.ok(sessionCookie);

      const consent = await fetch(authorizeUrl, { headers: { cookie: sessionCookie } });
      assert.equal(consent.status, 200);
      assert.match(await consent.text(), /Authorize local CLI/);
      const submitConsent = (requestOrigin: string, cookie: string) =>
        fetch(authorizeUrl, {
          method: "POST",
          redirect: "manual",
          headers: { origin: requestOrigin, cookie },
        });
      assert.equal((await submitConsent("https://other.example", sessionCookie)).status, 403);
      assert.equal((await submitConsent(origin, "")).status, 401);

      const authorized = await submitConsent(origin, sessionCookie);
      const loopback = redirectTarget(authorized, 303, origin);
      assert.equal(
        `${loopback.origin}${loopback.pathname}`,
        authorizeUrl.searchParams.get("redirect_uri")
      );
      assert.equal(loopback.search, "");
      const fragment = new URLSearchParams(loopback.hash.slice(1));
      assert.equal(fragment.get("state"), authorizeUrl.searchParams.get("state"));
      assert.match(fragment.get("token") ?? "", /^[A-Za-z0-9_-]{43}$/);

      // Do what the CLI's loopback page does with the fragment after navigation.
      loopback.hash = "";
      const page = await fetch(loopback);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Finishing plansplease sign-in/);
      const result = await fetch(loopback, {
        method: "POST",
        headers: { origin: loopback.origin, "content-type": "application/json" },
        body: JSON.stringify(Object.fromEntries(fragment)),
      });
      assert.equal(result.status, 200);
    },
  });
  return sessionCookie;
}

if (!databaseUrl) {
  it("CLI integration tests", {
    skip: "Set TEST_DATABASE_URL or DATABASE_URL to run them",
  }, () => {});
} else {
  const testDatabaseUrl = databaseUrl;
  describe("cloud CLI with PostgreSQL", () => {
    const admin = postgres(testDatabaseUrl, { connect_timeout: 5, onnotice: () => {} });
    after(() => admin.end());

    async function setup(test: TestContext) {
      const schema = `cloud_cli_${randomUUID().replaceAll("-", "")}`;
      await admin`create schema ${admin(schema)}`;
      const sql = postgres(testDatabaseUrl, {
        connect_timeout: 5,
        connection: { search_path: schema },
        onnotice: () => {},
      });
      test.after(async () => {
        await sql.end({ timeout: 1 });
        await admin`drop schema ${admin(schema)} cascade`;
      });
      await migrate(sql);

      const root = await mkdtemp(join(tmpdir(), "plansplease-cloud-cli-"));
      const dataDir = join(root, "data");
      const previous = process.env[dataDirEnvKey];
      process.env[dataDirEnvKey] = dataDir;
      test.after(async () => {
        if (previous === undefined) delete process.env[dataDirEnvKey];
        else process.env[dataDirEnvKey] = previous;
        await rm(root, { recursive: true, force: true });
      });

      const server = createServer().listen(0, "127.0.0.1");
      test.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const app = createApp(
        sql,
        loadCloudAppConfig({
          BETTER_AUTH_URL: origin,
          ALLOW_EMAIL_PASSWORD: "true",
          GITHUB_CLIENT_ID: "test-client-id",
          GITHUB_CLIENT_SECRET: "test-client-secret",
        })
      );
      server.on("request", getRequestListener(app.fetch));
      mockGitHub(test);
      const credentialPath = join(dataDir, "cloud-credentials.json");

      async function readToken() {
        const { token, cloudUrl, version } = JSON.parse(await readFile(credentialPath, "utf8"));
        assert.equal(cloudUrl, origin);
        assert.equal(version, 1);
        assert.match(token, /^plansplease_cli_[A-Za-z0-9_-]{43}$/);
        return token as string;
      }

      return { sql, origin, root, credentialPath, readToken };
    }

    it("runs the current CLI login, file and folder uploads, and logout", async (test) => {
      const { sql, origin, root, credentialPath, readToken } = await setup(test);
      const cookie = await runCliLogin(origin);
      const token = await readToken();
      const [credential] = await sql<{ token_hash: Buffer; user_id: string }[]>`
        select token_hash, user_id from cli_credentials
      `;
      assert.ok(credential);
      assert.deepEqual(credential.token_hash, createHash("sha256").update(token).digest());

      const file = join(root, "notes.html");
      const html = Buffer.alloc(DOCUMENT_MAX_BYTES, 32);
      html.write("<h1>CLI notes</h1>");
      await writeFile(file, html);
      const standalone = await uploadCloudDocument(file);
      assert.equal(standalone.url, `${origin}/api/documents/${standalone.id}`);
      const filePreview = await fetch(standalone.url, { headers: { cookie } });
      assert.equal(filePreview.status, 200);
      assert.deepEqual(Buffer.from(await filePreview.arrayBuffer()), html);

      const folder = join(root, "artifact");
      const index = '<link rel="stylesheet" href="assets/site.css"><h1>CLI folder</h1>';
      const css = "h1 { color: red; }";
      await mkdir(join(folder, "assets"), { recursive: true });
      await writeFile(join(folder, "index.html"), index);
      await writeFile(join(folder, "assets", "site.css"), css);
      const bundle = await uploadCloudDocument(folder);
      const folderPreview = await fetch(bundle.url, { headers: { cookie } });
      assert.equal(folderPreview.status, 200);
      assert.equal(await folderPreview.text(), index);
      const asset = await fetch(new URL("assets/site.css", folderPreview.url));
      assert.equal(asset.headers.get("content-type"), "text/css; charset=utf-8");
      assert.equal(await asset.text(), css);

      const authorization = `Bearer ${token}`;
      const list = await fetch(`${origin}/api/documents`, { headers: { authorization } });
      assert.equal(list.status, 200);
      const documents = (await list.json()) as { _id: string }[];
      assert.deepEqual(
        documents.map(({ _id }) => _id),
        [bundle.id, standalone.id]
      );

      const deleted = await fetch(standalone.url, { method: "DELETE", headers: { authorization } });
      assert.equal(deleted.status, 204);
      const removed = await fetch(standalone.url, { headers: { cookie } });
      assert.equal(removed.status, 404);

      // Fill the account with metadata to check the exact remaining byte and CLI error text.
      const remaining = ACCOUNT_QUOTA_BYTES - Buffer.byteLength(index) - Buffer.byteLength(css) - 1;
      await sql`
        insert into documents (id, user_id, title, kind, total_size_bytes)
        select gen_random_uuid()::text, ${credential.user_id}, 'Quota fixture', 'file',
          least(${DOCUMENT_MAX_BYTES}::int, ${remaining}::int - i * ${DOCUMENT_MAX_BYTES}::int)
        from generate_series(0, ${Math.ceil(remaining / DOCUMENT_MAX_BYTES) - 1}::int) as i
      `;
      await writeFile(file, "x");
      await uploadCloudDocument(file);
      await assert.rejects(
        uploadCloudDocument(file),
        /Your account storage limit has been reached/
      );

      await removeCloudCredentials();
      await assert.rejects(readFile(credentialPath), { code: "ENOENT" });
      assert.equal((await sql`select token_hash from cli_credentials`).length, 0);
      const rejected = await fetch(`${origin}/api/documents`, { headers: { authorization } });
      assert.equal(rejected.status, 401);
      assert.deepEqual(await rejected.json(), { error: "Authentication required" });
      const alreadyRevoked = await fetch(`${origin}/api/cli/session`, {
        method: "DELETE",
        headers: { authorization },
      });
      assert.equal(alreadyRevoked.status, 204);
    });

    it("limits CLI credentials to their account's document API and rejects page and MCP requests", async (test) => {
      const { sql, origin, root, readToken } = await setup(test);
      const cookie = await runCliLogin(origin);
      const authorization = `Bearer ${await readToken()}`;
      const file = join(root, "private.html");
      await writeFile(file, "<p>Private</p>");
      const document = await uploadCloudDocument(file);

      const workspace = await fetch(`${origin}/workspace`, {
        headers: { authorization },
        redirect: "manual",
      });
      assert.equal(redirectTarget(workspace, 302, origin).pathname, "/sign-in");
      for (const url of [document.url, `${origin}/d/${document.id}/`]) {
        const preview = await fetch(url, { headers: { authorization } });
        assert.equal(preview.status, 404);
      }
      const pageDelete = await fetch(`${origin}/documents/${document.id}/delete`, {
        method: "POST",
        headers: { authorization, origin },
        redirect: "manual",
      });
      assert.equal(redirectTarget(pageDelete, 303, origin).pathname, "/sign-in");
      assert.equal((await fetch(document.url, { headers: { cookie } })).status, 200);

      const mcp = await fetch(`${origin}/mcp`, { method: "POST", headers: { authorization } });
      assert.ok([401, 403, 404].includes(mcp.status));

      const local = await fetch(`${origin}/auth/sign-up`, {
        method: "POST",
        headers: { origin },
        redirect: "manual",
        body: new URLSearchParams({
          name: "Local user",
          email: "local@example.test",
          password: "local-test-password",
        }),
      });
      assert.equal(local.status, 303);
      const localCookie = cookies(local);
      const state = "x".repeat(43);
      const attempt = (redirectUri: string, cookie: string) =>
        fetch(
          `${origin}/cli/authorize?${new URLSearchParams({ redirect_uri: redirectUri, state })}`,
          { method: "POST", headers: { origin, cookie }, redirect: "manual" }
        );
      assert.equal((await attempt("https://other.example/callback", cookie)).status, 400);
      assert.equal((await attempt("http://127.0.0.1:1234/callback", localCookie)).status, 401);
      assert.equal((await sql`select token_hash from cli_credentials`).length, 1);

      const [otherUser] = await sql<
        { id: string }[]
      >`select id from "user" where email = 'local@example.test'`;
      assert.ok(otherUser);
      const otherDocument = await createDocument(sql, {
        userId: otherUser.id,
        title: "Other document",
        kind: "file",
        files: [{ relativePath: "index.html", bytes: Buffer.from("<p>Other account</p>") }],
      });
      const otherUrl = `${origin}/api/documents/${otherDocument.id}`;
      const deleteOther = await fetch(otherUrl, { method: "DELETE", headers: { authorization } });
      assert.equal(deleteOther.status, 404);
      const list = await fetch(`${origin}/api/documents`, { headers: { authorization } });
      assert.equal(list.status, 200);
      const documents = (await list.json()) as { _id: string }[];
      assert.deepEqual(
        documents.map(({ _id }) => _id),
        [document.id]
      );
    });
  });
}
