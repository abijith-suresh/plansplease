import assert from "node:assert/strict";
import { test } from "node:test";
import { harness, http } from "./harness.mts";

test("manager isolates assets and operations and consumes each code once", async (t) => {
  const h = harness(t);
  const ui = await h.json("ui");
  const { origin, hash } = new URL(ui.url);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert(Math.abs(Date.parse(ui.expiresAt) - Date.now() - 60000) < 5000);
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  for (const [key, value] of Object.entries({
    "cache-control": "no-store",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
  }))
    assert.equal(page.headers.get(key), value);
  const path = "/api/session";
  const code = hash.slice(1);
  const type = { "content-type": "application/json" };
  const headers = { ...type, origin };
  assert.equal((await http(origin, path, type, { code })).status, 403);
  for (const changes of [
    { host: "other" },
    { origin: "http://localhost:4777" },
    { "sec-fetch-site": "cross-site" },
    { "content-type": "text/plain" },
  ]) {
    assert.equal((await http(origin, path, { ...headers, ...changes }, { code })).status, 403);
  }
  let token = "";
  async function post(name: string, input: unknown = {}) {
    const { status, text } = await http(
      origin,
      `/api/${name}`,
      {
        ...headers,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      input
    );
    const reply = JSON.parse(text);
    assert.equal(
      status,
      reply.error?.code === "Unauthorized" ? 401 : reply.error?.code === "Forbidden" ? 403 : 200
    );
    return reply;
  }
  assert.equal((await post("session", { code: "x".repeat(4096) })).error.code, "InputInvalid");
  assert.equal((await post("status")).error.code, "Unauthorized");
  const sessions = await Promise.all([post("session", { code }), post("session", { code })]);
  assert.equal(sessions.filter((s) => s.error?.code === "Unauthorized").length, 1);
  const session = sessions.find((s) => s.ok).data;
  assert(Math.abs(Date.parse(session.expiresAt) - Date.now() - 8 * 3600000) < 5000);
  token = session.token;
  for (const op of ["publish", "ui", "get", "unknown", "settings%20get"])
    assert.equal((await post(op)).error.code, "Forbidden");
  assert.equal((await post("settings/set", { capBytes: 10 })).data.capBytes, 10);
  assert.equal((await post("settings/set", { expiryDays: 0 })).error.code, "InputInvalid");
  assert.deepEqual((await post("settings/get")).data, await h.json("config"));
  h.file("page.htm", "hello");
  const pageData = await h.json("publish", "page.htm");
  assert.deepEqual((await post("list")).data.snapshots, [pageData]);
  assert.equal((await post("status")).data.bytes, 5);
  assert.equal((await post("delete", { id: pageData.id })).ok, true);
  assert.equal((await h.json("list")).total, 0);
  assert((await post("logout")).ok);
  assert.equal((await post("status")).error.code, "Unauthorized");
  const next = new URL((await h.json("ui")).url);
  assert.equal(next.origin, origin);
  token = (await post("session", { code: next.hash.slice(1) })).data.token;
  assert((await post("stop")).data.stopped);
  assert.deepEqual(await h.json("status"), { running: false });
});
