import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { build as esbuild } from "esbuild";
import {
  cliEntryPath as cli,
  cliPackageRoot as packageRoot,
  createLocalFixture,
  documentIdFromUrl,
  removeFixture,
  waitFor,
  waitForExit,
} from "./support/helpers.mts";

const packageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));

test("a starter crash after daemon lock adoption does not strand lifecycle commands", async () => {
  const { runtimeDir, environment, executeInFixture, cleanup } = await createLocalFixture(
    "daemon-adoption",
    { PLANSPLEASE_TEST_DAEMON_ADOPTION_PAUSE_MS: "2000" }
  );
  const starter = spawn(process.execPath, [cli, "start"], {
    env: environment,
    stdio: "ignore",
  });
  const lockPath = join(runtimeDir, "lifecycle.lock");

  try {
    const adopted = await waitFor(() => {
      const lock = JSON.parse(readFileSync(lockPath, "utf8"));
      return lock.pid !== starter.pid ? lock : undefined;
    });
    assert.notEqual(adopted.pid, starter.pid);

    starter.kill();
    await waitForExit(starter);
    await waitFor(() => JSON.parse(readFileSync(join(runtimeDir, "daemon.json"), "utf8")));
    await waitFor(() => (existsSync(lockPath) ? undefined : true));

    const restarted = executeInFixture("restart");
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.match(restarted.stdout, /restarted/);

    const stopped = executeInFixture("stop");
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.match(stopped.stdout, /stopped/);
  } finally {
    if (starter.exitCode === null && starter.signalCode === null) {
      starter.kill();
      await waitForExit(starter).catch(() => undefined);
    }
    await cleanup();
  }
});

test("data and runtime overrides isolate two CLI fixtures", async (t) => {
  const first = await createLocalFixture("first-isolated-cli");
  t.after(first.cleanup);
  const second = await createLocalFixture("second-isolated-cli");
  t.after(second.cleanup);

  const source = join(first.runtimeRoot, "first.html");
  writeFileSync(source, "<p>First fixture</p>");
  const published = first.executeInFixture("publish", "--json", source);
  assert.equal(published.status, 0, published.stderr);
  const { id } = JSON.parse(published.stdout);
  assert.deepEqual(JSON.parse(second.executeInFixture("status", "--json").stdout), {
    state: "stopped",
  });

  const secondList = second.executeInFixture("list", "--json");
  assert.equal(secondList.status, 0, secondList.stderr);
  assert.deepEqual(JSON.parse(secondList.stdout), { snapshots: [] });
  assert.equal(first.executeInFixture("get", id).stdout, "<p>First fixture</p>");
  assert.equal(second.executeInFixture("stop").status, 0);
  assert.equal(first.executeInFixture("get", id).stdout, "<p>First fixture</p>");
});

