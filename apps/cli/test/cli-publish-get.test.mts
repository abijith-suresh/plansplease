import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  cliEntryPath as cli,
  createLocalFixture,
  documentIdFromUrl,
  homeEnvironment,
  type PipedChild,
  readDocumentMetadata,
  waitFor,
  waitForExit,
  withTempDirectory,
} from "./support/helpers.mts";

test("publish validates before startup and preserves the source file", async (t) => {
  const { runtimeRoot, runtimeDir, executeInFixture, cleanup } =
    await createLocalFixture("publish-validation");
  t.after(cleanup);
  const invalidPath = join(runtimeRoot, "source.txt");
  writeFileSync(invalidPath, "not html");
  const invalid = executeInFixture("publish", invalidPath);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /only \.html and \.htm files are supported/);
  assert.equal(existsSync(runtimeDir), false);

  const oversizedPath = join(runtimeRoot, "oversized.html");
  writeFileSync(oversizedPath, Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
  const oversized = executeInFixture("publish", oversizedPath);
  assert.equal(oversized.status, 1);
  assert.equal(oversized.stdout, "");
  assert.match(oversized.stderr, /must not exceed 10485760 bytes/);
  assert.equal(existsSync(runtimeDir), false);
});

test("publish removes a prepared page bundle when daemon startup fails", () =>
  withTempDirectory("plansplease-publish-cleanup-test-", async (runtimeRoot) => {
    const temporaryFiles = join(runtimeRoot, "tmp");
    const site = join(runtimeRoot, "site");
    mkdirSync(temporaryFiles);
    mkdirSync(site);
    writeFileSync(join(site, "index.html"), "<h1>blocked</h1>");

    const blocker = createServer();
    await new Promise<void>((resolvePromise, rejectPromise) => {
      blocker.once("error", rejectPromise);
      blocker.listen(0, "127.0.0.1", resolvePromise);
    });
    const address = blocker.address();
    assert.ok(address !== null && typeof address !== "string");
    const environment = {
      ...homeEnvironment(runtimeRoot),
      NODE_ENV: "test",
      PLANSPLEASE_TEST_DAEMON_PORT: String(address.port),
      TMPDIR: temporaryFiles,
      TEMP: temporaryFiles,
      TMP: temporaryFiles,
    };

    try {
      const result = spawnSync(process.execPath, [cli, "publish", site], {
        encoding: "utf8",
        env: environment,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /Could not publish/);
      assert.deepEqual(readdirSync(temporaryFiles), []);
    } finally {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        blocker.close((cause) => (cause === undefined ? resolvePromise() : rejectPromise(cause)));
      });
    }
  }));

test("publish budgets a slow maximum-size publication before returning its committed URL", async () => {
  const { runtimeRoot, port, environment, cleanup } = await createLocalFixture("publish-timeout", {
    PLANSPLEASE_TEST_DAEMON_PUBLISH_PAUSE_MS: "1500",
  });
  const sourcePath = join(runtimeRoot, "slow.html");
  writeFileSync(sourcePath, Buffer.alloc(10 * 1024 * 1024, 0x61));

  try {
    const published = spawnSync(process.execPath, [cli, "publish", sourcePath], {
      encoding: "utf8",
      env: environment,
      timeout: 30_000,
    });
    assert.equal(published.status, 0, published.stderr);
    assert.equal(published.stderr, "");
    assert.match(published.stdout, new RegExp(`^http://localhost:${port}/[A-Za-z0-9_-]{21}\\n$`));
    const retrieved = await fetch(published.stdout.trim().replace("localhost", "127.0.0.1"));
    assert.equal(retrieved.status, 200);
    assert.equal((await retrieved.arrayBuffer()).byteLength, 10 * 1024 * 1024);
  } finally {
    await cleanup();
  }
});

