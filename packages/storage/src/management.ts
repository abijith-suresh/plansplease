import {
  DAY_MILLISECONDS,
  DEFAULT_STORAGE_SETTINGS,
  type StorageSettings,
  validateDocumentId,
} from "@plansplease/core";
import { Data, Effect } from "effect";
import { DocumentFileDeleteError, type DocumentFileStore } from "./document-files.js";
import type {
  DocumentMetadata,
  DocumentStorageUsage,
  MetadataStore,
} from "./metadata-contracts.js";

export type SnapshotListOptions = Readonly<{ limit?: number; after?: string }>;
export type SnapshotRetention = Readonly<{
  /** When cleanup may remove the snapshot, or null when expiry is off. */
  expiresAt: number | null;
}>;
export const snapshotRetention = (
  row: Pick<DocumentMetadata, "lastAccessedAt">,
  expiryDays: number | null
): SnapshotRetention => ({
  expiresAt: expiryDays === null ? null : row.lastAccessedAt + expiryDays * DAY_MILLISECONDS,
});
export type SnapshotInventoryRow = Readonly<
  Omit<DocumentMetadata, "name"> &
    SnapshotRetention & {
      /** Display name, or null for a snapshot published before names existed. */
      name: string | null;
    }
>;
export type SnapshotInventory = Readonly<{
  snapshots: readonly SnapshotInventoryRow[];
  nextAfter?: string;
}>;
export type SnapshotUsage = DocumentStorageUsage & StorageSettings;
export type SnapshotDeleteResult = Readonly<{
  id: string;
  status: "deleted" | "not_found" | "stale" | "retained" | "partial";
  removedMetadata: boolean;
  removedFile: boolean;
  /** Physical/durable state can be uncertain after unlink or directory sync failure. */
  fileState: "absent" | "retained" | "unknown";
  recovery: "none" | "retry_selection" | "clean" | "inspect";
  message?: string;
}>;
export class SnapshotManagementError extends Data.TaggedError("SnapshotManagementError")<{
  readonly cause: unknown;
  readonly message: string;
}> {}

export const validateSnapshotListOptions = (options: SnapshotListOptions = {}) => {
  const limit = options.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError("Snapshot list limit must be an integer from 1 to 100.");
  }
  return {
    limit,
    ...(options.after === undefined ? {} : { after: validateDocumentId(options.after) }),
  };
};

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const failure = (cause: unknown) =>
  new SnapshotManagementError({ cause, message: describe(cause) });

/** Uses the daemon's existing stores. Call mutations through its operation gate. */
export const createSnapshotManagement = ({
  metadataStore,
  documentFileStore,
}: {
  metadataStore: MetadataStore;
  documentFileStore: DocumentFileStore;
}) => {
  const list = (options: SnapshotListOptions = {}, expiryDays: number | null = null) =>
    Effect.try({
      try: (): SnapshotInventory => {
        const { limit, after } = validateSnapshotListOptions(options);
        const page = metadataStore.listDocumentMetadataPage(limit, after);
        const last = page.rows.at(-1);
        return {
          snapshots: page.rows.map(({ id, name, createdAt, lastAccessedAt, size }) => ({
            id,
            name: name ?? null,
            createdAt,
            lastAccessedAt,
            size,
            ...snapshotRetention({ lastAccessedAt }, expiryDays),
          })),
          ...(page.hasMore && last !== undefined ? { nextAfter: last.id } : {}),
        };
      },
      catch: failure,
    });
  const usage = (settings: StorageSettings = DEFAULT_STORAGE_SETTINGS) =>
    Effect.try({
      try: (): SnapshotUsage => ({
        ...metadataStore.getDocumentStorageUsage(),
        capBytes: settings.capBytes,
        expiryDays: settings.expiryDays,
      }),
      catch: failure,
    });
  const deleteSnapshot = (id: string, signal?: AbortSignal) =>
    Effect.tryPromise({
      try: async (): Promise<SnapshotDeleteResult> => {
        const documentId = validateDocumentId(id);
        signal?.throwIfAborted();
        const row = metadataStore.getDocumentMetadataSnapshot(documentId);
        const base = {
          id: documentId,
          removedMetadata: false,
          removedFile: false,
          fileState: "unknown",
          recovery: "none",
        } as const;
        if (row === undefined) return { ...base, status: "not_found" };
        let removedMetadata = false;
        let metadataDecisionAttempted = false;
        try {
          const file = await documentFileStore.getDocumentFileObservation(documentId);
          signal?.throwIfAborted();
          // The target lock excludes publication and new reads. Existing read leases
          // reject deletion before this callback can remove metadata. Once started,
          // finish the pair without cancellation between SQLite and unlink.
          const removedFile = await documentFileStore.deleteDocumentFileIf(
            documentId,
            (exists) => {
              if (exists && file === undefined) return false;
              metadataDecisionAttempted = true;
              removedMetadata = metadataStore.deleteDocumentIfMatches(row);
              return exists && removedMetadata;
            },
            file?.identity
          );
          return {
            id: documentId,
            status: removedMetadata ? "deleted" : "stale",
            removedMetadata,
            removedFile,
            fileState: removedMetadata ? "absent" : "unknown",
            recovery: "none",
          };
        } catch (cause) {
          // Metadata is the visibility fence. If unlink fails after its removal,
          // cleanup can reconcile the remaining file, including at startup.
          // Never restore a row with a new generation or claim physical bytes freed.
          let metadataUncertain = metadataDecisionAttempted && !removedMetadata;
          if (metadataUncertain) {
            try {
              const current = metadataStore.getDocumentMetadataSnapshot(documentId);
              removedMetadata = current === undefined;
              // A proved retained generation can be deleted again. Cleanup does
              // not remove an otherwise valid, unexpired snapshot.
              metadataUncertain = current !== undefined && current.generation !== row.generation;
            } catch {
              // An unreadable commit stays partial and requires reconciliation.
            }
          }
          const partial = removedMetadata || metadataUncertain;
          return {
            id: documentId,
            status: partial ? "partial" : "retained",
            removedMetadata,
            removedFile: false,
            fileState: cause instanceof DocumentFileDeleteError ? cause.targetState : "unknown",
            recovery: metadataUncertain ? "inspect" : partial ? "clean" : "retry_selection",
            message: describe(cause),
          };
        }
      },
      catch: failure,
    });
  return { list, usage, deleteSnapshot };
};
