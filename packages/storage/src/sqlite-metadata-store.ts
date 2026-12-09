import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isSnapshotName } from "@plansplease/core";
import { Effect } from "effect";
import { inTransaction, readInteger, readText, rowValue } from "./sqlite-primitives.js";
import {
  CURRENT_SCHEMA_VERSION,
  GENERATION_TABLE_NAME,
  initializeSchema,
  STORAGE_SCHEMA_ERROR_PREFIX,
} from "./sqlite-schema.js";
import {
  type DocumentInsertOptions,
  type DocumentMetadata,
  type DocumentMetadataMatch,
  type DocumentMetadataPage,
  type DocumentMetadataSnapshot,
  type DocumentStorageUsage,
  type MetadataStore,
  StorageClosedError,
  StorageInvariantError,
  StorageOpenError,
  StoragePathError,
  StorageQuotaExceededError,
  StorageSchemaError,
} from "./metadata-contracts.js";

const MEMORY_DATABASE_PATH = ":memory:";

const isStorageError = (error: unknown) =>
  error instanceof StoragePathError ||
  error instanceof StorageOpenError ||
  error instanceof StorageSchemaError;

const validateDatabasePath = (path: string) => {
  if (typeof path !== "string" || path.length === 0) {
    throw new StoragePathError({
      path,
      reason: "The SQLite database path must be a non-empty string.",
      message:
        "Could not open SQLite metadata storage: the database path must be a non-empty string.",
    });
  }

  if (path !== MEMORY_DATABASE_PATH && !isAbsolute(path)) {
    throw new StoragePathError({
      path,
      reason: "The SQLite database path must be absolute.",
      message: `Could not open SQLite metadata storage at ${path}: the database path must be absolute.`,
    });
  }
};

const formatBytes = (bytes: number) => {
  if (bytes === 0) {
    return "0 bytes";
  }
  if (bytes % (1024 * 1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024 * 1024)} GiB`;
  }
  if (bytes % (1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024)} MiB`;
  }
  if (bytes % 1024 === 0) {
    return `${bytes / 1024} KiB`;
  }
  return bytes === 1 ? "1 byte" : `${bytes} bytes`;
};

const validateId = (id: unknown) => {
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new StorageInvariantError({
      field: "id",
      message: "Document id must be a non-empty string.",
    });
  }

  return id;
};

const validateNonNegativeInteger = (value: unknown, field: string) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new StorageInvariantError({
      field,
      message: `${field} must be a non-negative safe integer epoch value.`,
    });
  }

  return value;
};

const validatePageLimit = (value: unknown) => {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value >= Number.MAX_SAFE_INTEGER
  ) {
    throw new StorageInvariantError({
      field: "limit",
      message: "limit must be a positive safe integer smaller than Number.MAX_SAFE_INTEGER.",
    });
  }

  return value;
};

const validateGeneration = (generation: unknown) => {
  if (typeof generation !== "string" || generation.length === 0) {
    throw new StorageInvariantError({
      field: "generation",
      message: "Document metadata generation must be a non-empty string.",
    });
  }

  return generation;
};

const validateName = (name: unknown) => {
  if (!isSnapshotName(name)) {
    throw new StorageInvariantError({
      field: "name",
      message: "Document name must be normalized, non-empty text within the name length limit.",
    });
  }

  return name;
};

const validateMetadata = (metadata: DocumentMetadata) => {
  if (metadata === null || typeof metadata !== "object") {
    throw new StorageInvariantError({
      field: "metadata",
      message: "Document metadata must be an object.",
    });
  }

  const normalized = {
    id: validateId(metadata.id),
    createdAt: validateNonNegativeInteger(metadata.createdAt, "createdAt"),
    lastAccessedAt: validateNonNegativeInteger(metadata.lastAccessedAt, "lastAccessedAt"),
    size: validateNonNegativeInteger(metadata.size, "size"),
  };

  if (normalized.lastAccessedAt < normalized.createdAt) {
    throw new StorageInvariantError({
      field: "lastAccessedAt",
      message: "lastAccessedAt must not be earlier than createdAt.",
    });
  }

  return normalized;
};

const documentFromRow = (row: Record<string, unknown>): DocumentMetadata => {
  const name = rowValue(row, "name");
  return {
    id: readText(rowValue(row, "id"), "id"),
    createdAt: readInteger(rowValue(row, "createdAt"), "createdAt"),
    lastAccessedAt: readInteger(rowValue(row, "lastAccessedAt"), "lastAccessedAt"),
    size: readInteger(rowValue(row, "size"), "size"),
    ...(name === null || name === undefined ? {} : { name: readText(name, "name") }),
  };
};