test("publish starts or reuses the daemon, serves raw immutable HTML, and records access after retrieval", async () => {
  const { runtimeRoot, appDataDir, port, executeInFixture, cleanup } =
    await createLocalFixture("publish");
  const sourcePath = join(runtimeRoot, "source.html");
  const original = "<!doctype html><html><body><h1>snapshot one</h1></body></html>";
  writeFileSync(sourcePath, original);
  let database: DatabaseSync | undefined;

  try {
    const first = executeInFixture("publish", sourcePath);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stderr, "");
    assert.match(first.stdout, new RegExp(`^http://localhost:${port}/[A-Za-z0-9_-]{21}\\n$`));
    assert.equal(readFileSync(sourcePath, "utf8"), original);
    const firstUrl = first.stdout.trim();
    const firstBrowserUrl = firstUrl.replace("localhost", "127.0.0.1");

    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const before = readDocumentMetadata(database, documentIdFromUrl(firstUrl));
    assert.ok(before);
    database.close();
    database = undefined;

    writeFileSync(sourcePath, "<!doctype html><html><body>changed source</body></html>");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const retrieved = await fetch(firstBrowserUrl);
    assert.equal(retrieved.status, 200);
    assert.equal(retrieved.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(await retrieved.text(), original);
    const after = await waitFor(() => {
      database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
      try {
        const result = readDocumentMetadata(database, documentIdFromUrl(firstUrl));
        return result !== undefined && result.lastAccessedAt > before.lastAccessedAt
          ? result
          : undefined;
      } finally {
        database.close();
        database = undefined;
      }
    });
    assert.equal(after.createdAt, before.createdAt);

    const missing = await fetch(`http://127.0.0.1:${port}/_____________________`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(await missing.text(), /<h1>Not found<\/h1>/);
    const method = await fetch(firstBrowserUrl, { method: "POST" });
    assert.equal(method.status, 405);
    assert.match(method.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(await method.text(), /<h1>Method not allowed<\/h1>/);

    const unauthorized = await fetch(`http://127.0.0.1:${port}/__plansplease/publish`, {
      method: "POST",
      body: JSON.stringify({ sourcePath }),
    });
    assert.equal(unauthorized.status, 401);

    const second = executeInFixture("publish", sourcePath);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stderr, "");
    assert.match(second.stdout, new RegExp(`^http://localhost:${port}/[A-Za-z0-9_-]{21}\\n$`));
    assert.notEqual(second.stdout, first.stdout);
    const secondRetrieved = await fetch(second.stdout.trim().replace("localhost", "127.0.0.1"));
    assert.equal(
      await secondRetrieved.text(),
      "<!doctype html><html><body>changed source</body></html>"
    );
    const firstAgain = await fetch(firstBrowserUrl);
    assert.equal(await firstAgain.text(), original);
  } finally {
    database?.close();
    await cleanup();
  }
});

test("publish accepts a page folder and serves its root and assets", async () => {
  const { runtimeRoot, port, executeInFixture, cleanup } = await createLocalFixture("page-folder");
  const site = join(runtimeRoot, "site");
  mkdirSync(join(site, "assets"), { recursive: true });
  writeFileSync(join(site, "index.html"), "<h1>folder home</h1>");
  writeFileSync(join(site, "assets", "app.css"), "body { color: blue; }");

  try {
    const published = executeInFixture("publish", site);
    assert.equal(published.status, 0, published.stderr);
    assert.equal(published.stderr, "");
    const url = published.stdout.trim();
    const id = documentIdFromUrl(url);
    assert.match(id, /^[A-Za-z0-9_-]{21}$/);

    const page = await fetch(url.replace("localhost", "127.0.0.1"));
    assert.equal(page.status, 200);
    assert.equal(await page.text(), "<h1>folder home</h1>");
    const stylesheet = await fetch(`http://127.0.0.1:${port}/${id}/assets/app.css`);
    assert.equal(stylesheet.status, 200);
    assert.equal(stylesheet.headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal(await stylesheet.text(), "body { color: blue; }");
    assert.equal(readFileSync(join(site, "index.html"), "utf8"), "<h1>folder home</h1>");
  } finally {
    await cleanup();
  }
});

test("publish names snapshots after the file or folder and --name overrides both", async () => {
  const { runtimeRoot, executeInFixture, cleanup } = await createLocalFixture("snapshot-names");
  const site = join(runtimeRoot, "design_system-audit");
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "index.html"), "<h1>audit</h1>");
  const file = join(runtimeRoot, "typescript-v6-vs-v7-comparison.html");
  writeFileSync(file, "<h1>comparison</h1>");

  try {
    const names = new Map<string, string | null>();
    for (const [args, expected] of [
      [[file], "Typescript v6 vs v7 comparison"],
      [[site], "Design system audit"],
      [["--name", "  Quarterly   review ", file], "Quarterly review"],
      [[`--name=Audit for ${"Ω"}`, site], "Audit for Ω"],
    ] as const) {
      const published = executeInFixture("publish", "--json", ...args);
      assert.equal(published.status, 0, published.stderr);
      const result = JSON.parse(published.stdout);
      assert.equal(result.name, expected);
      names.set(result.id, expected);
    }
    const listed = JSON.parse(executeInFixture("list", "--json").stdout);
    assert.deepEqual(
      new Map(listed.snapshots.map((row: { id: string; name: string }) => [row.id, row.name])),
      names
    );

    for (const name of ["", "   ", "x".repeat(201)]) {
      const rejected = executeInFixture("publish", "--json", `--name=${name}`, file);
      assert.equal(rejected.status, 1);
      assert.equal(rejected.stdout, "");
      assert.match(JSON.parse(rejected.stderr).error.message, /--name/);
    }
    const repeated = executeInFixture("publish", "--name", "a", "--name", "b", file);
    assert.equal(repeated.status, 1);
    assert.match(repeated.stderr, /cannot be repeated/);
    assert.equal(JSON.parse(executeInFixture("list", "--json").stdout).snapshots.length, 4);
  } finally {
    await cleanup();
  }
});

