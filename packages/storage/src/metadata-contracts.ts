import { Data } from "effect";

export type DocumentMetadata = {
  readonly id: string;
  readonly createdAt: number;
  readonly lastAccessedAt: number;
  readonly size: number;
  /** Display name. Absent for snapshots published before names existed. */
  readonly name?: string;
};

export type DocumentAggregate = {
  readonly count: number;
  readonly size: number;
};

export type DocumentStorageUsage = Readonly<{
  /** Plain sum of stored snapshot sizes in bytes. */
  readonly bytes: number;
  readonly documentCount: number;
}>;

export type DocumentInsertOptions = Readonly<{
  /** Optional size cap for the sum of stored snapshot sizes. No cap when absent. */
  readonly quotaBytes?: number;
}>;

export class StorageQuotaExceededError extends Data.TaggedError("StorageQuotaExceededError")<{
  readonly currentBytes: number;
  readonly requestedBytes: number;
  readonly quotaBytes: number;
  readonly message: string;
}> {}

export type DocumentMetadataSnapshot = Readonly<
  DocumentMetadata & {
    /** Immutable token for conditional cleanup deletion. */
    readonly generation: string;
  }
>;

export type DocumentMetadataMatch = DocumentMetadataSnapshot;

export type DocumentMetadataPage = Readonly<{
  readonly rows: readonly DocumentMetadataSnapshot[];
  readonly hasMore: boolean;
}>;

export class StoragePathError extends Data.TaggedError("StoragePathError")<{
  readonly path: string;
  readonly reason: string;
  readonly message: string;
}> {}

export class StorageOpenError extends Data.TaggedError("StorageOpenError")<{
  readonly path: string;
  readonly cause: unknown;
  readonly message: string;
}> {}

export class StorageSchemaError extends Data.TaggedError("StorageSchemaError")<{
  readonly path: string;
  readonly cause?: unknown;
  readonly message: string;
}> {}

export class StorageClosedError extends Data.TaggedError("StorageClosedError")<{
  readonly message: string;
}> {}

export class StorageInvariantError extends Data.TaggedError("StorageInvariantError")<{
  readonly field: string;
  readonly message: string;
}> {}

export interface MetadataStore {
  readonly close: () => void;
  readonly insertDocumentMetadata: (
    metadata: DocumentMetadata,
    options?: DocumentInsertOptions
  ) => void;
  readonly getDocumentMetadata: (id: string) => DocumentMetadata | undefined;
  readonly getDocumentMetadataSnapshot: (id: string) => DocumentMetadataSnapshot | undefined;
  readonly listDocumentMetadata: () => readonly DocumentMetadata[];
  readonly listDocumentMetadataSnapshots: () => readonly DocumentMetadataSnapshot[];
  readonly hasDocumentMetadataBefore: (cutoff: number) => boolean;
  /** Returns a bounded id-ordered inventory page. */
  readonly listDocumentMetadataPage: (limit: number, afterId?: string) => DocumentMetadataPage;
  readonly recordDocumentAccess: (id: string, accessedAt?: number) => boolean;
  readonly getDocumentAggregate: () => DocumentAggregate;
  readonly getDocumentStorageUsage: () => DocumentStorageUsage;
  readonly deleteDocument: (id: string) => boolean;
  /** Automatic expiry deletion, fenced against refreshed access. */
  readonly deleteDocumentIfLastAccessedBefore: (
    candidate: string | DocumentMetadataSnapshot,
    cutoff: number
  ) => DocumentMetadata | undefined;
  /** Deletes only when fields and generation match. */
  readonly deleteDocumentIfMatches: (metadata: DocumentMetadataMatch) => boolean;
}