const documentSnapshotFromRow = (row: Record<string, unknown>) => ({
  ...documentFromRow(row),
  generation: validateGeneration(rowValue(row, "generation")),
});

const createStore = (database: DatabaseSync): MetadataStore => {
  let closed = false;

  const ensureOpen = () => {
    if (closed || !database.isOpen) {
      throw new StorageClosedError({ message: "SQLite metadata storage is closed." });
    }
  };

  const close = () => {
    if (!closed) {
      database.close();
      closed = true;
    }
  };

  const insertDocumentMetadata = (
    metadata: DocumentMetadata,
    options: DocumentInsertOptions = {}
  ) => {
    ensureOpen();
    const quotaBytes =
      options.quotaBytes === undefined
        ? undefined
        : validateNonNegativeInteger(options.quotaBytes, "quotaBytes");
    const normalized = {
      ...validateMetadata(metadata),
      // Names are display data; only new rows are validated against the policy.
      name: metadata.name === undefined ? null : validateName(metadata.name),
    };
    inTransaction(database, () => {
      // Check an existing id first so a normal uniqueness error keeps its
      // precedence over the optional size cap. BEGIN IMMEDIATE makes the usage
      // observation and both metadata writes one serialized decision across
      // cooperating storage instances and processes.
      const existing = database
        .prepare("SELECT id FROM documents WHERE id = :id")
        .get({ ":id": normalized.id });
      if (existing !== undefined) {
        database
          .prepare(
            `INSERT INTO documents (id, createdAt, lastAccessedAt, size, name)
             VALUES (:id, :createdAt, :lastAccessedAt, :size, :name)`
          )
          .run({
            ":id": normalized.id,
            ":createdAt": normalized.createdAt,
            ":lastAccessedAt": normalized.lastAccessedAt,
            ":size": normalized.size,
            ":name": normalized.name,
          });
        return;
      }

      const aggregate = database
        .prepare("SELECT COALESCE(SUM(size), 0) AS size FROM documents")
        .get();
      const currentBytes = readInteger(
        aggregate === undefined ? undefined : rowValue(aggregate, "size"),
        "size"
      );
      const requestedBytes = normalized.size;
      if (quotaBytes !== undefined && currentBytes + requestedBytes > quotaBytes) {
        throw new StorageQuotaExceededError({
          currentBytes,
          requestedBytes,
          quotaBytes,
          message: `Local storage cap reached. ${formatBytes(currentBytes)} of ${formatBytes(quotaBytes)} is used. This snapshot needs ${formatBytes(requestedBytes)}. Run plansplease delete <id> to free space, or raise the cap with plansplease config set storage-cap <size>.`,
        });
      }

      database
        .prepare(
          `INSERT INTO documents (id, createdAt, lastAccessedAt, size, name)
           VALUES (:id, :createdAt, :lastAccessedAt, :size, :name)`
        )
        .run({
          ":id": normalized.id,
          ":createdAt": normalized.createdAt,
          ":lastAccessedAt": normalized.lastAccessedAt,
          ":size": normalized.size,
          ":name": normalized.name,
        });
      database
        .prepare(
          `INSERT INTO ${GENERATION_TABLE_NAME} (id, generation)
           VALUES (:id, :generation)
           ON CONFLICT(id) DO UPDATE SET generation = excluded.generation`
        )
        .run({ ":id": normalized.id, ":generation": randomUUID() });
    });
  };

  const getDocumentMetadata = (id: string) => {
    ensureOpen();
    const row = database
      .prepare("SELECT id, createdAt, lastAccessedAt, size, name FROM documents WHERE id = :id")
      .get({ ":id": validateId(id) });
    return row === undefined ? undefined : documentFromRow(row);
  };

  const listDocumentMetadata = () => {
    ensureOpen();
    return database
      .prepare(
        "SELECT id, createdAt, lastAccessedAt, size, name FROM documents ORDER BY lastAccessedAt ASC, id COLLATE BINARY ASC"
      )
      .all()
      .map(documentFromRow);
  };

  const listDocumentMetadataSnapshots = () => {
    ensureOpen();
    return database
      .prepare(
        `SELECT d.id, d.createdAt, d.lastAccessedAt, d.size, d.name, g.generation
         FROM documents AS d
         JOIN ${GENERATION_TABLE_NAME} AS g ON g.id = d.id
         ORDER BY d.lastAccessedAt ASC, d.id COLLATE BINARY ASC`
      )
      .all()
      .map(documentSnapshotFromRow);
  };

  const hasDocumentMetadataBefore = (cutoff: number) => {
    ensureOpen();
    return (
      database
        .prepare("SELECT 1 FROM documents WHERE lastAccessedAt < :cutoff LIMIT 1")
        .get({ ":cutoff": validateNonNegativeInteger(cutoff, "cutoff") }) !== undefined
    );
  };

  const getDocumentMetadataSnapshot = (id: string) => {
    ensureOpen();
    const row = database
      .prepare(
        `SELECT d.id, d.createdAt, d.lastAccessedAt, d.size, d.name, g.generation
       FROM documents AS d JOIN ${GENERATION_TABLE_NAME} AS g ON g.id = d.id
       WHERE d.id = :id`
      )
      .get({ ":id": validateId(id) });
    return row === undefined ? undefined : documentSnapshotFromRow(row);
  };

  const listDocumentMetadataPage = (limit: number, afterId?: string) => {
    ensureOpen();
    const normalizedLimit = validatePageLimit(limit);
    const cursor = afterId === undefined ? undefined : validateId(afterId);
    const rows = database
      .prepare(
        `SELECT d.id, d.createdAt, d.lastAccessedAt, d.size, d.name, g.generation
         FROM documents AS d
         JOIN ${GENERATION_TABLE_NAME} AS g ON g.id = d.id
         ${cursor === undefined ? "" : "WHERE d.id COLLATE BINARY > :afterId"}
         ORDER BY d.id COLLATE BINARY ASC
         LIMIT :limit`
      )
      .all({
        ":limit": normalizedLimit + 1,
        ...(cursor === undefined ? {} : { ":afterId": cursor }),
      })
      .map(documentSnapshotFromRow);
    const hasMore = rows.length > normalizedLimit;
    return {
      rows: hasMore ? rows.slice(0, normalizedLimit) : rows,
      hasMore,
    } satisfies DocumentMetadataPage;
  };

  const recordDocumentAccess = (id: string, accessedAt = Date.now()) => {
    ensureOpen();
    const documentId = validateId(id);
    const timestamp = validateNonNegativeInteger(accessedAt, "accessedAt");

    return inTransaction(database, () => {
      const result = database
        .prepare(
          `UPDATE documents
           SET lastAccessedAt = :accessedAt
           WHERE id = :id
             AND :accessedAt >= createdAt
             AND :accessedAt >= lastAccessedAt`
        )
        .run({ ":id": documentId, ":accessedAt": timestamp });

      if (result.changes > 0) {
        return true;
      }

      const document = database
        .prepare("SELECT createdAt, lastAccessedAt FROM documents WHERE id = :id")
        .get({ ":id": documentId });
      if (document === undefined) {
        return false;
      }

      const createdAt = readInteger(rowValue(document, "createdAt"), "createdAt");
      const lastAccessedAt = readInteger(rowValue(document, "lastAccessedAt"), "lastAccessedAt");
      throw new StorageInvariantError({
        field: "accessedAt",
        message:
          timestamp < createdAt
            ? "accessedAt must not be earlier than createdAt."
            : `accessedAt must not be earlier than lastAccessedAt (${lastAccessedAt}).`,
      });
    });
  };

  const getDocumentAggregate = () => {
    ensureOpen();
    const row = database
      .prepare("SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS size FROM documents")
      .get();
    return {
      count: readInteger(row === undefined ? undefined : rowValue(row, "count"), "count"),
      size: readInteger(row === undefined ? undefined : rowValue(row, "size"), "size"),
    };
  };

  const getDocumentStorageUsage = (): DocumentStorageUsage => {
    const aggregate = getDocumentAggregate();
    return {
      bytes: aggregate.size,
      documentCount: aggregate.count,
    };
  };

  const deleteGenerationAfterDocumentDelete = (id: string, generation?: string) => {
    const generationClause = generation === undefined ? "" : " AND generation = :generation";
    database
      .prepare(
        `DELETE FROM ${GENERATION_TABLE_NAME}
         WHERE id = :id${generationClause}
           AND NOT EXISTS (SELECT 1 FROM documents WHERE documents.id = :id)`
      )
      .run({
        ":id": id,
        ...(generation === undefined ? {} : { ":generation": generation }),
      });
  };

  const deleteDocument = (id: string) => {
    ensureOpen();
    return inTransaction(database, () => {
      const documentId = validateId(id);
      const result = database
        .prepare("DELETE FROM documents WHERE id = :id")
        .run({ ":id": documentId });
      if (result.changes > 0) {
        deleteGenerationAfterDocumentDelete(documentId);
      }
      return result.changes > 0;
    });
  };

  const deleteDocumentIfLastAccessedBefore = (
    candidate: string | DocumentMetadataSnapshot,
    cutoff: number
  ) => {
    ensureOpen();
    const timestamp = validateNonNegativeInteger(cutoff, "cutoff");
    const expected =
      typeof candidate === "string"
        ? { id: validateId(candidate), generation: undefined }
        : {
            ...validateMetadata(candidate),
            generation: validateGeneration(candidate.generation),
          };
    return inTransaction(database, () => {
      const row = database
        .prepare("SELECT id, createdAt, lastAccessedAt, size, name FROM documents WHERE id = :id")
        .get({ ":id": expected.id });
      if (row === undefined) {
        return undefined;
      }
      const metadata = documentFromRow(row);
      const generationClause =
        expected.generation === undefined ? "" : " AND g.generation = :generation";
      const result = database
        .prepare(
          `DELETE FROM documents
           WHERE id = :id
             AND lastAccessedAt < :cutoff
             AND EXISTS (
               SELECT 1 FROM ${GENERATION_TABLE_NAME} AS g
               WHERE g.id = documents.id${generationClause}
             )`
        )
        .run({
          ":id": expected.id,
          ":cutoff": timestamp,
          ...(expected.generation === undefined ? {} : { ":generation": expected.generation }),
        });
      if (result.changes > 0) {
        deleteGenerationAfterDocumentDelete(expected.id, expected.generation);
        return metadata;
      }
      return undefined;
    });
  };

  const deleteDocumentIfMatches = (metadata: DocumentMetadataMatch) => {
    ensureOpen();
    const normalized = {
      ...validateMetadata(metadata),
      generation: validateGeneration(metadata.generation),
    };
    return inTransaction(database, () => {
      const result = database
        .prepare(
          `DELETE FROM documents
           WHERE id = :id
             AND createdAt = :createdAt
             AND lastAccessedAt = :lastAccessedAt
             AND size = :size
             AND EXISTS (
               SELECT 1 FROM ${GENERATION_TABLE_NAME} AS g
               WHERE g.id = documents.id AND g.generation = :generation
             )`
        )
        .run({
          ":id": normalized.id,
          ":createdAt": normalized.createdAt,
          ":lastAccessedAt": normalized.lastAccessedAt,
          ":size": normalized.size,
          ":generation": normalized.generation,
        });
      if (result.changes > 0) {
        deleteGenerationAfterDocumentDelete(normalized.id, normalized.generation);
        return true;
      }
      return false;
    });
  };

  return {
    close,
    insertDocumentMetadata,
    getDocumentMetadata,
    listDocumentMetadata,
    listDocumentMetadataSnapshots,
    hasDocumentMetadataBefore,
    listDocumentMetadataPage,
    getDocumentMetadataSnapshot,
    recordDocumentAccess,
    getDocumentAggregate,
    getDocumentStorageUsage,
    deleteDocument,
    deleteDocumentIfLastAccessedBefore,
    deleteDocumentIfMatches,
  };
};