test("get streams exact bytes across daemon restart and only records successful access", async () => {
  const { runtimeRoot, appDataDir, environment, executeInFixture, cleanup } =
    await createLocalFixture("get");
  const executeRawInFixture = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: null,
      env: environment,
      maxBuffer: 4 * 1024 * 1024,
    });
  const sourcePath = join(runtimeRoot, "large.html");
  const original = Buffer.concat([
    Buffer.from("<!doctype html><html><body>\0"),
    Buffer.alloc(2 * 1024 * 1024, 0x61),
    Buffer.from("</body></html>\n"),
  ]);
  writeFileSync(sourcePath, original);
  let database: DatabaseSync | undefined;

  try {
    const published = executeInFixture("publish", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const url = published.stdout.trim();
    const id = url.slice(url.lastIndexOf("/") + 1);
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const before = readDocumentMetadata(database, id);
    assert.ok(before);
    database.close();
    database = undefined;

    const retrieved = executeRawInFixture("get", id);
    assert.equal(retrieved.status, 0, retrieved.stderr?.toString());
    assert.equal(retrieved.stderr.length, 0);
    assert.deepEqual(retrieved.stdout, original);

    const after = await waitFor(() => {
      database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
      try {
        const row = readDocumentMetadata(database, id);
        return row !== undefined && row.lastAccessedAt > before.lastAccessedAt ? row : undefined;
      } finally {
        database.close();
        database = undefined;
      }
    });
    assert.equal(after.createdAt, before.createdAt);

    const restarted = executeInFixture("restart");
    assert.equal(restarted.status, 0, restarted.stderr);
    const retrievedByUrl = executeRawInFixture("get", url);
    assert.equal(retrievedByUrl.status, 0, retrievedByUrl.stderr?.toString());
    assert.deepEqual(retrievedByUrl.stdout, original);

    const missing = executeRawInFixture("get", "z".repeat(21));
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout.length, 0);
    assert.match(missing.stderr.toString(), /was not found/);
  } finally {
    database?.close();
    await cleanup();
  }
});

test("get honors stdout backpressure and records access after the slow consumer finishes", async () => {
  const { runtimeRoot, appDataDir, environment, executeInFixture, cleanup } =
    await createLocalFixture("get-backpressure");
  const sourcePath = join(runtimeRoot, "backpressure.html");
  const original = Buffer.concat([
    Buffer.from("<!doctype html><body>"),
    Buffer.alloc(2 * 1024 * 1024, 0x62),
    Buffer.from("</body>"),
  ]);
  writeFileSync(sourcePath, original);
  let child: PipedChild | undefined;

  try {
    const published = executeInFixture("publish", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const id = documentIdFromUrl(published.stdout.trim());

    const beforeDatabase = new DatabaseSync(join(appDataDir, "metadata.sqlite"), {
      timeout: 5000,
    });
    const before = readDocumentMetadata(beforeDatabase, id);
    beforeDatabase.close();
    assert.ok(before);

    const transfer = spawn(process.execPath, [cli, "get", id], {
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = transfer;
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    transfer.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    const consume = (async () => {
      for await (const chunk of transfer.stdout) {
        output.push(chunk);
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
    })();
    const result = await Promise.all([consume, waitForExit(transfer)]).then((values) => values[1]);

    assert.equal(result.code, 0, Buffer.concat(errors).toString("utf8"));
    assert.deepEqual(Buffer.concat(output), original);
    const afterDatabase = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const after = readDocumentMetadata(afterDatabase, id);
    afterDatabase.close();
    assert.ok(after);
    assert.ok(after.lastAccessedAt > before.lastAccessedAt);
  } finally {
    if (child?.exitCode === null && child?.signalCode === null) {
      child.kill("SIGTERM");
      await waitForExit(child).catch(() => undefined);
    }
    await cleanup();
  }
});

test("get aborts the daemon transfer on a closed stdout consumer without recording access", async () => {
  const { runtimeRoot, appDataDir, environment, executeInFixture, cleanup } =
    await createLocalFixture("get-epipe");
  const sourcePath = join(runtimeRoot, "epipe.html");
  writeFileSync(
    sourcePath,
    Buffer.concat([
      Buffer.from("<!doctype html><body>"),
      Buffer.alloc(9 * 1024 * 1024, 0x63),
      Buffer.from("</body></html>"),
    ])
  );
  let child: PipedChild | undefined;
  let database: DatabaseSync | undefined;

  try {
    const published = executeInFixture("publish", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const id = documentIdFromUrl(published.stdout.trim());
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const before = readDocumentMetadata(database, id);
    assert.ok(before);
    database.close();
    database = undefined;

    const transfer = spawn(process.execPath, [cli, "get", id], {
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = transfer;
    transfer.stdout.pause();
    const errors: Buffer[] = [];
    transfer.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    transfer.stdout.destroy();
    const result = await waitForExit(transfer);

    assert.equal(result.code, 1, Buffer.concat(errors).toString("utf8"));
    assert.match(Buffer.concat(errors).toString("utf8"), /Could not retrieve/);
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const after = readDocumentMetadata(database, id);
    assert.ok(after);
    assert.equal(after.lastAccessedAt, before.lastAccessedAt);
  } finally {
    database?.close();
    if (child?.exitCode === null && child?.signalCode === null) {
      child.kill("SIGTERM");
      await waitForExit(child).catch(() => undefined);
    }
    await cleanup();
  }
});
