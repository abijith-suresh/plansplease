import { rm, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  createDocumentCleanupCoordinator,
  openDocumentFileStore,
  openStorage,
} from "../dist/index.js";

const DAY = 24 * 60 * 60 * 1_000;
const now = Date.now() + 31 * DAY;

const memory = () => {
  const usage = process.memoryUsage();
  return {
    rss: usage.rss,
    heapUsed: usage.heapUsed,
    external: usage.external,
    arrayBuffers: usage.arrayBuffers,
  };
};

const documentIdFor = (index) => `b${index.toString(36).padStart(20, "0")}`;

const runProbe = async (count) => {
  const directory = await mkdtemp(join(tmpdir(), "plansplease-cleanup-benchmark-"));
  const documentsDir = join(directory, "documents");
  const stagingDir = join(directory, "staging");
  const databasePath = join(directory, "metadata.sqlite");
  const metadataStore = Effect.runSync(openStorage(databasePath));
  const documentFileStore = Effect.runSync(openDocumentFileStore({ documentsDir, stagingDir }));

  try {
    for (let index = 0; index < count; index += 1) {
      const id = documentIdFor(index);
      await writeFile(join(documentsDir, `${id}.html`), "x");
      metadataStore.insertDocumentMetadata({
        id,
        createdAt: 1,
        lastAccessedAt: 1,
        size: 1,
      });
    }

    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => now,
    });
    const before = memory();
    const startedAt = performance.now();
    const { removedDocuments, removedDocumentFiles, reclaimedBytes } = await Effect.runPromise(
      cleanup.clean()
    );
    if (removedDocuments !== count || removedDocumentFiles !== count) {
      throw new Error(`Expected to remove ${count} expired snapshots and their files.`);
    }
    const elapsed = performance.now() - startedAt;
    const after = memory();
    const database = new DatabaseSync(databasePath);
    try {
      const generationRows = database
        .prepare("SELECT COUNT(*) AS count FROM document_generations")
        .get().count;
      if (generationRows !== 0) {
        throw new Error(`document_generations retained ${generationRows} rows after cleanup`);
      }
      process.stdout.write(
        `${JSON.stringify({
          count,
          removedDocuments,
          removedDocumentFiles,
          reclaimedBytes,
          milliseconds: Number(elapsed.toFixed(2)),
          memoryBytes: { before, after },
        })}\n`
      );
    } finally {
      database.close();
    }
  } finally {
    await documentFileStore.close();
    metadataStore.close();
    await rm(directory, { recursive: true, force: true });
  }
};

const runRetainedPhysicalFileProbe = async (count) => {
  const directory = await mkdtemp(join(tmpdir(), "plansplease-cleanup-orphans-"));
  const documentsDir = join(directory, "documents");
  const stagingDir = join(directory, "staging");
  const databasePath = join(directory, "metadata.sqlite");
  const physicalNow = Date.now();
  const metadataStore = Effect.runSync(openStorage(databasePath));
  const documentFileStore = Effect.runSync(openDocumentFileStore({ documentsDir, stagingDir }));

  try {
    for (let index = 0; index < count; index += 1) {
      const id = documentIdFor(index);
      await writeFile(join(documentsDir, `${id}.html`), "x");
    }

    const cleanup = createDocumentCleanupCoordinator({
      retentionDays: 30,
      documentFileStore,
      metadataStore,
      now: () => physicalNow,
    });
    const before = memory();
    const startedAt = performance.now();
    const result = await Effect.runPromise(cleanup.clean());
    const { retainedEntries } = result;
    if (result.failures.length > 0 || result.removedDocumentFiles > 0) {
      throw new Error("The retained physical-file workload changed its files unexpectedly.");
    }
    const elapsed = performance.now() - startedAt;
    const after = memory();
    const remainingFiles = (await readdir(documentsDir)).filter((name) => name.endsWith(".html"));
    if (remainingFiles.length !== count) {
      throw new Error(`The retained physical-file workload expected ${count} files after cleanup.`);
    }
    if (retainedEntries !== count) {
      throw new Error(
        `The retained physical-file workload expected ${count} retained orphan entries: got ${retainedEntries}`
      );
    }
    process.stdout.write(
      `${JSON.stringify({
        workload: "retained-physical-orphans",
        count,
        retainedEntries,
        milliseconds: Number(elapsed.toFixed(2)),
        memoryBytes: { before, after },
      })}\n`
    );
  } finally {
    await documentFileStore.close();
    metadataStore.close();
    await rm(directory, { recursive: true, force: true });
  }
};

const counts = (process.env.CLEANUP_BENCHMARK_COUNTS ?? "1000,10000")
  .split(",")
  .map((value) => Number(value.trim()));
const skipStaleRetentionProbe = process.env.CLEANUP_BENCHMARK_SKIP_STALE === "1";
if (counts.length === 0 || counts.some((count) => !Number.isSafeInteger(count) || count < 1)) {
  throw new Error("CLEANUP_BENCHMARK_COUNTS must be a comma-separated list of positive integers.");
}

for (const count of counts) {
  if (!skipStaleRetentionProbe) {
    await runProbe(count);
  }
  await runRetainedPhysicalFileProbe(count);
}
