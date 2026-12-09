import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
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
} from "./support/helpers.mts";

test("shutdown waits for a manual cleanup before closing storage", () =>
  withTempDirectory("plansplease-daemon-clean-shutdown-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const documentsDir = join(appDataDir, "documents");
    const port = await freePort();
    const child = startChild(appDataDir, runtimeDir, port, {
      PLANSPLEASE_TEST_DAEMON_CLEANUP_PAUSE_MS: "750",
    });
    let metadataStore: MetadataStore | undefined;
    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      // Expiry is off by default; turning it on applies to the running daemon.
      writeFileSync(join(appDataDir, "settings.json"), '{"expiryDays": 30}');
      metadataStore = Effect.runSync(openStorage(join(appDataDir, "metadata.sqlite")));
      const currentMetadataStore = metadataStore;
      assert.ok(currentMetadataStore);
      const documents = 2;
      for (let index = 0; index < documents; index += 1) {
        const documentId = `a${index.toString(36).padStart(20, "0")}`;
        writeFileSync(join(documentsDir, `${documentId}.html`), "x");
        metadataStore.insertDocumentMetadata({
          id: documentId,
          createdAt: 1,
          lastAccessedAt: 1,
          size: 1,
        });
      }
      const cleanResponsePromise = fetch(`http://127.0.0.1:${port}/__plansplease/clean`, {
        method: "POST",
        headers: { "x-plansplease-secret": descriptor.secret },
      });
      await waitFor(() => {
        const remaining = currentMetadataStore.getDocumentAggregate().count;
        return remaining > 0 && remaining < documents ? remaining : undefined;
      });
      const result = await runEffect(
        daemon.stopDaemon(daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port }))
      );
      const cleanResponse = await cleanResponsePromise;
      assert.equal(cleanResponse.status, 200);
      const cleanupResult = (await cleanResponse.json()) as Readonly<{
        readonly removedDocuments: number;
      }>;
      assert.equal(cleanupResult.removedDocuments, documents);
      assert.equal(currentMetadataStore.getDocumentAggregate().count, 0);
      assert.equal(result.state, "stopped");
      const exit = await waitForExit(child);
      assert.equal(exit.code, 0);
    } finally {
      metadataStore?.close();
      await stopChild(child);
    }
  }));

test("shutdown cancels a slow cleanup at a deterministic fault seam", () =>
  withTempDirectory("plansplease-daemon-clean-cancel-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const documentsDir = join(appDataDir, "documents");
    const port = await freePort();
    const documents = 1;
    const child = startChild(appDataDir, runtimeDir, port, {
      PLANSPLEASE_TEST_DAEMON_CLEANUP_PAUSE_MS: "10000",
    });
    let metadataStore: MetadataStore | undefined;
    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      metadataStore = Effect.runSync(openStorage(join(appDataDir, "metadata.sqlite")));
      for (let index = 0; index < documents; index += 1) {
        const documentId = `b${index.toString(36).padStart(20, "0")}`;
        writeFileSync(join(documentsDir, `${documentId}.html`), "x");
        metadataStore.insertDocumentMetadata({
          id: documentId,
          createdAt: 1,
          lastAccessedAt: 1,
          size: 1,
        });
      }
      const cleanPromise = fetch(`http://127.0.0.1:${port}/__plansplease/clean`, {
        method: "POST",
        headers: { "x-plansplease-secret": descriptor.secret },
      });
      cleanPromise.catch(() => undefined);
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      const startedAt = Date.now();
      const result = await runEffect(
        daemon.stopDaemon(daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port }))
      );
      assert.equal(result.state, "stopped");
      assert.ok(Date.now() - startedAt < daemon.DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000);
      await cleanPromise.catch(() => undefined);
      await waitForExit(child);
      assert.equal(metadataStore.getDocumentAggregate().count, documents);
    } finally {
      metadataStore?.close();
      await stopChild(child);
    }
  }));

test("one manual cleanup removes every expired snapshot before it responds", () =>
  withTempDirectory("plansplease-daemon-clean-drain-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const documentsDir = join(appDataDir, "documents");
    const port = await freePort();
    const child = startChild(appDataDir, runtimeDir, port);
    let metadataStore: MetadataStore | undefined;
    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      metadataStore = Effect.runSync(openStorage(join(appDataDir, "metadata.sqlite")));
      const currentMetadataStore = metadataStore;
      assert.ok(currentMetadataStore);
      const documents = 700;
      for (let index = 0; index < documents; index += 1) {
        const documentId = `a${index.toString(36).padStart(20, "0")}`;
        writeFileSync(join(documentsDir, `${documentId}.html`), "x");
        metadataStore.insertDocumentMetadata({
          id: documentId,
          createdAt: 1,
          lastAccessedAt: 1,
          size: 1,
        });
      }
      const clean = async () => {
        const cleanResponse = await fetch(`http://127.0.0.1:${port}/__plansplease/clean`, {
          method: "POST",
          headers: { "x-plansplease-secret": descriptor.secret },
        });
        assert.equal(cleanResponse.status, 200);
        return (await cleanResponse.json()) as {
          readonly removedDocuments: number;
          readonly cutoff: number | null;
        };
      };
      // Nothing expires by default, however old.
      const kept = await clean();
      assert.equal(kept.removedDocuments, 0);
      assert.equal(kept.cutoff, null);
      assert.equal(currentMetadataStore.getDocumentAggregate().count, documents);
      // Turning expiry on takes effect without restarting the daemon.
      writeFileSync(join(appDataDir, "settings.json"), '{"expiryDays": 30}');
      const result = await clean();
      assert.equal(result.removedDocuments, documents);
      assert.equal(currentMetadataStore.getDocumentAggregate().count, 0);
      await runEffect(
        daemon.stopDaemon(daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port }))
      );
      await waitForExit(child);
    } finally {
      metadataStore?.close();
      await stopChild(child);
    }
  }));
