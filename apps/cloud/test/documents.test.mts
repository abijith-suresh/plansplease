import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { after, describe, it, type TestContext } from "node:test";
import postgres, { type Sql } from "postgres";
import { loadCloudAppConfig } from "../src/config.ts";
import {
  ACCOUNT_QUOTA_BYTES,
  createDocument,
  DOCUMENT_MAX_BYTES,
  DocumentQuotaExceededError,
  DocumentValidationError,
  getOwnerUsedBytes,
} from "../src/documents.ts";
import { migrate } from "../src/migrate.ts";
import { createApp, startCloud } from "../src/server.ts";

const { TEST_DATABASE_URL, DATABASE_URL } = process.env;
const databaseUrl = TEST_DATABASE_URL || DATABASE_URL;
const origin = "http://localhost:3001";
const config = loadCloudAppConfig({ ALLOW_EMAIL_PASSWORD: "true", BETTER_AUTH_URL: origin });
const html = "<h1>Private notes</h1>";
const encoder = new TextEncoder();

function assertPreviewHeaders(response: Response) {
  const policy = response.headers.get("content-security-policy");
  assert.ok(policy?.includes("sandbox allow-scripts"));
  assert.doesNotMatch(policy ?? "", /allow-same-origin/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("set-cookie"), null);
}

async function previewLocation(app: ReturnType<typeof createApp>, cookie: string, id: string) {
  const redirect = await app.request(`${origin}/d/${id}/`, { headers: { cookie } });
  assert.equal(redirect.status, 303);
  assertPreviewHeaders(redirect);
  const location = redirect.headers.get("location");
  assert.ok(location && /^\/p\/[A-Za-z0-9_-]+\/$/.test(location));
  return location;
}

