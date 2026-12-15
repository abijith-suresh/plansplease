import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Effect } from "effect";
import { npmPackFilename } from "./npm-pack-result.mjs";

/** Fixture ownership is closed before the installed daemon starts. No runtime DB inspection. */
export async function testInstalledRetention({ root, installed, workspace }) {
  const { openStorage, openDocumentFileStore, createDocumentPublicationCoordinator } = await import(
    pathToFileURL(join(root, "packages/storage/dist/index.js")).href
  );
  const { preparePublishSource } = await import(
    pathToFileURL(join(root, "packages/local/dist/publish-source.js")).href
  );
  const data = join(workspace, "offline-retention é");
  await mkdir(data, { recursive: true, mode: 0o700 });
  const port = await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolvePort(address.port));
    });
  });
  const environment = {
    ...process.env,
    NODE_ENV: "test",
    PLANSPLEASE_TEST_DAEMON_PORT: String(port),
    PLANSPLEASE_APP_DATA_DIR: data,
    PLANSPLEASE_RUNTIME_DIR: join(data, "runtime"),
  };
  const args = (...values) => [installed, ...values, "--json"];
  const command = (...values) => {
    const result = spawnSync(process.execPath, args(...values), {
      cwd: workspace,
      env: environment,
      encoding: "utf8",
    });
    assert.equal(result.error, undefined);
    return result;
  };
  const execute = (...values) => {
    const result = command(...values);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const concurrent = (...values) =>
    new Promise((resolveResult, reject) => {
      const child = spawn(process.execPath, args(...values), {
        cwd: workspace,
        env: environment,
        windowsHide: true,
      });
      let output = "",
        errors = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr.on("data", (chunk) => {
        errors += chunk;
      });
      child.once("error", reject);
      child.once("exit", (code) => {
        try {
          resolveResult({ code, value: JSON.parse(output), errors });
        } catch (error) {
          reject(error);
        }
      });
    });
  const source = join(workspace, "offline.html");
  const folder = join(workspace, "offline-folder");
  await mkdir(join(folder, "assets"), { recursive: true });
  await writeFile(join(folder, "index.html"), "<h1>offline é</h1>\r\n");
  await writeFile(join(folder, "assets", "note.txt"), "immutable\r\n");
  const prepared = await preparePublishSource(folder);
  const folderBytes = await readFile(prepared.sourcePath);
  await prepared.cleanup();
  // Seed an old snapshot. Nothing expires by default; once expiry is on,
  // startup cleanup removes it.
  {
    const metadata = Effect.runSync(openStorage(join(data, "metadata.sqlite")));
    const files = Effect.runSync(
      openDocumentFileStore({
        documentsDir: join(data, "documents"),
        stagingDir: join(data, "staging"),
      })
    );
    try {
      await writeFile(source, "<h1>expired</h1>");
      await Effect.runPromise(
        createDocumentPublicationCoordinator({
          metadataStore: metadata,
          documentFileStore: files,
          now: () => 1,
          generateId: () => "expired" + "0".repeat(14),
        }).publish(source)
      );
    } finally {
      await files.close();
      metadata.close();
    }
    execute("start");
    assert.equal(execute("usage").documentCount, 1, "nothing expires by default");
    execute("stop");
    assert.equal(execute("config", "set", "expiry-days", "30").expiryDays, 30);
    execute("start");
    assert.equal(execute("usage").documentCount, 0, "expired snapshot cleaned on startup");
    execute("stop");
  }
  // Seed an unexpired folder and enough matching sparse files to fill a
  // 1 GiB cap, without changing runtime clocks.
  assert.equal(execute("config", "set", "storage-cap", "1GiB").capBytes, 1024 ** 3);
  const metadata = Effect.runSync(openStorage(join(data, "metadata.sqlite")));
  const files = Effect.runSync(
    openDocumentFileStore({
      documentsDir: join(data, "documents"),
      stagingDir: join(data, "staging"),
    })
  );
  const seededAt = Date.now();
  const selected = [];
  try {
    let remaining = 1024 ** 3;
    for (let index = 0; remaining > 0; index++) {
      const size = index === 0 ? folderBytes.length : Math.min(10 * 1024 ** 2, remaining);
      assert.ok(size >= 0);
      if (index === 0) await writeFile(source, folderBytes);
      else {
        const file = await open(source, "w");
        try {
          await file.truncate(size);
        } finally {
          await file.close();
        }
      }
      const id = `doc${String(index).padStart(18, "0")}`;
      await Effect.runPromise(
        createDocumentPublicationCoordinator({
          metadataStore: metadata,
          documentFileStore: files,
          now: () => seededAt,
          generateId: () => id,
        }).publish(source)
      );
      selected.push(id);
      remaining -= size;
    }
    assert.equal(metadata.getDocumentStorageUsage().bytes, 1024 ** 3);
  } finally {
    await files.close();
    metadata.close();
  }
  try {
    const start = execute("start");
    const pid = start.pid;
    const manager = execute("ui");
    assert.equal(execute("status").pid, pid);
    const usage = execute("usage");
    assert.equal(usage.bytes, 1024 ** 3);
    assert.equal(usage.documentCount, selected.length);
    const sessionResponse = await fetch(`${manager.origin}/api/session`, {
      method: "POST",
      headers: { Origin: manager.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ code: new URL(manager.url).hash.slice(1) }),
    });
    const session = await sessionResponse.json();
    const managerUsage = await fetch(`${manager.origin}/api/usage`, {
      method: "POST",
      headers: {
        Origin: manager.origin,
        Authorization: `Bearer ${session.token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(managerUsage.status, 200);
    assert.equal((await managerUsage.json()).bytes, 1024 ** 3);
    const page = execute("list", "--limit", "100");
    const folder = page.snapshots.find((row) => row.id === selected[0]);
    assert.equal(folder.expiresAt, seededAt + 30 * 86400000);
    assert.equal(folder.lastAccessedAt, seededAt);
    assert.equal(folder.size, folderBytes.length);
    execute("clean");
    assert.equal(execute("usage").documentCount, selected.length);
    assert.deepEqual(await readFile(join(data, "documents", `${folder.id}.html`)), folderBytes);
    await writeFile(source, "new");
    const refused = command("publish", source);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /1 GiB of 1 GiB is used/);
    assert.match(refused.stderr, /plansplease delete <id>/);
    assert.equal(execute("usage").bytes, 1024 ** 3);
    // Without the cap, the same publication goes past 1 GiB.
    execute("config", "unset", "storage-cap");
    const uncapped = execute("publish", source);
    assert.equal(execute("usage").bytes, 1024 ** 3 + 3);
    assert.equal(execute("delete", uncapped.id).status, "deleted");
    execute("config", "set", "storage-cap", "1GiB");
    execute("stop");
    await assert.rejects(fetch(manager.origin, { signal: AbortSignal.timeout(1000) }));
    execute("start");
    assert.equal(
      execute("usage").documentCount,
      selected.length,
      "unexpired snapshots survive restart and startup cleanup"
    );
    const removed = execute("delete", selected[1]);
    assert.equal(removed.status, "deleted", "manual delete by id removes a snapshot");
    const fresh = execute("publish", source);
    let freshRow;
    let after;
    do {
      const page = execute("list", "--limit", "100", ...(after ? ["--after", after] : []));
      freshRow = page.snapshots.find((row) => row.id === fresh.id);
      after = page.nextAfter;
    } while (!freshRow && after);
    assert.ok(freshRow);
    const mutations = await Promise.all([
      concurrent("list", "--limit", "10"),
      concurrent("delete", fresh.id),
    ]);
    assert.equal(mutations[1].value.status, "deleted");
    assert.ok(Array.isArray(mutations[0].value.snapshots), mutations[0].errors);
    let foundAfterDelete = false;
    after = undefined;
    do {
      const page = execute("list", "--limit", "100", ...(after ? ["--after", after] : []));
      foundAfterDelete ||= page.snapshots.some((row) => row.id === fresh.id);
      after = page.nextAfter;
    } while (after);
    assert.equal(foundAfterDelete, false, "concurrent mutation cannot resurrect");
    const preview = await fetch(`http://127.0.0.1:${port}/${folder.id}/index.html`);
    assert.equal(await preview.text(), "<h1>offline é</h1>\r\n");
    assert.deepEqual(await readFile(join(data, "documents", `${folder.id}.html`)), folderBytes);
    process.stdout.write(
      JSON.stringify({
        platform: process.platform,
        quotaBytes: 1024 ** 3,
        seededCount: selected.length,
        exactFolderBytes: folderBytes.length,
        sameDaemonForManager: true,
        restartSurvived: true,
        quotaRefusedPublish: true,
        uncappedPublishBeyondQuota: true,
        expiredCleanedOnStartup: true,
        concurrentDeleteDidNotResurrect: true,
      }) + "\n"
    );
  } finally {
    command("stop");
  }
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const workspace = await mkdtemp(join(tmpdir(), "installed-retention-"));
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const npmCli =
    process.platform === "win32"
      ? join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")
      : join(dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
  const run = (values) => {
    const viaScript = existsSync(npmCli);
    const result = spawnSync(
      viaScript ? process.execPath : npm,
      viaScript ? [npmCli, ...values] : values,
      {
        cwd: root,
        encoding: "utf8",
        shell: false,
      }
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  try {
    const tarball =
      process.env.TARBALL ??
      join(
        workspace,
        npmPackFilename(
          JSON.parse(
            run([
              "pack",
              "--workspace",
              "@abijith-suresh/plansplease",
              "--ignore-scripts",
              "--pack-destination",
              workspace,
              "--json",
            ])
          )
        )
      );
    const prefix = join(workspace, "installed é");
    run(["install", "--global", "--prefix", prefix, "--ignore-scripts", tarball]);
    const installed = join(
      prefix,
      process.platform === "win32" ? "node_modules" : "lib/node_modules",
      "@abijith-suresh/plansplease/dist/index.js"
    );
    await testInstalledRetention({ root, installed, workspace });
    process.stdout.write(`Installed offline retention passed on ${process.platform}.\n`);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}
