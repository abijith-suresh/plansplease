import { DAY_MILLISECONDS } from "@plansplease/core";
import { Data, Effect } from "effect";
import {
  DOCUMENT_FILE_RECOVERY_GRACE_MILLISECONDS,
  type DocumentFileStore,
} from "./document-files.js";
import type { MetadataStore } from "./metadata-contracts.js";

export const V1_ORPHAN_RECONCILIATION_GRACE_MILLISECONDS =
  DOCUMENT_FILE_RECOVERY_GRACE_MILLISECONDS;

export type DocumentCleanupFailure = Readonly<{
  readonly phase: "staging" | "metadata" | "document-file";
  readonly id?: string;
  readonly cause: unknown;
  readonly message: string;
}>;

export type DocumentCleanupResult = Readonly<{
  readonly now: number;
  /** Last-access cutoff for expiry, or null when expiry is off. */
  readonly cutoff: number | null;
  readonly removedDocuments: number;
  readonly removedDocumentFiles: number;
  readonly removedMetadataRows: number;
  readonly removedStagedFiles: number;
  readonly removedReadReferences: number;
  readonly removedFinalizationLocks: number;
  readonly reclaimedBytes: number;
  readonly retainedEntries: number;
  readonly failures: readonly DocumentCleanupFailure[];
}>;

export type DocumentCleanupCoordinatorOptions = Readonly<{
  readonly documentFileStore: DocumentFileStore;
  readonly metadataStore: MetadataStore;
  readonly now?: () => number;
  /** Default expiry for passes that do not choose one. Null or absent keeps every snapshot. */
  readonly retentionDays?: number | null;
  /** Private deterministic fault seam for cleanup tests. */
  readonly beforeDocumentCleanup?: (id: string, signal?: AbortSignal) => Promise<void>;
}>;

export type DocumentCleanupPassOptions = Readonly<{
  /** Expiry for this pass. Null keeps every snapshot and only reconciles storage. */
  readonly retentionDays?: number | null;
}>;

export interface DocumentCleanupCoordinator {
  /** Concurrent calls share the pass already running, including its expiry choice. */
  readonly clean: (
    signal?: AbortSignal,
    options?: DocumentCleanupPassOptions
  ) => Effect.Effect<DocumentCleanupResult, DocumentCleanupError>;
}

export class DocumentCleanupError extends Data.TaggedError("DocumentCleanupError")<{
  readonly cause: unknown;
  readonly message: string;
}> {}

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const validNow = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("The cleanup clock must return a non-negative safe integer.");
  }
  return value;
};

const validRetentionDays = (value: number | null) => {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    throw new RangeError("The cleanup retention period must be a non-negative safe integer.");
  }
  return value;
};

const failureFor = (phase: DocumentCleanupFailure["phase"], cause: unknown, id?: string) => ({
  phase,
  ...(id === undefined ? {} : { id }),
  cause,
  message: describe(cause),
});

