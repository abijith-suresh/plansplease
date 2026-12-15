import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import type { MetadataStore } from "@plansplease/storage";
import { openStorage } from "@plansplease/storage";
import { Effect } from "effect";
import * as daemon from "../dist/index.js";
import {
  descriptorAt,
  freePort,
  runEffect,
  startChild,
  stopChild,
  waitFor,
  waitForExit,
  waitForReady,
  withTempDirectory,
  within,
} from "./support/helpers.mts";

test("shutdown cancels a slow request-originated publication before staging", () =>
  withTempDirectory("plansplease-daemon-publish-shutdown-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const sourcePath = join(fixture, "slow.html");
    writeFileSync(sourcePath, "slow publication");
    const child = startChild(appDataDir, runtimeDir, port, {
      PLANSPLEASE_TEST_DAEMON_PUBLISH_PAUSE_MS: "10000",
    });
    let metadataStore: MetadataStore | undefined;
    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      const publishPromise = fetch(`http://127.0.0.1:${port}/__plansplease/publish`, {
        method: "POST",
        headers: {
          "x-plansplease-secret": descriptor.secret,
          "content-type": "application/json",
        },
        body: JSON.stringify({ sourcePath }),
      });
      publishPromise.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const startedAt = performance.now();
      const result = await runEffect(
        daemon.stopDaemon(daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port }))
      );
      assert.equal(result.state, "stopped");
      assert.ok(performance.now() - startedAt < daemon.DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000);
      await publishPromise.catch(() => undefined);
      await waitForExit(child);
      metadataStore = Effect.runSync(openStorage(join(appDataDir, "metadata.sqlite")));
      assert.equal(metadataStore.getDocumentAggregate().count, 0);
    } finally {
      metadataStore?.close();
      await stopChild(child);
    }
  }));

test("closing a publish response cancels the request before it reaches the gate", () =>
  withTempDirectory("plansplease-daemon-publish-response-close-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const sourcePath = join(fixture, "response-close.html");
    writeFileSync(sourcePath, "response closed publication");
    const child = startChild(appDataDir, runtimeDir, port, {
      PLANSPLEASE_TEST_DAEMON_PUBLISH_PAUSE_MS: "10000",
      PLANSPLEASE_TEST_DAEMON_PUBLISH_PAUSE_ONCE: "1",
    });
    let metadataStore: MetadataStore | undefined;
    let socket: Socket | undefined;
    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      const body = JSON.stringify({ sourcePath });
      const connection = createConnection({ host: "127.0.0.1", port });
      socket = connection;
      connection.on("error", () => undefined);
      await new Promise<void>((resolve, reject) => {
        connection.once("connect", () => resolve());
        connection.once("error", reject);
      });
      await new Promise<void>((resolve, reject) => {
        connection.write(
          `POST /__plansplease/publish HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
            `x-plansplease-secret: ${descriptor.secret}\r\ncontent-type: application/json\r\n` +
            `content-length: ${Buffer.byteLength(body)}\r\nConnection: keep-alive\r\n\r\n${body}`,
          (error?: Error | null) => (error ? reject(error) : resolve())
        );
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      connection.destroy();

      const sourceForSecondPublish = join(fixture, "second.html");
      writeFileSync(sourceForSecondPublish, "second publication");
      const second = await within(
        fetch(`http://127.0.0.1:${port}/__plansplease/publish`, {
          method: "POST",
          headers: {
            "x-plansplease-secret": descriptor.secret,
            "content-type": "application/json",
          },
          body: JSON.stringify({ sourcePath: sourceForSecondPublish }),
        }),
        3_000
      );
      assert.equal(second.status, 201);
      metadataStore = Effect.runSync(openStorage(join(appDataDir, "metadata.sqlite")));
      const currentMetadataStore = metadataStore;
      assert.ok(currentMetadataStore);
      assert.equal(metadataStore.getDocumentAggregate().count, 1);
    } finally {
      socket?.destroy();
      metadataStore?.close();
      await stopChild(child);
    }
  }));

