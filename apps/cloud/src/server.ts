import { once } from "node:events";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { Sql } from "postgres";
import { migrate } from "./migrate.ts";

export function createApp(sql: Sql) {
  const app = new Hono();
  app.get("/health", async (context) => {
    try {
      await sql`select 1`;
      return context.json({ ok: true, database: "ok" }, 200);
    } catch {
      return context.json({ ok: false, database: "unavailable" }, 503);
    }
  });
  return app;
}

export async function startCloud(sql: Sql, port: number) {
  await migrate(sql);
  const server = serve({ fetch: createApp(sql).fetch, port, hostname: "0.0.0.0" });
  await once(server, "listening");
  return server;
}
