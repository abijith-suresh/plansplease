import assert from "node:assert/strict";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DocumentId } from "@plansplease/core";
import { Effect } from "effect";
import {
  createDocumentCleanupCoordinator,
  createDocumentPublicationCoordinator,
  createMetadataGatedDocumentReader,
  openDocumentFileStore,
  V1_ORPHAN_RECONCILIATION_GRACE_MILLISECONDS,
} from "../dist/index.js";
import {
  type StorageTestEnvironment,
  type StorageTestStoreOptions,
  withStorageTestEnvironment,
} from "./support/storage-environment.mts";

const DAY = 24 * 60 * 60 * 1000;
const id = (character: string): DocumentId => character.repeat(21) as DocumentId;
const runEffect = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

const withEnvironment = <T,>(
  callback: (environment: StorageTestEnvironment) => T | PromiseLike<T>,
  options: StorageTestStoreOptions = {}
): Promise<T> => withStorageTestEnvironment("plansplease-cleanup-", callback, options);

const publishPhysical = async (
  environment: Pick<StorageTestEnvironment, "directory" | "documentFileStore" | "metadataStore">,
  documentId: string,
  contents: string
): Promise<void> => {
  const source = join(environment.directory, `${documentId}.source.html`);
  await writeFile(source, contents);
  const handle = await environment.documentFileStore.stageSourceFile(source);
  await environment.documentFileStore.finalizeStagedFile(handle, documentId);
  environment.metadataStore.insertDocumentMetadata({
    id: documentId,
    createdAt: 1,
    lastAccessedAt: 1,
    size: Buffer.byteLength(contents),
  });
};

test("retains the exact 30-day boundary and deletes only older lastAccessed rows", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    await publishPhysical({ documentFileStore, metadataStore, directory }, id("a"), "old");
    await publishPhysical({ documentFileStore, metadataStore, directory }, id("b"), "boundary");
    metadataStore.recordDocumentAccess(id("b"), DAY + 1);
    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => DAY * 31 + 1,
    });

    const result = await runEffect(cleanup.clean());
    assert.equal(result.removedDocuments, 1);
    assert.equal(metadataStore.getDocumentMetadata(id("a")), undefined);
    assert.notEqual(metadataStore.getDocumentMetadata(id("b")), undefined);
  }));

test("keeps every snapshot when expiry is off, and a pass can choose its own expiry", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    await publishPhysical({ documentFileStore, metadataStore, directory }, id("a"), "old");
    const cleanup = createDocumentCleanupCoordinator({
      documentFileStore,
      metadataStore,
      now: () => DAY * 3650,
    });

    const kept = await runEffect(cleanup.clean());
    assert.equal(kept.cutoff, null);
    assert.equal(kept.removedDocuments, 0);
    assert.notEqual(metadataStore.getDocumentMetadata(id("a")), undefined);

    const expired = await runEffect(cleanup.clean(undefined, { retentionDays: 7 }));
    assert.equal(expired.cutoff, DAY * 3643);
    assert.equal(expired.removedDocuments, 1);
    assert.equal(metadataStore.getDocumentMetadata(id("a")), undefined);
  }));

test("keeps an expiry candidate whose access is refreshed during cleanup", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    const documentId = id("v");
    const now = DAY * 31 + 1;
    await publishPhysical({ documentFileStore, metadataStore, directory }, documentId, "refreshed");
    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => now,
      beforeDocumentCleanup: async (candidate) => {
        assert.equal(metadataStore.recordDocumentAccess(candidate, now), true);
      },
    });

    const result = await runEffect(cleanup.clean());
    assert.equal(result.removedDocuments, 0);
    assert.equal(metadataStore.getDocumentMetadata(documentId)?.lastAccessedAt, now);
    assert.ok(await documentFileStore.getDocumentFileObservation(documentId));
  }));

test("does not remove an active read and removes it after the stream closes", async () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    const documentId = id("c");
    await publishPhysical({ documentFileStore, metadataStore, directory }, documentId, "active");
    const reader = createMetadataGatedDocumentReader({ documentFileStore, metadataStore });
    const stream = await runEffect(reader.readPublishedDocument(documentId));
    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => DAY * 31 + 1,
    });

    const retained = await runEffect(cleanup.clean());
    assert.equal(retained.removedDocuments, 0);
    assert.notEqual(metadataStore.getDocumentMetadata(documentId), undefined);
    stream.destroy();
    await new Promise<void>((resolve) => stream.once("close", resolve));

    const removed = await runEffect(cleanup.clean());
    assert.equal(removed.removedDocuments, 1);
    assert.equal(metadataStore.getDocumentMetadata(documentId), undefined);
  }));