export const createDocumentCleanupCoordinator = (options: DocumentCleanupCoordinatorOptions) => {
  const {
    documentFileStore,
    metadataStore,
    now = Date.now,
    retentionDays = null,
    beforeDocumentCleanup,
  } = options;
  const defaultRetention = validRetentionDays(retentionDays);
  let running: Promise<DocumentCleanupResult> | undefined;

  const run = async (signal: AbortSignal, retention: number | null) => {
    signal.throwIfAborted();
    const currentTime = validNow(now());
    const cutoff =
      retention === null ? null : Math.max(0, currentTime - retention * DAY_MILLISECONDS);
    const rows = metadataStore.listDocumentMetadataSnapshots();
    const knownIds = new Set(rows.map(({ id }) => id));
    const failures: DocumentCleanupFailure[] = [];
    let removedDocuments = 0;
    let removedDocumentFiles = 0;
    let removedMetadataRows = 0;
    let reclaimedBytes = 0;
    let removedStagedFiles = 0;
    let removedReadReferences = 0;
    let removedFinalizationLocks = 0;
    let retainedEntries = 0;

    try {
      const staging = await documentFileStore.reconcileDocumentFiles(signal);
      removedStagedFiles = staging.stagedFilesRemoved;
      removedReadReferences = staging.readReferencesRemoved;
      removedFinalizationLocks = staging.finalizationLocksRemoved;
      retainedEntries = staging.retainedEntries;
    } catch (cause) {
      signal.throwIfAborted();
      failures.push(failureFor("staging", cause));
      retainedEntries += 1;
    }

    // Use the same metadata snapshot for expiry and repair. A read can refresh
    // access after this query, so the deletion decision runs under the target lock.
    for (const row of rows) {
      signal.throwIfAborted();
      const expired = cutoff !== null && row.lastAccessedAt < cutoff;
      try {
        if (expired) {
          await beforeDocumentCleanup?.(row.id, signal);
        }
        const file = await documentFileStore.getDocumentFileObservation(row.id);
        if (!expired && file?.size === row.size) {
          continue;
        }

        signal.throwIfAborted();
        let removedRow = false;
        const removedFile = await documentFileStore.deleteDocumentFileIf(
          row.id,
          (targetExists) => {
            if (!targetExists) {
              removedRow = metadataStore.deleteDocumentIfMatches(row);
              return false;
            }
            // A file appeared after we observed the missing target.
            if (file === undefined) {
              return false;
            }
            removedRow =
              expired && cutoff !== null
                ? metadataStore.deleteDocumentIfLastAccessedBefore(row, cutoff) !== undefined
                : metadataStore.deleteDocumentIfMatches(row);
            return removedRow;
          },
          file?.identity
        );

        if (removedRow) {
          removedMetadataRows += 1;
          if (expired) {
            removedDocuments += 1;
          }
        }
        if (removedFile) {
          removedDocumentFiles += 1;
          reclaimedBytes += file?.size ?? 0;
        }
      } catch (cause) {
        signal.throwIfAborted();
        failures.push(failureFor(expired ? "document-file" : "metadata", cause, row.id));
        retainedEntries += 1;
      }
    }

    signal.throwIfAborted();
    for (const id of await documentFileStore.listDocumentFileIds()) {
      signal.throwIfAborted();
      try {
        if (metadataStore.getDocumentMetadata(id) !== undefined) {
          continue;
        }
        const file = await documentFileStore.getDocumentFileObservation(id);
        if (file === undefined) {
          continue;
        }
        // Leave residual files from a failed deletion for the next pass.
        if (
          knownIds.has(id) ||
          !Number.isFinite(file.modifiedAt) ||
          file.modifiedAt > currentTime - V1_ORPHAN_RECONCILIATION_GRACE_MILLISECONDS
        ) {
          retainedEntries += 1;
          continue;
        }
        signal.throwIfAborted();
        const removed = await documentFileStore.deleteDocumentFileIf(
          id,
          (targetExists) => targetExists && metadataStore.getDocumentMetadata(id) === undefined,
          file.identity
        );
        if (removed) {
          removedDocumentFiles += 1;
          reclaimedBytes += file.size;
        }
      } catch (cause) {
        signal.throwIfAborted();
        failures.push(failureFor("document-file", cause, id));
        retainedEntries += 1;
      }
    }

    signal.throwIfAborted();
    return Object.freeze({
      now: currentTime,
      cutoff,
      removedDocuments,
      removedDocumentFiles,
      removedMetadataRows,
      removedStagedFiles,
      removedReadReferences,
      removedFinalizationLocks,
      reclaimedBytes,
      retainedEntries,
      failures: Object.freeze(failures),
    });
  };

  const clean = (signal?: AbortSignal, passOptions: DocumentCleanupPassOptions = {}) =>
    Effect.tryPromise({
      try: (effectSignal) => {
        if (running === undefined) {
          const operationSignal =
            signal === undefined ? effectSignal : AbortSignal.any([effectSignal, signal]);
          const retention =
            passOptions.retentionDays === undefined
              ? defaultRetention
              : validRetentionDays(passOptions.retentionDays);
          running = run(operationSignal, retention).finally(() => {
            running = undefined;
          });
        }
        return running;
      },
      catch: (cause) =>
        new DocumentCleanupError({
          cause,
          message: `Could not clean plansplease storage: ${describe(cause)}`,
        }),
    });

  return { clean } satisfies DocumentCleanupCoordinator;
};
