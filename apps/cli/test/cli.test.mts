import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { socketPath } from "../src/shared/endpoint.ts";
import { cli, harness, http } from "./harness.mts";

test("help, status, stop and usage errors leave a new home untouched", async (t) => {
  const h = harness(t);
  assert.match((await h.ok("--version")).toString(), /\d+\.\d+\.\d+/);
  await h.ok("help", "publish");
  await h.ok("--help");
  await h.ok("publish", "report.html", "--help");
  await h.ok("help", "--help");
  assert.match((await h.ok("status")).toString(), /^Stopped\nSnapshots are in /);
  assert.deepEqual(await h.json("status"), { running: false, home: h.home });
  await h.ok("stop");
  for (const args of [
    ...["skill", "update", "restart", "clean", "usage", "build-info"].map((name) => [name]),
    ["list", "--after", "a"],
    ["list", "--limit", "0"],
    ["get", "https://example.com/123"],
    ["config", "set", "expiry-days", "3651"],
    ["publish"],
    ["stop", "--open"],
    ["stop", "--json=yes"],
  ]) {
    const result = await h.run(...args, "--json");
    assert.equal(result.code, 2, args.join(" "));
    assert.equal(JSON.parse(result.stderr).error.code, "InputInvalid");
    assert.equal(result.stdout.length, 0);
  }
  assert(!existsSync(h.home));
});

test("file bytes, immutable URLs, names, ordering, limit and delete", async (t) => {
  const h = harness(t);
  const bytes = Buffer.from([0, 1, 255, 10]);
  const name = "typescript-v6_vs-v7.HTM";
  h.file(name, bytes);
  const first = await h.json("publish", name);
  assert.equal(first.name, "Typescript v6 vs v7");
  assert.equal(first.bytes, bytes.length);
  assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{21}$/);
  for (const option of [["--name", "-h"], ["--name=-h"]])
    assert.equal((await h.json("publish", ...option, name)).name, "-h");
  h.file("-h.html", "dash");
  await h.ok("publish", "--", "-h.html");
  assert.equal((await h.json("list")).snapshots[0].name, "H");
  for (const { id } of (await h.json("list", "--limit=3")).snapshots) await h.ok("delete", id);
  h.file(name, "edited");
  assert.deepEqual(await h.ok("get", first.url), bytes);
  assert.deepEqual(await h.ok("get", first.id), bytes);
  const page = await fetch(first.url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-cache");
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await page.arrayBuffer()), bytes);
  assert.equal((await fetch(`${first.url}/index.html`)).status, 404);
  const second = await h.json("publish", name, "--name", "  New\n  page 🐝 ");
  assert.equal(second.name, "New page 🐝");
  assert.deepEqual(await h.json("list", "--limit", "1"), { snapshots: [second], total: 2 });
  for (const invalid of ["   ", "abc\u202e", "🐝".repeat(201)])
    await h.error("NameInvalid", "publish", name, "--name", invalid);
  assert.equal((await h.json("delete", first.url)).id, first.id);
  await h.error("SnapshotNotFound", "delete", first.id);
  assert.equal((await fetch(first.url)).status, 404);
  const url = (await h.ok("publish", name)).toString().trim();
  assert.equal(await (await fetch(url)).text(), "edited");
});

test("folder pages, exact asset paths, raw traversal and preview isolation", async (t) => {
  const h = harness(t);
  mkdirSync(join(h.dir, "site-v2", "css"), { recursive: true });
  h.file("site-v2/index.html", "page");
  h.file("site-v2/css/a #.css", "body {}");
  const { url, id, name } = await h.json("publish", "site-v2");
  const { origin } = new URL(url);
  assert.equal(name, "Site v2");
  assert.equal(url, `${origin}/${id}/`);
  const redirect = await fetch(url.slice(0, -1), { redirect: "manual" });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), `/${id}/`);
  const query = await fetch(`${url.slice(0, -1)}?to=a?b&c`, { redirect: "manual" });
  assert.equal(query.headers.get("location"), `/${id}/?to=a?b&c`);
  assert.equal(await (await fetch(url)).text(), "page");
  for (const ref of [id, url, url.slice(0, -1)])
    assert.equal((await h.ok("get", ref)).toString(), "page");
  const asset = "css/a%20%23.css";
  assert.equal((await h.ok("get", `${id}/${asset}`)).toString(), "body {}");
  const head = await fetch(url + asset, { method: "HEAD" });
  assert.equal(head.headers.get("content-type"), "text/css; charset=utf-8");
  assert.match(head.headers.get("cache-control") ?? "", /immutable/);
  assert.equal(head.headers.get("content-length"), "7");
  assert.equal(await head.text(), "");
  assert.equal((await h.ok("get", `http://127.0.0.1:1/${id}/${asset}?q=x`)).toString(), "body {}");
  for (const path of [
    "../index.html",
    "css/%2e%2e/index.html",
    "%2findex.html",
    "css%5ca",
    "%00",
    "%zz",
  ]) {
    assert.equal((await http(origin, `/${id}/${path}`)).status, 404);
    assert.equal((await h.run("get", url + path)).code, 2);
  }
  assert.equal((await http(origin, `/${id}/`, { host: "example.org" })).status, 403);
  assert.equal((await http(origin, `/${id}/`, { host: "localhost:9999" })).status, 200);
  assert.equal((await http(origin, "/api/list")).status, 404);
  assert.equal((await http(origin, "/api/list", {}, {})).status, 405);
});

