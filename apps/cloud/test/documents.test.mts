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
  getOwnerUsedBytes,
} from "../src/documents.ts";
import { migrate } from "../src/migrate.ts";
import { createApp, startCloud } from "../src/server.ts";

const { TEST_DATABASE_URL, DATABASE_URL } = process.env;
const databaseUrl = TEST_DATABASE_URL || DATABASE_URL;
const origin = "http://localhost:3001";
const config = loadCloudAppConfig({ ALLOW_EMAIL_PASSWORD: "true", BETTER_AUTH_URL: origin });
const html = "<h1>Private notes</h1>";

function uploadForm(...files: [path: string, contents: string][]) {
  const form = new FormData();
  for (const [path, contents] of files) form.append("files", new Blob([contents]), path);
  return form;
}

async function multipartRequest(form: FormData) {
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  return {
    body,
    headers: {
      "content-type": encoded.headers.get("content-type") ?? "",
      "content-length": String(body.byteLength),
      origin,
    },
  };
}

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

      async function upload(cookie: string, form: FormData) {
        const { body, headers } = await multipartRequest(form);
        return app.request(`${origin}/documents`, {
          method: "POST",
          headers: { ...headers, cookie },
          body,
        });
      }

      async function findDocument(title: string) {
        const [document] = await sql<
          { id: string }[]
        >`select id from documents where title = ${title}`;
        assert.ok(document);
        return document.id;
      }

      return { sql, app, signUp, upload, findDocument };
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

    it("uploads, lists and serves a private HTML file", async (test) => {
      const { app, signUp, upload, findDocument } = await setup(test);
      const owner = await signUp("owner");
      const other = await signUp("other");
      const form = uploadForm(["notes.html", html]);
      form.set("title", "<Private notes>");
      const uploaded = await upload(owner.cookie, form);
      assert.equal(uploaded.status, 303);
      assert.equal(uploaded.headers.get("location"), "/");
      const id = await findDocument("<Private notes>");

      const workspace = await app.request(`${origin}/workspace`, {
        headers: { cookie: owner.cookie },
      });
      const page = await workspace.text();
      assert.match(page, /&lt;Private notes&gt;/);
      assert.match(page, new RegExp(`${Buffer.byteLength(html)} B of 500 MB`));
      assert.match(page, /<time datetime="/);
      assert.ok(page.includes(`href="/d/${id}/"`));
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

    it("serves nested folder assets and rejects unsafe paths and invalid uploads", async (test) => {
      const { sql, app, signUp, upload, findDocument } = await setup(test);
      const owner = await signUp("folder-owner");
      const css = "h1 { color: green }";
      const index = '<link rel="stylesheet" href="assets/site%20style.css"><h1>Folder</h1>';
      const uploaded = await upload(
        owner.cookie,
        uploadForm(["meeting/index.html", index], ["meeting/assets/site style.css", css])
      );
      assert.equal(uploaded.status, 303);
      const id = await findDocument("meeting");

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

      for (const form of [
        uploadForm(["unsafe/../index.html", html]),
        uploadForm(["nested/child/index.html", html]),
        uploadForm(["duplicate/index.html", html], ["duplicate/index.html", html]),
        uploadForm(["not-html.txt", html]),
      ]) {
        assert.equal((await upload(owner.cookie, form)).status, 400);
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
      const { app, signUp, upload, findDocument } = await setup(test);
      const owner = await signUp("token-owner");
      assert.equal((await upload(owner.cookie, uploadForm(["a.html", html]))).status, 303);
      assert.equal(
        (await upload(owner.cookie, uploadForm(["b/index.html", html], ["b/private.css", "b {}"])))
          .status,
        303
      );
      const a = await findDocument("a.html");
      const b = await findDocument("b");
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

    it("refuses missing length, large requests and requests over quota before reading the body", async (test) => {
      const { app, sql, signUp } = await setup(test);
      const owner = await signUp("quota-owner");
      await seedUsage(sql, owner.id, ACCOUNT_QUOTA_BYTES - 500);
      for (const [length, expectedStatus, error] of [
        [undefined, 411, /requires Content-Length/],
        [DOCUMENT_MAX_BYTES + 1, 413, /8 MiB/],
        [501, 413, /500 MB account storage quota/],
      ] as const) {
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              pulls++;
              controller.error(new Error("The refused upload reached its body"));
            },
          },
          { highWaterMark: 0 }
        );
        const headers = new Headers({
          origin,
          cookie: owner.cookie,
          "content-type": "multipart/form-data; boundary=refused",
        });
        if (length !== undefined) headers.set("content-length", String(length));
        const request = new Request(`${origin}/documents`, {
          method: "POST",
          headers,
          body,
          duplex: "half",
        });
        const response = await app.fetch(request);
        assert.equal(response.status, expectedStatus);
        assert.match(await response.text(), error);
        assert.equal(pulls, 0);
        assert.equal(request.bodyUsed, false);
      }
    });

    it("deletes only the owner's document and immediately makes its bytes available", async (test) => {
      const { app, sql, signUp, upload, findDocument } = await setup(test);
      const owner = await signUp("delete-owner");
      const other = await signUp("delete-other");
      const before = "x".repeat(1024);
      assert.equal((await upload(owner.cookie, uploadForm(["delete.html", before]))).status, 303);
      const id = await findDocument("delete.html");
      await seedUsage(sql, owner.id, ACCOUNT_QUOTA_BYTES - before.length);
      const next = uploadForm(["new.html", html]);
      assert.equal((await upload(owner.cookie, next)).status, 413);

      const path = `${origin}/documents/${id}/delete`;
      const remove = (cookie: string, postOrigin = origin) =>
        app.request(path, { method: "POST", headers: { origin: postOrigin, cookie } });
      assert.equal((await remove(other.cookie)).status, 404);
      assert.equal((await remove(owner.cookie, "https://elsewhere.test")).status, 403);
      assert.equal((await remove(owner.cookie)).status, 303);
      assert.equal((await sql`select 1 from document_files where document_id = ${id}`).length, 0);
      assert.equal(await getOwnerUsedBytes(sql, owner.id), ACCOUNT_QUOTA_BYTES - before.length);
      assert.equal((await upload(owner.cookie, next)).status, 303);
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