if (!databaseUrl) {
  it("cloud document integration tests", {
    skip: "Set TEST_DATABASE_URL or DATABASE_URL to run them",
  }, () => {});
} else {
  const testDatabaseUrl = databaseUrl;
  describe("browser documents with PostgreSQL", () => {
    const admin = postgres(testDatabaseUrl, { connect_timeout: 5, onnotice: () => {} });
    after(() => admin.end());

    async function setup(test: TestContext) {
      const schema = `cloud_docs_${randomUUID().replaceAll("-", "")}`;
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
      const app = createApp(sql, config);

      async function signUp(name: string) {
        const email = `${name}@example.test`;
        const response = await app.request(`${origin}/auth/sign-up`, {
          method: "POST",
          headers: { origin },
          body: new URLSearchParams({ name, email, password: "a-local-example-password" }),
        });
        assert.equal(response.status, 303);
        const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
        assert.ok(cookie);
        const [user] = await sql<{ id: string }[]>`select id from "user" where email = ${email}`;
        assert.ok(user);
        return { cookie, id: user.id };
      }

      async function createHtmlDocument(userId: string, title: string, content = html) {
        return createDocument(sql, {
          userId,
          title,
          kind: "file",
          files: [{ relativePath: "index.html", bytes: encoder.encode(content) }],
        });
      }

      async function createFolderDocument(
        userId: string,
        title: string,
        files: readonly (readonly [relativePath: string, contents: string])[]
      ) {
        return createDocument(sql, {
          userId,
          title,
          kind: "folder",
          files: files.map(([relativePath, contents]) => ({
            relativePath,
            bytes: encoder.encode(contents),
          })),
        });
      }

      return { sql, app, signUp, createHtmlDocument, createFolderDocument };
    }

    async function seedUsage(sql: Sql, owner: string, bytes: number) {
      // Quota is metadata-based. Seed near the limit without allocating 500 MB of bytea.
      await sql`
        insert into documents (id, user_id, title, kind, total_size_bytes)
        select gen_random_uuid()::text, ${owner}, 'Quota fixture', 'file',
          least(${DOCUMENT_MAX_BYTES}::int, ${bytes}::int - i * ${DOCUMENT_MAX_BYTES}::int)
        from generate_series(0, ${Math.ceil(bytes / DOCUMENT_MAX_BYTES) - 1}::int) as i
      `;
    }

    it("lists and serves a private HTML file without offering browser upload", async (test) => {
      const { app, signUp, createHtmlDocument } = await setup(test);
      const owner = await signUp("owner");
      const other = await signUp("other");
      const { id } = await createHtmlDocument(owner.id, "<Private notes>");

      const uploadRoute = await app.request(`${origin}/documents`, {
        method: "POST",
        headers: { origin, cookie: owner.cookie },
      });
      assert.equal(uploadRoute.status, 404);

      const workspace = await app.request(`${origin}/workspace`, {
        headers: { cookie: owner.cookie },
      });
      const page = await workspace.text();
      assert.match(page, /&lt;Private notes&gt;/);
      assert.match(page, new RegExp(`${Buffer.byteLength(html)} B of 500 MB`));
      assert.match(page, /<time datetime="/);
      assert.ok(page.includes(`href="/d/${id}/"`));
      assert.doesNotMatch(page, /action="\/documents"/);
      assert.doesNotMatch(page, /type="file"/);
      assert.doesNotMatch(page, /Upload a document/);
      const otherWorkspace = await app.request(`${origin}/workspace`, {
        headers: { cookie: other.cookie },
      });
      assert.doesNotMatch(await otherWorkspace.text(), /Private notes/);

      const path = `${origin}/d/${id}/`;
      const location = await previewLocation(app, owner.cookie, id);
      const preview = await app.request(`${origin}${location}`);
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(await preview.text(), html);
      assertPreviewHeaders(preview);

      for (const cookie of ["", other.cookie]) {
        const denied = await app.request(path, { headers: { cookie } });
        assert.equal(denied.status, 404);
        assertPreviewHeaders(denied);
      }
    });

    it("serves nested folder assets and rejects unsafe paths and invalid creates", async (test) => {
      const { sql, app, signUp, createFolderDocument } = await setup(test);
      const owner = await signUp("folder-owner");
      const css = "h1 { color: green }";
      const index = '<link rel="stylesheet" href="assets/site%20style.css"><h1>Folder</h1>';
      const { id } = await createFolderDocument(owner.id, "meeting", [
        ["index.html", index],
        ["assets/site style.css", css],
      ]);

      const root = await previewLocation(app, owner.cookie, id);
      const asset = `${root}assets/site%20style.css`;
      const preview = await app.request(`${origin}${root}`);
      assert.equal(await preview.text(), index);
      assertPreviewHeaders(preview);
      const stylesheet = await app.request(`${origin}${asset}`);
      assert.equal(stylesheet.status, 200);
      assert.equal(stylesheet.headers.get("content-type"), "text/css; charset=utf-8");
      assert.equal(await stylesheet.text(), css);
      assertPreviewHeaders(stylesheet);

      const server = await startCloud(sql, 0, config);
      test.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      for (const suffix of [
        "assets/../index.html",
        "assets/%2e%2e/index.html",
        "assets%2F..%2Findex.html",
        "assets/%5Cindex.html",
      ]) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
          const request = httpRequest(
            {
              host: "127.0.0.1",
              port: address.port,
              path: root + suffix,
            },
            (response) => {
              response.resume();
              resolve(response.statusCode);
            }
          );
          request.on("error", reject);
          request.end();
        });
        assert.equal(status, 404, suffix);
      }

      for (const invalidFiles of [
        [["unsafe/../index.html", html]] as const,
        [["child/index.html", html]] as const,
        [
          ["index.html", html],
          ["index.html", html],
        ] as const,
      ]) {
        await assert.rejects(
          createFolderDocument(owner.id, "invalid", invalidFiles),
          DocumentValidationError
        );
      }
      const [{ count } = { count: 0 }] = await sql<
        { count: number }[]
      >`select count(*)::int as count from documents`;
      assert.equal(count, 1);

      const signedOut = await app.request(`${origin}/auth/sign-out`, {
        method: "POST",
        headers: { origin, cookie: owner.cookie },
      });
      assert.equal(signedOut.status, 303);
      assert.equal((await app.request(`${origin}/d/${id}/`)).status, 404);
      assert.equal((await app.request(`${origin}${asset}`)).status, 200);
    });

    it("binds signed previews to one document and rejects expired or tampered tokens", async (test) => {
      const { app, signUp, createHtmlDocument, createFolderDocument } = await setup(test);
      const owner = await signUp("token-owner");
      const { id: a } = await createHtmlDocument(owner.id, "a.html");
      const { id: b } = await createFolderDocument(owner.id, "b", [
        ["index.html", html],
        ["private.css", "b {}"],
      ]);
      const before = Math.floor(Date.now() / 1000);
      const location = await previewLocation(app, owner.cookie, a);
      const token = location.slice(3, -1);
      const payload = Buffer.from(token, "base64url").toString("utf8");
      const [id, rawExpiry, signature] = payload.split(".");
      assert.equal(id, a);
      const expiry = Number(rawExpiry);
      assert.ok(expiry >= before + 3600 && expiry <= Math.floor(Date.now() / 1000) + 3600);
      assert.equal((await app.request(`${origin}${location}private.css`)).status, 404);

      const signingKey = createHmac("sha256", config.betterAuthSecret)
        .update("plansplease-preview")
        .digest();
      const expired = `${a}.${before - 1}`;
      const expiredSignature = createHmac("sha256", signingKey).update(expired).digest("base64url");
      for (const invalidPayload of [
        `${b}.${rawExpiry}.${signature}`,
        `${a}.${expiry + 1}.${signature}`,
        `${expired}.${expiredSignature}`,
      ]) {
        const invalid = Buffer.from(invalidPayload).toString("base64url");
        const denied = await app.request(`${origin}/p/${invalid}/`);
        assert.equal(denied.status, 404);
        assertPreviewHeaders(denied);
      }

      const removed = await app.request(`${origin}/documents/${a}/delete`, {
        method: "POST",
        headers: { origin, cookie: owner.cookie },
      });
      assert.equal(removed.status, 303);
      const deletedPreview = await app.request(`${origin}${location}`);
      assert.equal(deletedPreview.status, 404);
      assertPreviewHeaders(deletedPreview);
    });

    it("deletes only the owner's document and immediately makes its bytes available", async (test) => {
      const { app, sql, signUp, createHtmlDocument } = await setup(test);
      const owner = await signUp("delete-owner");
      const other = await signUp("delete-other");
      const before = "x".repeat(1024);
      const { id } = await createHtmlDocument(owner.id, "delete.html", before);
      await seedUsage(sql, owner.id, ACCOUNT_QUOTA_BYTES - before.length);
      await assert.rejects(createHtmlDocument(owner.id, "new.html"), DocumentQuotaExceededError);

      const path = `${origin}/documents/${id}/delete`;
      const remove = (cookie: string, postOrigin = origin) =>
        app.request(path, { method: "POST", headers: { origin: postOrigin, cookie } });
      assert.equal((await remove(other.cookie)).status, 404);
      assert.equal((await remove(owner.cookie, "https://elsewhere.test")).status, 403);
      assert.equal((await remove(owner.cookie)).status, 303);
      assert.equal((await sql`select 1 from document_files where document_id = ${id}`).length, 0);
      assert.equal(await getOwnerUsedBytes(sql, owner.id), ACCOUNT_QUOTA_BYTES - before.length);
      await createHtmlDocument(owner.id, "new.html");
      assert.equal(
        await getOwnerUsedBytes(sql, owner.id),
        ACCOUNT_QUOTA_BYTES - before.length + html.length
      );
    });

    it("checks exact bytes under the owner lock for concurrent creates", async (test) => {
      const { sql, signUp } = await setup(test);
      const owner = await signUp("concurrent-owner");
      await seedUsage(sql, owner.id, ACCOUNT_QUOTA_BYTES - 150);
      const batch = await Promise.allSettled(
        ["First", "Second"].map((title) =>
          createDocument(sql, {
            userId: owner.id,
            title,
            kind: "file",
            files: [{ relativePath: "index.html", bytes: new Uint8Array(100) }],
          })
        )
      );
      assert.equal(batch.filter((result) => result.status === "fulfilled").length, 1);
      const rejected = batch.find((result) => result.status === "rejected");
      assert.ok(rejected?.reason instanceof DocumentQuotaExceededError);
      assert.equal(await getOwnerUsedBytes(sql, owner.id), ACCOUNT_QUOTA_BYTES - 50);
    });
  });
}