test("a read lease remains active after full transfer until its post-transfer work releases it", async () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    const documentId = id("l");
    await publishPhysical({ documentFileStore, metadataStore, directory }, documentId, "leased");
    const lease = await documentFileStore.readDocumentLease(documentId);
    assert.equal((await lease.stream.toArray()).toString(), "leased");

    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => DAY * 31 + 1,
    });
    const retained = await runEffect(cleanup.clean());
    assert.equal(retained.removedDocuments, 0);
    assert.notEqual(metadataStore.getDocumentMetadata(documentId), undefined);

    lease.release();
    const removed = await runEffect(cleanup.clean());
    assert.equal(removed.removedDocuments, 1);
  }));

test("cross-store active reads remain protected by a filesystem reference", async () =>
  withEnvironment(
    async ({ documentFileStore, metadataStore, directory, documentsDir, stagingDir }) => {
      const documentId = id("i");
      await publishPhysical(
        { documentFileStore, metadataStore, directory },
        documentId,
        "cross-store"
      );
      const secondStore = Effect.runSync(openDocumentFileStore({ documentsDir, stagingDir }));
      try {
        const reader = createMetadataGatedDocumentReader({
          documentFileStore,
          metadataStore,
        });
        const stream = await runEffect(reader.readPublishedDocument(documentId));
        const cleanup = createDocumentCleanupCoordinator({
          retentionDays: 30,
          documentFileStore: secondStore,
          metadataStore,
          now: () => DAY * 31 + 1,
        });
        const retained = await runEffect(cleanup.clean());
        assert.equal(retained.removedDocuments, 0);
        assert.equal(retained.failures.length, 1);
        stream.resume();
        await new Promise<void>((resolve) => stream.once("close", resolve));
        assert.equal((await runEffect(cleanup.clean())).removedDocuments, 1);
      } finally {
        await secondStore.close();
      }
    }
  ));

test("cleanup reports physical bytes rather than trusting metadata sizes", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, documentsDir }) => {
    const documents = 3;
    await Promise.all(
      Array.from({ length: documents }, async (_, index) => {
        const documentId = `a${index.toString(36).padStart(20, "0")}`;
        await writeFile(join(documentsDir, `${documentId}.html`), "x");
        metadataStore.insertDocumentMetadata({
          id: documentId,
          createdAt: 1,
          lastAccessedAt: 1,
          size: 999,
        });
      })
    );
    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => DAY * 31 + 1,
    });
    const result = await runEffect(cleanup.clean());
    assert.equal(result.removedDocuments, documents);
    assert.equal(result.removedDocumentFiles, documents);
    assert.equal(result.removedMetadataRows, documents);
    assert.equal(result.reclaimedBytes, documents);
  }));

test("startup reconciliation removes orphan files, missing rows, mismatches, and staged snapshots", () =>
  withEnvironment(
    async ({ documentFileStore, metadataStore, documentsDir, directory, stagingDir }) => {
      const orphanId = id("d");
      const missingId = id("e");
      const mismatchId = id("f");
      await publishPhysical({ documentFileStore, metadataStore, directory }, mismatchId, "bytes");
      metadataStore.deleteDocument(mismatchId);
      await writeFile(join(documentsDir, `${orphanId}.html`), "orphan");
      const stale = new Date(DAY - V1_ORPHAN_RECONCILIATION_GRACE_MILLISECONDS - 1);
      await utimes(join(documentsDir, `${orphanId}.html`), stale, stale);
      metadataStore.insertDocumentMetadata({
        id: missingId,
        createdAt: 1,
        lastAccessedAt: DAY * 2,
        size: 99,
      });
      metadataStore.insertDocumentMetadata({
        id: mismatchId,
        createdAt: 1,
        lastAccessedAt: DAY * 2,
        size: 99,
      });
      const stagedSource = join(directory, "staged.html");
      await writeFile(stagedSource, "interrupted");
      const stagedHandle = await documentFileStore.stageSourceFile(stagedSource);
      const stagedTime = new Date(DAY - V1_ORPHAN_RECONCILIATION_GRACE_MILLISECONDS - 1);
      await utimes(join(stagingDir, stagedHandle), stagedTime, stagedTime);

      const cleanup = createDocumentCleanupCoordinator({
        retentionDays: 30,
        documentFileStore,
        metadataStore,
        now: () => DAY,
      });
      const result = await runEffect(cleanup.clean());

      assert.equal(result.removedDocumentFiles, 2);
      assert.equal(result.removedMetadataRows, 2);
      assert.equal(result.removedStagedFiles, 1);
      assert.deepEqual(await readdir(documentsDir), []);
      assert.deepEqual(await readdir(stagingDir), []);
    }
  ));

