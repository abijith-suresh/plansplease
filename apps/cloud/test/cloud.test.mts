import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it, type TestContext } from "node:test";
import postgres, { type Sql } from "postgres";
import { migrate } from "../src/migrate.ts";
import { createApp, startCloud } from "../src/server.ts";

const { TEST_DATABASE_URL, DATABASE_URL } = process.env;
const databaseUrl = TEST_DATABASE_URL || DATABASE_URL;

if (!databaseUrl) {
  it("cloud integration tests", {
    skip: "Set TEST_DATABASE_URL or DATABASE_URL to run them",
  }, () => {});
} else {
  const testDatabaseUrl = databaseUrl;
  describe("cloud service with PostgreSQL", () => {
    const admin = postgres(testDatabaseUrl, { connect_timeout: 5, onnotice: () => {} });
    after(() => admin.end());

    async function createSchema(test: TestContext) {
      const schema = `cloud_test_${randomUUID().replaceAll("-", "")}`;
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

    async function boot(test: TestContext, sql: Sql) {
      const server = await startCloud(sql, 0);
      test.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      return `http://127.0.0.1:${address.port}`;
    }

    it("reports 200 after a successful database query", async (test) => {
      const connect = await createSchema(test);
      const url = await boot(test, connect());
      const response = await fetch(`${url}/health`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, database: "ok" });
    });

    it("reports 503 when the database is unavailable", async (test) => {
      const badUrl = new URL(testDatabaseUrl);
      badUrl.pathname = `/missing_${randomUUID()}`;
      const sql = postgres(badUrl.href, { connect_timeout: 5 });
      test.after(() => sql.end({ timeout: 1 }));
      const response = await createApp(sql).request("/health");
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { ok: false, database: "unavailable" });
    });

    it("applies numbered SQL once in order", async (test) => {
      const connect = await createSchema(test);
      const sql = connect();
      const directory = new URL("./fixtures/migrations/", import.meta.url);
      await migrate(sql, directory);
      const applied =
        await sql`select filename, applied_at from schema_migrations order by filename`;
      assert.deepEqual(
        applied.map(({ filename }) => filename),
        ["0001_create.sql", "0002_insert.sql"]
      );

      await migrate(sql, directory);
      assert.deepEqual(
        await sql`select filename, applied_at from schema_migrations order by filename`,
        applied
      );
      const values = await sql`select value from migration_test`;
      assert.deepEqual(
        values.map(({ value }) => value),
        [1]
      );
    });

    it("serializes concurrent boots against a fresh schema", async (test) => {
      const connect = await createSchema(test);
      const first = connect();
      const second = connect();
      const results = await Promise.allSettled([boot(test, first), boot(test, second)]);
      for (const result of results) if (result.status === "rejected") throw result.reason;
      const applied = await first`select filename from schema_migrations order by filename`;
      assert.deepEqual(
        applied.map(({ filename }) => filename),
        [
          "0001_initial.sql",
          "0002_better_auth.sql",
          "0003_documents.sql",
          "0004_cli_credentials.sql",
          "0005_hosted_mcp.sql",
        ]
      );
    });
  });
}
