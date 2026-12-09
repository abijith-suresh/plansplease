import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { type Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { validateDocumentId } from "@plansplease/core";
import {
  createDocumentPublicationCoordinator,
  openDocumentFileStore,
  openStorage,
} from "@plansplease/storage";
import { Effect } from "effect";
import * as daemon from "../dist/index.js";
import {
  descriptorAt,
  freePort,
  openStalledDocument,
  runEffect,
  seedPublishedBundle,
  seedPublishedDocument,
  startChild,
  stopChild,
  waitFor,
  waitForExit,
  waitForReady,
  withTempDirectory,
  within,
} from "./support/helpers.mts";

test("exact management paths do not shadow a published id beginning with __plansplease", () =>
  withTempDirectory("plansplease-daemon-document-route-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const documentsDir = join(appDataDir, "documents");
    const stagingDir = join(appDataDir, "staging");
    const port = await freePort();
    const sourcePath = join(fixture, "source.html");
    const documentId = validateDocumentId("__planspleaseabcdefgh");
    writeFileSync(sourcePath, "<!doctype html><p>private-looking id</p>");
    mkdirSync(appDataDir, { recursive: true, mode: 0o700 });

    const metadataStore = Effect.runSync(openStorage(join(appDataDir, "metadata.sqlite")));
    const documentFileStore = Effect.runSync(openDocumentFileStore({ documentsDir, stagingDir }));
    const publication = createDocumentPublicationCoordinator({
      documentFileStore,
      metadataStore,
      generateId: () => documentId,
    });
    await runEffect(publication.publish(sourcePath));
    await documentFileStore.close();
    metadataStore.close();

    const child = startChild(appDataDir, runtimeDir, port);
    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      const document = await fetch(`http://127.0.0.1:${port}/${documentId}`);
      assert.equal(document.status, 200);
      assert.equal(await document.text(), "<!doctype html><p>private-looking id</p>");

      const management = await fetch(`http://127.0.0.1:${port}/__plansplease/status`);
      assert.equal(management.status, 401);
      const authorized = await fetch(`http://127.0.0.1:${port}/__plansplease/status`, {
        headers: { "x-plansplease-secret": descriptor.secret },
      });
      assert.equal(authorized.status, 200);
    } finally {
      await stopChild(child);
    }
  }));

test("serves a page bundle root and its asset entries", () =>
  withTempDirectory("plansplease-daemon-page-bundle-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const documentId = validateDocumentId("e".repeat(21));
    let child: ChildProcess | undefined;
    try {
      await seedPublishedBundle(appDataDir, fixture, documentId, [
        { path: "index.html", contents: Buffer.from("<h1>bundle home</h1>") },
        { path: "assets/app.css", contents: Buffer.from("body { color: red; }") },
      ]);
      child = startChild(appDataDir, runtimeDir, port);
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);

      const redirect = await fetch(`http://127.0.0.1:${port}/${documentId}`, {
        redirect: "manual",
      });
      assert.equal(redirect.status, 308);
      assert.equal(redirect.headers.get("location"), `/${documentId}/`);

      const page = await fetch(`http://127.0.0.1:${port}/${documentId}/`);
      assert.equal(page.status, 200);
      assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(await page.text(), "<h1>bundle home</h1>");

      const stylesheet = await fetch(`http://127.0.0.1:${port}/${documentId}/assets/app.css`);
      assert.equal(stylesheet.status, 200);
      assert.equal(stylesheet.headers.get("content-type"), "text/css; charset=utf-8");
      assert.equal(await stylesheet.text(), "body { color: red; }");

      const encodedSlash = await fetch(`http://127.0.0.1:${port}/${documentId}/assets%2Fapp.css`);
      assert.equal(encodedSlash.status, 404);
    } finally {
      await stopChild(child);
    }
  }));

test("a stalled raw-socket read does not block publish or clean", () =>
  withTempDirectory("plansplease-daemon-read-concurrency-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const documentId = validateDocumentId("c".repeat(21));
    let socket: Socket | undefined;
    let child: ChildProcess | undefined;
    try {
      await seedPublishedDocument(
        appDataDir,
        fixture,
        documentId,
        Buffer.alloc(10 * 1024 * 1024, "x")
      );
      child = startChild(appDataDir, runtimeDir, port);
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      socket = await openStalledDocument(port, documentId);
      const inventoryResponse = await within(
        fetch(`http://127.0.0.1:${port}/__plansplease/snapshots?limit=1`, {
          headers: { "x-plansplease-secret": descriptor.secret },
        }),
        2_000
      );
      assert.equal(inventoryResponse.status, 200);
      const inventory = (await inventoryResponse.json()) as {
        snapshots: { id: string }[];
      };
      const selection = inventory.snapshots.find((row) => row.id === documentId);
      assert.ok(selection);
      const selectedDelete = await within(
        fetch(`http://127.0.0.1:${port}/__plansplease/delete`, {
          method: "POST",
          headers: {
            "x-plansplease-secret": descriptor.secret,
            "content-type": "application/json",
          },
          body: JSON.stringify({ id: selection.id }),
        }),
        2_000
      );
      assert.equal(selectedDelete.status, 200);
      const retained = (await selectedDelete.json()) as {
        status: string;
        removedMetadata: boolean;
        message: string;
      };
      assert.equal(retained.status, "retained");
      assert.equal(retained.removedMetadata, false);
      assert.match(retained.message, /being read and cannot be deleted yet/);

      const publishSource = join(fixture, "unrelated.html");
      writeFileSync(publishSource, "unrelated publish");
      const publishResponse = await within(
        fetch(`http://127.0.0.1:${port}/__plansplease/publish`, {
          method: "POST",
          headers: {
            "x-plansplease-secret": descriptor.secret,
            "content-type": "application/json",
          },
          body: JSON.stringify({ sourcePath: publishSource }),
        }),
        2_000
      );
      assert.equal(publishResponse.status, 201);
      const cleanResponse = await within(
        fetch(`http://127.0.0.1:${port}/__plansplease/clean`, {
          method: "POST",
          headers: { "x-plansplease-secret": descriptor.secret },
        }),
        2_000
      );
      assert.equal(cleanResponse.status, 200);
      await stopChild(child);
      child = undefined;
    } finally {
      socket?.destroy();
      await stopChild(child);
    }
  }));

test("shutdown aborts a stalled document read before closing storage", () =>
  withTempDirectory("plansplease-daemon-read-shutdown-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const documentId = validateDocumentId("d".repeat(21));
    let socket: Socket | undefined;
    let child: ChildProcess | undefined;
    try {
      await seedPublishedDocument(appDataDir, fixture, documentId, "shutdown read");
      child = startChild(appDataDir, runtimeDir, port);
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      socket = await openStalledDocument(port, documentId);
      const startedAt = Date.now();
      const result = await runEffect(
        daemon.stopDaemon(daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port }))
      );
      assert.equal(result.state, "stopped");
      assert.ok(Date.now() - startedAt < daemon.DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000);
      await waitForExit(child);
      child = undefined;
    } finally {
      socket?.destroy();
      await stopChild(child);
    }
  }));