test("reconciliation removes only read markers with a dead local owner", () =>
  withEnvironment(async ({ documentFileStore, stagingDir }) => {
    const marker = (token: string) => `.read.${id("r")}.${token.repeat(22)}`;
    const references = [
      { name: marker("a"), owner: { pid: 99_999_999, host: hostname() } },
      { name: marker("b"), owner: { pid: process.pid, host: hostname() } },
      { name: marker("c"), owner: { pid: 99_999_999, host: "another-host" } },
    ];
    for (const { name, owner } of references) {
      await writeFile(
        join(stagingDir, name),
        JSON.stringify({ version: 1, owner, acquiredAt: DAY })
      );
    }
    await writeFile(join(stagingDir, marker("d")), "{malformed");
    const unknownEntries = [".invalid.lock", ".invalid.target.lock", "unknown"];
    for (const name of unknownEntries) {
      await writeFile(join(stagingDir, name), "retain");
    }

    const result = await documentFileStore.reconcileDocumentFiles();
    assert.equal(result.readReferencesRemoved, 1);
    assert.equal(result.finalizationLocksRemoved, 0);
    assert.equal(result.retainedEntries, 6);
    assert.deepEqual(
      (await readdir(stagingDir)).sort(),
      [marker("b"), marker("c"), marker("d"), ...unknownEntries].sort()
    );
  }));

test("rechecks fresh and stale lock state and reports only removed locks", () =>
  withEnvironment(async ({ documentFileStore, stagingDir }) => {
    const now = DAY;
    const staleId = "j".repeat(21);
    const freshId = "k".repeat(21);
    const staleLock = join(stagingDir, `.${staleId}.target.lock`);
    const freshLock = join(stagingDir, `.${freshId}.target.lock`);
    await mkdir(staleLock);
    await writeFile(
      join(staleLock, "owner.json"),
      JSON.stringify({
        version: 1,
        owner: { pid: 99_999_999, host: hostname(), token: "stale" },
        acquiredAt: now - 20_000,
        leaseExpiresAt: now - 10_000,
      })
    );
    await mkdir(freshLock);
    await writeFile(
      join(freshLock, "owner.json"),
      JSON.stringify({
        version: 1,
        owner: { pid: process.pid, host: hostname(), token: "fresh" },
        acquiredAt: now - 100,
        leaseExpiresAt: now + 10_000,
      })
    );
    const result = await documentFileStore.reconcileDocumentFiles();
    assert.equal(result.finalizationLocksRemoved, 1);
    assert.equal(result.retainedEntries, 1);
    assert.deepEqual(await readdir(stagingDir), [`.${freshId}.target.lock`]);
  }));

test("retains a fresh uncommitted target for an in-flight publisher window", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, documentsDir }) => {
    const documentId = id("h");
    await writeFile(join(documentsDir, `${documentId}.html`), "fresh target");
    const cleanup = createDocumentCleanupCoordinator({
      documentFileStore,
      metadataStore,
      retentionDays: 30,
    });

    const result = await runEffect(cleanup.clean());
    assert.equal(result.removedDocumentFiles, 0);
    assert.equal(result.retainedEntries, 1);
    assert.equal(
      (await readFile(join(documentsDir, `${documentId}.html`))).toString(),
      "fresh target"
    );
  }));