test("file count, regular files, extension and byte limits are enforced before commit", async (t) => {
  const h = harness(t);
  assert.match(await h.error("SourceNotFound", "publish", "missing.htm"), /missing.htm/);
  h.file("text.txt", "no");
  await h.error("SourceUnsupported", "publish", "text.txt");
  const dir = join(h.dir, "site");
  mkdirSync(dir);
  await h.error("SourceUnsupported", "publish", "site");
  h.file("site/index.html", "");
  if (process.platform !== "win32") {
    const path = join(dir, "bad");
    symlinkSync("../text.txt", path);
    assert.match(await h.error("SourceUnsupported", "publish", "site"), /bad/);
    unlinkSync(path);
    symlinkSync("site", join(h.dir, "latest"));
    assert.equal((await h.json("publish", "latest")).name, "Latest");
    await h.ok("delete", (await h.json("list")).snapshots[0].id);
    execFileSync("mkfifo", [path]);
    assert.match(await h.error("SourceUnsupported", "publish", "site"), /bad/);
    unlinkSync(path);
  }
  for (let i = 1; i < 512; i++) h.file(`site/${i}`, "");
  await h.ok("publish", "site");
  h.file("site/extra", "");
  await h.error("SourceTooLarge", "publish", "site");
  const bytes = Buffer.alloc(10 * 1024 * 1024, 65);
  h.file("max.html", bytes);
  const { id } = await h.json("publish", "max.html");
  assert.deepEqual(await h.ok("get", id), bytes);
  const size = statSync(h.db).size;
  await h.ok("delete", id);
  assert(statSync(h.db).size < size / 2);
  h.file("max.html", Buffer.alloc(bytes.length + 1));
  await h.error("SourceTooLarge", "publish", "max.html");
  assert.equal((await h.json("list")).total, 1);
});

test("cap, expiry on publish and restart, page access and settings persistence", async (t) => {
  const h = harness(t);
  h.file("page.html", "123");
  assert.deepEqual(await h.json("config"), { capBytes: null, expiryDays: null });
  assert.equal((await h.json("config", "set", "storage-cap", "1.5GiB")).capBytes, 1.5 * 1024 ** 3);
  await h.ok("config", "set", "storage-cap", "9");
  const publish = () => h.json("publish", "page.html");
  const [a, b, c] = [await publish(), await publish(), await publish()];
  await h.error("CapReached", "publish", "page.html");
  await h.ok("stop");
  const db = new DatabaseSync(h.db, { timeout: 2000 });
  db.exec("UPDATE snapshots SET openedAt=0");
  db.close();
  await h.ok("get", a.id);
  assert.equal((await h.json("list")).snapshots[0].openedAt, new Date(0).toISOString());
  await fetch(c.url);
  const updated = (await h.json("list")).snapshots[0].openedAt;
  assert.notEqual(updated, new Date(0).toISOString());
  await fetch(c.url);
  assert.equal((await h.json("list")).snapshots[0].openedAt, updated);
  await h.ok("config", "set", "expiry-days", "1");
  const d = await publish();
  assert.deepEqual(
    (await h.json("list")).snapshots.map((s: { id: string }) => s.id),
    [d.id, c.id]
  );
  await h.error("SnapshotNotFound", "delete", b.id);
  await h.ok("stop");
  const old = new DatabaseSync(h.db, { timeout: 2000 });
  old.exec("UPDATE snapshots SET openedAt=0");
  old.close();
  assert.deepEqual(await h.json("config", "get"), { capBytes: 9, expiryDays: 1 });
  assert.equal((await h.json("list")).total, 0);
  assert.deepEqual(await h.json("config", "unset", "storage-cap"), {
    capBytes: null,
    expiryDays: 1,
  });
});

test("twenty cold commands share a daemon, socket auth, SIGKILL recovery and upgrade", async (t) => {
  const h = harness(t);
  const starts = await Promise.all(Array.from({ length: 20 }, () => h.json("start")));
  const { pid } = starts[0];
  assert(starts.every((s) => s.pid === pid));
  const path = join(h.home, "run", "daemon.json");
  const record = () => JSON.parse(readFileSync(path, "utf8"));
  const endpoint = () => socketPath(realpathSync.native(join(h.home, "run")), record().instance);
  const socket = createConnection(endpoint());
  socket.write(`${JSON.stringify({ operation: "stop", input: {}, token: "0".repeat(64) })}\n`);
  let reply = "";
  for await (const chunk of socket) reply += chunk;
  assert.equal(JSON.parse(reply).error.code, "Unauthorized");
  h.file("page.html", "survives");
  const before = await h.json("publish", "page.html");
  process.kill(pid, "SIGKILL");
  assert.deepEqual((await h.json("list")).snapshots, [before]);
  const next = record();
  assert.notEqual(next.pid, pid);
  writeFileSync(path, JSON.stringify({ ...next, build: "old" }));
  assert.equal((await h.ok("get", before.id)).toString(), "survives");
  assert.notEqual(record().instance, next.instance);
});