test("metadata commands emit one JSON object when requested", async () => {
  const { runtimeRoot, port, executeInFixture, cleanup } = await createLocalFixture("json-cli");

  try {
    const stopped = executeInFixture("status", "--json");
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.deepEqual(JSON.parse(stopped.stdout), { state: "stopped" });

    const started = executeInFixture("start", "--json");
    assert.equal(started.status, 0, started.stderr);
    const startedDocument = JSON.parse(started.stdout);
    assert.equal(startedDocument.state, "running");
    assert.equal(startedDocument.host, "127.0.0.1");
    assert.equal(startedDocument.port, port);
    assert.equal(startedDocument.reused, false);

    const sourcePath = join(runtimeRoot, "json.html");
    writeFileSync(sourcePath, "<main>json</main>");
    const published = executeInFixture("publish", "--json", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const publication = JSON.parse(published.stdout);
    assert.match(publication.id, /^[A-Za-z0-9_-]{21}$/);
    assert.equal(publication.url, `http://localhost:${port}/${publication.id}`);

    const running = executeInFixture("status", "--json");
    assert.equal(running.status, 0, running.stderr);
    const runningDocument = JSON.parse(running.stdout);
    assert.deepEqual(runningDocument, {
      state: "running",
      packageVersion: packageJson.version,
      host: "127.0.0.1",
      port,
      pid: runningDocument.pid,
      startedAt: runningDocument.startedAt,
    });

    const restarted = executeInFixture("restart", "--json");
    assert.equal(restarted.status, 0, restarted.stderr);
    const restartedDocument = JSON.parse(restarted.stdout);
    assert.equal(restartedDocument.state, "running");
    assert.equal(restartedDocument.host, "127.0.0.1");
    assert.equal(restartedDocument.port, port);

    const cleaned = executeInFixture("clean", "--json");
    assert.equal(cleaned.status, 0, cleaned.stderr);
    const cleanupResult = JSON.parse(cleaned.stdout);
    assert.equal(Array.isArray(cleanupResult.failures), true);
    assert.equal("processedItems" in cleanupResult || "resumable" in cleanupResult, false);
    assert.equal(
      cleanupResult.failures.some((failure: Record<string, unknown>) => "cause" in failure),
      false
    );

    const finalStop = executeInFixture("stop", "--json");
    assert.equal(finalStop.status, 0, finalStop.stderr);
    assert.deepEqual(JSON.parse(finalStop.stdout), { state: "stopped" });
  } finally {
    await cleanup();
  }
});

test("clean uses the authenticated daemon policy and startup reconciliation", async () => {
  const { runtimeRoot, appDataDir, runtimeDir, port, executeInFixture, cleanup } =
    await createLocalFixture("clean-cli");
  const sourcePath = join(runtimeRoot, "cleanup.html");
  writeFileSync(sourcePath, "cleanup me");
  let database: DatabaseSync | undefined;

  try {
    const published = executeInFixture("publish", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const documentId = documentIdFromUrl(published.stdout.trim());
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    database
      .prepare("UPDATE documents SET createdAt = 1, lastAccessedAt = 1 WHERE id = :id")
      .run({ ":id": documentId });
    database.close();
    database = undefined;

    // Nothing expires by default, however long ago it was opened.
    const untouched = executeInFixture("clean");
    assert.equal(untouched.status, 0, untouched.stderr);
    assert.match(untouched.stdout, /found no expired or inconsistent snapshots/);
    const enabled = executeInFixture("config", "set", "expiry-days", "30");
    assert.equal(enabled.status, 0, enabled.stderr);

    assert.equal(executeInFixture("stop").status, 0);
    const restartedForStartupCleanup = executeInFixture("start");
    assert.equal(restartedForStartupCleanup.status, 0, restartedForStartupCleanup.stderr);
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    assert.equal(
      database.prepare("SELECT id FROM documents WHERE id = :id").get({ ":id": documentId }),
      undefined
    );
    database.close();
    database = undefined;

    const secondPublished = executeInFixture("publish", sourcePath);
    assert.equal(secondPublished.status, 0, secondPublished.stderr);
    const secondDocumentId = documentIdFromUrl(secondPublished.stdout.trim());
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    database
      .prepare("UPDATE documents SET createdAt = 1, lastAccessedAt = 1 WHERE id = :id")
      .run({ ":id": secondDocumentId });
    database.close();
    database = undefined;

    const descriptor = JSON.parse(readFileSync(join(runtimeDir, "daemon.json"), "utf8"));
    const unauthorized = await fetch(`http://127.0.0.1:${port}/__plansplease/clean`, {
      method: "POST",
    });
    assert.equal(unauthorized.status, 401);

    const cleaned = executeInFixture("clean");
    assert.equal(cleaned.status, 0, cleaned.stderr);
    assert.equal(cleaned.stderr, "");
    assert.match(cleaned.stdout, /plansplease cleanup removed 1 expired snapshot/);
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    assert.equal(
      database.prepare("SELECT id FROM documents WHERE id = :id").get({ ":id": secondDocumentId }),
      undefined
    );
    database.close();
    database = undefined;

    const orphanId = "z".repeat(21);
    writeFileSync(join(appDataDir, "documents", `${orphanId}.html`), "orphan");
    const stale = new Date(Date.now() - 35_001);
    utimesSync(join(appDataDir, "documents", `${orphanId}.html`), stale, stale);
    const restarted = executeInFixture("restart");
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.equal(existsSync(join(appDataDir, "documents", `${orphanId}.html`)), false);
    assert.equal(descriptor.host, "127.0.0.1");
  } finally {
    database?.close();
    await cleanup();
  }
});

test("commands that need the local store fail cleanly with a reset message on schema version mismatch", async () => {
  const { runtimeRoot, appDataDir, executeInFixture, cleanup } =
    await createLocalFixture("schema-reset-cli");
  const sourcePath = join(runtimeRoot, "page.html");
  writeFileSync(sourcePath, "<h1>hello</h1>");
  const databasePath = join(appDataDir, "metadata.sqlite");

  try {
    mkdirSync(appDataDir, { recursive: true });
    // 4 upgrades in place, so cover an older reset and a newer one.
    for (const version of [3, 6]) {
      const database = new DatabaseSync(databasePath);
      try {
        database.exec(`PRAGMA user_version = ${version}`);
      } finally {
        database.close();
      }

      for (const args of [["start"], ["publish", sourcePath], ["list"]]) {
        const result = executeInFixture(...args);
        assert.equal(result.status, 1, `${args.join(" ")} (v${version}) should fail`);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, new RegExp(`found ${version}\\)`));
        assert.ok(result.stderr.includes(`Delete ${appDataDir} to reset local data.`));
        assert.doesNotMatch(result.stderr, /\n\s+at\s/);
        assert.doesNotMatch(result.stderr, /Daemon stderr:/);
      }

      const jsonResult = executeInFixture("start", "--json");
      assert.equal(jsonResult.status, 1);
      assert.equal(jsonResult.stdout, "");
      const parsed = JSON.parse(jsonResult.stderr);
      assert.equal(parsed.error.code, "DaemonCommandError");
      assert.ok(parsed.error.message.includes(`Delete ${appDataDir} to reset local data.`));
    }

    await removeFixture(appDataDir);
    const recovered = executeInFixture("start");
    assert.equal(recovered.status, 0, recovered.stderr);
  } finally {
    await cleanup();
  }
});

test("daemon reuse refuses a daemon of a different version and reuses a matching version", async () => {
  const { runtimeRoot, environment, executeInFixture, cleanup } =
    await createLocalFixture("version-reuse-cli");
  const workspaceNodeModules = resolve(packageRoot, "../../node_modules");
  const buildBundle = async (name: string, version: string) => {
    const dir = join(runtimeRoot, name);
    mkdirSync(join(dir, "dist"), { recursive: true });
    symlinkSync(workspaceNodeModules, join(dir, "node_modules"), "junction");
    const define = {
      __PLANSPLEASE_VERSION__: JSON.stringify(version),
    };
    const plugin = {
      name: "override-package-json",
      setup(pluginBuild: {
        onLoad: (
          options: { filter: RegExp },
          callback: () => { contents: string; loader: "json" }
        ) => void;
      }) {
        pluginBuild.onLoad({ filter: /apps[/\\]cli[/\\]package\.json$/ }, () => ({
          contents: JSON.stringify({ ...packageJson, version }),
          loader: "json",
        }));
      },
    };
    const entries: ReadonlyArray<readonly [string, string]> = [
      [resolve(packageRoot, "src/index.ts"), join(dir, "dist/index.js")],
      [resolve(packageRoot, "../../packages/daemon/src/entry.ts"), join(dir, "dist/daemon.js")],
    ];
    for (const [entryPoint, outfile] of entries) {
      await esbuild({
        entryPoints: [entryPoint],
        outfile,
        bundle: true,
        define,
        plugins: [plugin],
        format: "esm",
        platform: "node",
        target: "node24",
        external: ["effect"],
        sourcemap: false,
      });
    }
    return {
      version,
      cliPath: join(dir, "dist/index.js"),
      run: (...args: string[]) =>
        spawnSync(process.execPath, [join(dir, "dist/index.js"), ...args], {
          encoding: "utf8",
          env: environment,
        }),
    };
  };

  try {
    const buildA = await buildBundle("build-a", "0.1.8-dev.20261207.1");
    const buildB = await buildBundle("build-b", "0.1.8-dev.20261207.2");

    for (const args of [["build-info", "--json"], ["build-info"]]) {
      const info = buildA.run(...args);
      assert.equal(info.status, 0, info.stderr);
      assert.deepEqual(JSON.parse(info.stdout), {
        version: buildA.version,
      });
    }

    // Running daemon from the workspace CLI version must be refused by buildA without stopping it.
    const workspaceStart = executeInFixture("start", "--json");
    assert.equal(workspaceStart.status, 0, workspaceStart.stderr);
    const workspacePid = JSON.parse(workspaceStart.stdout).pid;

    const refusedWorkspace = buildA.run("start", "--json");
    assert.equal(refusedWorkspace.status, 1);
    assert.match(refusedWorkspace.stderr, /stop/i);
    assert.ok(refusedWorkspace.stderr.includes(packageJson.version));
    assert.ok(refusedWorkspace.stderr.includes(buildA.version));
    assert.equal(JSON.parse(executeInFixture("status", "--json").stdout).pid, workspacePid);

    assert.equal(executeInFixture("stop", "--json").status, 0);

    const startedA = buildA.run("start", "--json");
    assert.equal(startedA.status, 0, startedA.stderr);
    const startedAPayload = JSON.parse(startedA.stdout);
    assert.equal(startedAPayload.reused, false);
    assert.equal(startedAPayload.packageVersion, buildA.version);
    assert.equal("build" in startedAPayload, false);

    const reusedA = buildA.run("start", "--json");
    assert.equal(reusedA.status, 0, reusedA.stderr);
    const reusedAPayload = JSON.parse(reusedA.stdout);
    assert.equal(reusedAPayload.reused, true);
    assert.equal(reusedAPayload.pid, startedAPayload.pid);
    assert.equal(reusedAPayload.packageVersion, buildA.version);

    // A different version must also be refused while leaving buildA running.
    const refusedB = buildB.run("start", "--json");
    assert.equal(refusedB.status, 1);
    assert.match(refusedB.stderr, /stop/i);
    assert.ok(refusedB.stderr.includes(buildA.version));
    assert.ok(refusedB.stderr.includes(buildB.version));
    assert.equal(JSON.parse(buildA.run("status", "--json").stdout).pid, startedAPayload.pid);

    assert.equal(buildA.run("stop", "--json").status, 0);
  } finally {
    await cleanup();
  }
});
