import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DaemonPortInUseError, resolveDaemonConfigForTest } from "@plansplease/daemon";
import {
  createLocalApplication,
  LocalApplicationError,
  parseDocumentReference,
} from "../dist/index.js";
import { freePort, runEffect, withTempDirectory } from "./support/helpers.mts";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const daemonScriptPath = resolve(packageRoot, "../daemon/dist/entry.js");

test("parses ids and local URLs with an optional expected port", () => {
  const port = 49123;
  const id = "a".repeat(21);

  assert.equal(parseDocumentReference(id, port), id);
  assert.equal(parseDocumentReference(`http://localhost:${port}/${id}`, port), id);
  assert.equal(parseDocumentReference(`http://127.0.0.1:${port}/${id}`, port), id);
  assert.equal(parseDocumentReference(`http://localhost:${port + 1}/${id}`), id);
  for (const suffix of ["?download=1", "#section", "?", "#", "/"]) {
    assert.throws(
      () => parseDocumentReference(`http://localhost:${port}/${id}${suffix}`, port),
      /valid 21-character id or an exact local plansplease URL/
    );
  }
});

test("local application publishes, retrieves, cleans, restarts, and stops", () =>
  withTempDirectory("plansplease-local-api-test-", async (runtimeRoot) => {
    const appDataDir = join(runtimeRoot, "data");
    const runtimeDir = join(appDataDir, "runtime");
    const source = "<!doctype html><html><body>local api</body></html>\n";
    const sourcePath = join(runtimeRoot, "source.html");
    writeFileSync(sourcePath, source);
    const port = await freePort();
    const application = createLocalApplication({
      daemonScriptPath,
      config: resolveDaemonConfigForTest({ appDataDir, runtimeDir, port }),
    });

    try {
      const started = await runEffect(application.start());
      assert.equal(started.reused, false);
      assert.equal(started.status.state, "running");
      assert.equal(started.status.port, port);

      const reused = await runEffect(application.start());
      assert.equal(reused.reused, true);
      assert.equal(reused.status.port, port);

      const published = await runEffect(application.publish(sourcePath));
      assert.match(published.url, new RegExp(`^http://localhost:${port}/[A-Za-z0-9_-]{21}$`));
      assert.equal(readFileSync(sourcePath, "utf8"), source);

      const chunks: Buffer[] = [];
      await runEffect(
        application.get({
          reference: published.url,
          onChunk: (chunk) => {
            chunks.push(Buffer.from(chunk));
          },
        })
      );
      assert.equal(Buffer.concat(chunks).toString("utf8"), source);

      const inspected = await runEffect(application.inspect());
      assert.equal(inspected.state, "running");
      if (inspected.state === "running") {
        assert.equal(inspected.port, port);
      }

      const inventory = await runEffect(application.list({ limit: 1 }));
      assert.equal(inventory.snapshots.length, 1);
      const selected = inventory.snapshots[0]!;
      assert.equal(selected.id, published.id);
      const usage = await runEffect(application.usage());
      assert.equal(usage.documentCount, 1);
      assert.equal(usage.bytes, Buffer.byteLength(source));
      assert.deepEqual(await runEffect(application.list()), inventory);
      assert.equal((await runEffect(application.deleteSnapshot(selected.id))).status, "deleted");
      await assert.rejects(
        runEffect(application.get({ reference: published.id, onChunk: () => undefined }))
      );
      assert.equal((await runEffect(application.usage())).bytes, 0);

      const cleaned = await runEffect(application.clean());
      assert.equal(cleaned.failures.length, 0);

      const restarted = await runEffect(application.restart());
      assert.equal(restarted.state, "running");
      if (restarted.state === "running") {
        assert.equal(restarted.port, port);
      }

      await runEffect(application.stop());
      assert.deepEqual(await runEffect(application.inspect()), { state: "stopped" });
    } finally {
      await runEffect(application.stop()).catch(() => undefined);
    }
  }));

test("invalid get references fail before the local daemon starts", () =>
  withTempDirectory("plansplease-local-reference-test-", async (runtimeRoot) => {
    const appDataDir = join(runtimeRoot, "data");
    const runtimeDir = join(appDataDir, "runtime");
    const application = createLocalApplication({
      daemonScriptPath,
      config: resolveDaemonConfigForTest({
        appDataDir,
        runtimeDir,
        port: await freePort(),
      }),
    });

    await assert.rejects(
      runEffect(
        application.get({
          reference: "https://example.test/not-a-local-reference",
          onChunk: () => undefined,
        })
      ),
      (cause: unknown) => cause instanceof LocalApplicationError && cause.operation === "get"
    );
    assert.equal(existsSync(runtimeDir), false);
  }));

test("local application keeps daemon error tags available to callers", () =>
  withTempDirectory("plansplease-local-error-test-", async (runtimeRoot) => {
    const port = await freePort();
    const owner = createServer((socket) => socket.end());
    await new Promise<void>((resolvePromise, rejectPromise) => {
      owner.once("error", rejectPromise);
      owner.listen(port, "127.0.0.1", () => resolvePromise());
    });
    const application = createLocalApplication({
      daemonScriptPath,
      config: resolveDaemonConfigForTest({
        appDataDir: join(runtimeRoot, "data"),
        runtimeDir: join(runtimeRoot, "data", "runtime"),
        port,
      }),
    });

    try {
      await assert.rejects(
        runEffect(application.start()),
        (cause: unknown) => cause instanceof DaemonPortInUseError
      );
    } finally {
      await new Promise<void>((resolvePromise, rejectPromise) =>
        owner.close((cause) => (cause === undefined ? resolvePromise() : rejectPromise(cause)))
      );
    }
  }));