test("a daemon whose files moved or vanished gives way to a new one", async (t) => {
  const h = harness(t);
  h.file("page.html", "kept");
  await h.ok("publish", "page.html");
  // Windows refuses to move or delete files in use.
  if (process.platform === "win32") return;
  unlinkSync(h.db);
  const page = await h.json("publish", "page.html");
  assert.equal(await (await fetch(page.url)).text(), "kept");
  await h.ok("stop");
  assert.deepEqual((await h.json("list")).snapshots, [page]);

  const moved = harness(t, "moved");
  renameSync(h.home, moved.home);
  assert.deepEqual((await moved.json("list")).snapshots, [page]);
  assert(!existsSync(h.home));
});

test("a slow start gives up once its command has finished", async (t) => {
  const h = harness(t);
  const { pid, status } = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(status, 0);
  const daemon = spawnSync(process.execPath, [join(dirname(cli), "daemon.js")], {
    env: { ...process.env, PLANSPLEASE_HOME: h.home, PLANSPLEASE_CLIENT: String(pid) },
    timeout: 5000,
  });
  assert.equal(daemon.status, 0);
  assert(!existsSync(h.home));
});

test("a command whose error output nobody reads still fails", async (t) => {
  const h = harness(t);
  const child = spawn(process.execPath, [cli, "publish", "missing.html"], {
    env: { ...process.env, PLANSPLEASE_HOME: h.home },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.destroy();
  assert.deepEqual(await once(child, "close"), [1, null]);
});

test("a stalled reader does not keep a stopped daemon alive", async (t) => {
  const h = harness(t);
  h.file("max.html", Buffer.alloc(10 * 1024 * 1024, 65));
  const { id } = await h.json("publish", "max.html");
  const run = join(h.home, "run");
  const { token, instance } = JSON.parse(readFileSync(join(run, "daemon.json"), "utf8"));
  const socket = createConnection(socketPath(realpathSync.native(run), instance));
  t.after(() => socket.destroy());
  socket.on("error", () => {});
  socket.write(`${JSON.stringify({ token, operation: "get", input: { id } })}\n`);
  await once(socket, "readable");
  await h.ok("stop");
  // Starting needs the lock that the old daemon holds until it ends.
  assert.equal((await h.json("list")).total, 1);
});

test("the first chosen port survives a temporary conflict", async (t) => {
  const h = harness(t);
  h.file("a.htm", "ok");
  const page = await h.json("publish", "a.htm");
  const { port } = new URL(page.url);
  await h.ok("stop");
  const blocker = createServer();
  blocker.listen(Number(port), "127.0.0.1");
  await once(blocker, "listening");
  try {
    const [moved] = (await h.json("list")).snapshots;
    assert.notEqual(moved.url, page.url);
    assert.equal(await (await fetch(moved.url)).text(), "ok");
    await h.ok("stop");
  } finally {
    blocker.close();
  }
  assert.deepEqual((await h.json("list")).snapshots, [page]);
});

test("an unreadable store names the log that says why", async (t) => {
  const h = harness(t);
  mkdirSync(h.home);
  writeFileSync(h.db, "not a database, just some text", { mode: 0o600 });
  const log = join(h.home, "run", "daemon.log");
  assert((await h.error("StoreUnavailable", "list")).includes(log));
  assert.match(readFileSync(log, "utf8"), /not a database/);
});

test("another store version is refused and legacy files are untouched", async (t) => {
  const h = harness(t);
  mkdirSync(h.home);
  h.file("home/daemon.json", "old");
  h.file("home/settings.json", "old");
  await h.ok("start");
  await h.ok("stop");
  for (const name of ["settings.json", "daemon.json"])
    assert.equal(readFileSync(join(h.home, name), "utf8"), "old");
  const db = new DatabaseSync(h.db, { timeout: 2000 });
  db.exec("PRAGMA user_version=2");
  db.close();
  await h.error("StoreUnsupported", "list");
});

test("a folder containing a link to the live store cannot release the daemon lock", async (t) => {
  const h = harness(t);
  await h.ok("start");
  mkdirSync(join(h.dir, "bundle"));
  h.file("bundle/index.html", "page");
  linkSync(h.db, join(h.dir, "bundle", "data"));
  await h.error("SourceUnsupported", "publish", "bundle");
  const other = new DatabaseSync(h.db);
  try {
    assert.throws(() => other.exec("BEGIN EXCLUSIVE"), { errcode: 5 });
  } finally {
    other.close();
  }
});

test("a new home under a symlinked, group-writable parent stays reachable", {
  skip: process.platform === "win32",
}, async (t) => {
  const h = harness(t, "alias/home");
  const parent = join(h.dir, "parent");
  mkdirSync(parent);
  chmodSync(parent, 0o770);
  symlinkSync(parent, join(h.dir, "alias"));
  const running = await h.json("start");
  assert.equal((await h.json("status")).pid, running.pid);
});