test("cleanup cannot delete a hard-linked target while publication commits metadata", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory, documentsDir }) => {
    const documentId = id("p");
    const source = join(directory, "publishing.html");
    const target = join(documentsDir, `${documentId}.html`);
    await writeFile(source, "publication fence");
    const targetReady = Promise.withResolvers<void>();
    const allowCommit = Promise.withResolvers<void>();
    const cleanup = createDocumentCleanupCoordinator({
      documentFileStore,
      metadataStore,
      retentionDays: 30,
    });
    const publication = createDocumentPublicationCoordinator({
      documentFileStore,
      metadataStore,
      generateId: () => documentId,
      readPublishedSize: async () => {
        targetReady.resolve();
        await allowCommit.promise;
        return 17;
      },
    });

    const publicationPromise = runEffect(publication.publish(source));
    const cleanupResult = await (async () => {
      try {
        await Promise.race([targetReady.promise, publicationPromise]);
        // Make the uncommitted target eligible for orphan cleanup by age.
        await utimes(target, new Date(1), new Date(1));
        return await runEffect(cleanup.clean());
      } finally {
        allowCommit.resolve();
        await publicationPromise;
      }
    })();
    const result = await publicationPromise;

    assert.equal(result.id, documentId);
    assert.equal(cleanupResult.removedDocumentFiles, 0);
    assert.equal(cleanupResult.removedMetadataRows, 0);
    assert.equal(cleanupResult.failures.length, 1);
    assert.deepEqual(metadataStore.getDocumentMetadata(documentId), result.metadata);
    assert.equal(await readFile(target, "utf8"), "publication fence");
  }));

test("faults are reported without deleting a candidate", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    const documentId = id("g");
    await publishPhysical({ documentFileStore, metadataStore, directory }, documentId, "fault");
    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => DAY * 31 + 1,
      beforeDocumentCleanup: async () => {
        throw new Error("injected cleanup fault");
      },
    });
    const result = await runEffect(cleanup.clean());
    assert.equal(result.failures.length, 1);
    assert.notEqual(metadataStore.getDocumentMetadata(documentId), undefined);
    assert.equal(
      (await readFile(join(directory, "documents", `${documentId}.html`))).toString(),
      "fault"
    );
  }));

test("a clean after cancellation starts a fresh pass", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    const firstId = id("n");
    const secondId = id("o");
    const contents = "canceled";
    await publishPhysical({ documentFileStore, metadataStore, directory }, firstId, contents);
    await publishPhysical({ documentFileStore, metadataStore, directory }, secondId, contents);
    const controller = new AbortController();
    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => DAY * 31 + 1,
      beforeDocumentCleanup: async (id) => {
        if (id === secondId) {
          controller.abort(new Error("cleanup canceled"));
        }
      },
    });

    await assert.rejects(runEffect(cleanup.clean(controller.signal)), /cleanup canceled/);
    assert.equal(metadataStore.getDocumentMetadata(firstId), undefined);
    assert.notEqual(metadataStore.getDocumentMetadata(secondId), undefined);

    await publishPhysical({ documentFileStore, metadataStore, directory }, firstId, contents);
    assert.equal((await runEffect(cleanup.clean())).removedDocuments, 2);
    assert.deepEqual(await readdir(join(directory, "documents")), []);
  }));

test("does not delete an ABA-replaced metadata row", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    const documentId = id("q");
    await publishPhysical({ documentFileStore, metadataStore, directory }, documentId, "aba");
    let replaced = false;
    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => DAY * 31 + 1,
      beforeDocumentCleanup: async (candidate) => {
        if (!replaced) {
          replaced = true;
          assert.equal(metadataStore.deleteDocument(candidate), true);
          metadataStore.insertDocumentMetadata({
            id: candidate,
            createdAt: 1,
            lastAccessedAt: 1,
            size: 3,
          });
        }
      },
    });
    const first = await runEffect(cleanup.clean());
    assert.equal(first.removedDocuments, 0);
    assert.notEqual(metadataStore.getDocumentMetadata(documentId), undefined);
    assert.equal(
      (await readFile(join(directory, "documents", `${documentId}.html`))).toString(),
      "aba"
    );
    assert.equal((await runEffect(cleanup.clean())).removedDocuments, 1);
  }));

test("leaves rows inserted during cleanup for the next pass", () =>
  withEnvironment(async ({ documentFileStore, metadataStore, directory }) => {
    const originalId = id("s");
    const insertedId = id("t");
    await publishPhysical({ documentFileStore, metadataStore, directory }, originalId, "old");
    let inserted = false;
    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => DAY * 31 + 1,
      beforeDocumentCleanup: async () => {
        if (inserted) {
          return;
        }
        inserted = true;
        await writeFile(join(directory, "documents", `${insertedId}.html`), "new");
        metadataStore.insertDocumentMetadata({
          id: insertedId,
          createdAt: 1,
          lastAccessedAt: 1,
          size: 3,
        });
      },
    });
    await runEffect(cleanup.clean());
    assert.notEqual(metadataStore.getDocumentMetadata(insertedId), undefined);
    assert.equal((await runEffect(cleanup.clean())).removedDocuments, 1);
    assert.equal(metadataStore.getDocumentMetadata(insertedId), undefined);
  }));