test("an uncooperative operation is terminated before descriptor recovery", () =>
  withTempDirectory("plansplease-daemon-uncooperative-shutdown-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const sourcePath = join(fixture, "uncooperative.html");
    writeFileSync(sourcePath, "uncooperative publication");
    const child = startChild(appDataDir, runtimeDir, port, {
      PLANSPLEASE_TEST_DAEMON_PUBLISH_PAUSE_MS: "10000",
      PLANSPLEASE_TEST_DAEMON_UNCOOPERATIVE_PUBLISH: "1",
    });
    let metadataStore: MetadataStore | undefined;
    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      const publishPromise = fetch(`http://127.0.0.1:${port}/__plansplease/publish`, {
        method: "POST",
        headers: {
          "x-plansplease-secret": descriptor.secret,
          "content-type": "application/json",
        },
        body: JSON.stringify({ sourcePath }),
      });
      publishPromise.catch(() => undefined);
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      const startedAt = performance.now();
      const result = await runEffect(
        daemon.stopDaemon(daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port }))
      );
      assert.equal(result.state, "stopped");
      assert.ok(performance.now() - startedAt < daemon.DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000);
      await publishPromise.catch(() => undefined);
      const exit = await waitForExit(child);
      assert.ok(exit.signal === "SIGKILL" || exit.code !== 0);
      metadataStore = Effect.runSync(openStorage(join(appDataDir, "metadata.sqlite")));
      assert.equal(metadataStore.getDocumentAggregate().count, 0);
    } finally {
      metadataStore?.close();
      await stopChild(child);
    }
  }));

test("shutdown force-closes an idle connection by its deadline", () =>
  withTempDirectory("plansplease-daemon-shutdown-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const child = startChild(appDataDir, runtimeDir, port);
    let socket: Socket | undefined;

    try {
      await waitFor(() => descriptorAt(runtimeDir));
      const connection = createConnection({ host: "127.0.0.1", port });
      socket = connection;
      await new Promise<void>((resolve, reject) => {
        connection.once("error", reject);
        connection.once("connect", () => resolve());
      });
      const startedAt = performance.now();
      const result = await runEffect(
        daemon.stopDaemon(daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port }))
      );
      assert.equal(result.state, "stopped");
      const exit = await waitForExit(child, daemon.DAEMON_SHUTDOWN_TIMEOUT_MS + 5_000);
      assert.equal(exit.code, 0);
      assert.ok(performance.now() - startedAt <= daemon.DAEMON_SHUTDOWN_TIMEOUT_MS + 3_000);
    } finally {
      socket?.destroy();
      await stopChild(child);
    }
  }));

test("status settles on stopped while shutdown is in flight", () =>
  withTempDirectory("plansplease-daemon-status-shutdown-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const child = startChild(appDataDir, runtimeDir, port);
    const config = daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port });

    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      const stopping = runEffect(daemon.stopDaemon(config));
      // The daemon closes its listener before removing its descriptor, so polling
      // status through shutdown used to fail with "endpoint unavailable" from the
      // still-live PID. It must settle on stopped instead.
      let state = await runEffect(daemon.inspectDaemon(config));
      const deadline = performance.now() + daemon.DAEMON_SHUTDOWN_TIMEOUT_MS + 10_000;
      while (state.state !== "stopped") {
        assert.ok(performance.now() < deadline, "status did not settle on stopped");
        await new Promise((resolve) => setTimeout(resolve, 5));
        state = await runEffect(daemon.inspectDaemon(config));
      }
      assert.equal((await stopping).state, "stopped");
      const exit = await waitForExit(child, daemon.DAEMON_SHUTDOWN_TIMEOUT_MS + 5_000);
      assert.equal(exit.code, 0);
    } finally {
      await stopChild(child);
    }
  }));