export const openStorage = (databasePath: string) =>
  Effect.try({
    try: () => {
      validateDatabasePath(databasePath);

      let database: DatabaseSync;
      try {
        database = new DatabaseSync(databasePath, { timeout: 5_000 });
      } catch (cause) {
        throw new StorageOpenError({
          path: databasePath,
          cause,
          message: `Could not open SQLite metadata storage at ${databasePath}: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        });
      }

      try {
        initializeSchema(database, databasePath);
        return createStore(database);
      } catch (cause) {
        try {
          database.close();
        } catch {
          // Preserve the schema diagnostic.
        }
        if (cause instanceof StorageSchemaError) {
          throw cause;
        }
        throw new StorageSchemaError({
          path: databasePath,
          cause,
          message: `Could not initialize SQLite metadata storage at ${databasePath}: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        });
      }
    },
    catch: (cause) =>
      isStorageError(cause)
        ? cause
        : new StorageOpenError({
            path: databasePath,
            cause,
            message: `Could not open SQLite metadata storage at ${databasePath}: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
          }),
  });

/** Acquires metadata storage and closes it with the surrounding Effect scope. */
export const openStorageScoped = (databasePath: string) =>
  Effect.acquireRelease(openStorage(databasePath), (store) => Effect.sync(() => store.close()));

export { CURRENT_SCHEMA_VERSION, STORAGE_SCHEMA_ERROR_PREFIX };
