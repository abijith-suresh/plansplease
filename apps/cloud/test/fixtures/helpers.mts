import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import postgres, { type Sql } from "postgres";

export const testDatabaseUrl = process.env["TEST_DATABASE_URL"] || process.env["DATABASE_URL"];

export function createAdminClient(databaseUrl: string): Sql {
  return postgres(databaseUrl, { connect_timeout: 5, onnotice: () => {} });
}

export async function createTestSchema(
  test: TestContext,
  admin: Sql,
  databaseUrl: string,
  prefix: string,
  options: { readonly closeAdmin?: boolean } = {}
) {
  const schema = `${prefix}_${randomUUID().replaceAll("-", "")}`;
  await admin`create schema ${admin(schema)}`;
  const clients: Sql[] = [];
  test.after(async () => {
    try {
      await Promise.allSettled(clients.map((client) => client.end({ timeout: 1 })));
      await admin`drop schema ${admin(schema)} cascade`;
    } finally {
      if (options.closeAdmin) {
        await admin.end({ timeout: 1 });
      }
    }
  });
  const connect = () => {
    const client = postgres(databaseUrl, {
      connect_timeout: 5,
      connection: { search_path: schema },
      onnotice: () => {},
    });
    clients.push(client);
    return client;
  };
  return { schema, connect };
}

export async function tempDirectory(test: TestContext, prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  test.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

export async function listenTestServer(test: TestContext, listener?: RequestListener) {
  const server = createServer(listener).listen(0, "127.0.0.1");
  test.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}
