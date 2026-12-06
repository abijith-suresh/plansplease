import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { StorageSchemaError } from "./metadata-contracts.js";
import { inTransaction, readInteger, rowValue } from "./sqlite-primitives.js";

export const CURRENT_SCHEMA_VERSION = 4;

export const STORAGE_SCHEMA_ERROR_PREFIX =
  "Local plansplease store is incompatible with this version";

const DOCUMENT_INDEX_NAME = "documents_last_accessed_at_idx";
export const GENERATION_TABLE_NAME = "document_generations";
const DOCUMENT_INDEX_SCHEMA = `
  CREATE INDEX ${DOCUMENT_INDEX_NAME} ON documents (lastAccessedAt, id)
`;
const DOCUMENT_SCHEMA = `
  CREATE TABLE documents (
    id TEXT PRIMARY KEY NOT NULL
      CHECK (typeof(id) = 'text' AND length(trim(id)) > 0),
    createdAt INTEGER NOT NULL
      CHECK (typeof(createdAt) = 'integer' AND createdAt >= 0),
    lastAccessedAt INTEGER NOT NULL
      CHECK (typeof(lastAccessedAt) = 'integer' AND lastAccessedAt >= createdAt),
    size INTEGER NOT NULL
      CHECK (typeof(size) = 'integer' AND size >= 0)
  ) STRICT
`;
const GENERATION_SCHEMA = `
  CREATE TABLE ${GENERATION_TABLE_NAME} (
    id TEXT PRIMARY KEY NOT NULL
      CHECK (typeof(id) = 'text' AND length(trim(id)) > 0),
    generation TEXT NOT NULL
      CHECK (typeof(generation) = 'text' AND length(generation) > 0)
  ) STRICT
`;

const SHARE_SCHEMA = `
  CREATE TABLE share_attempts (
    operationKey TEXT PRIMARY KEY NOT NULL,
    localId TEXT NOT NULL,
    origin TEXT NOT NULL,
    accountId TEXT NOT NULL,
    record TEXT NOT NULL CHECK (length(record) <= 8192 AND json_valid(record))
  ) STRICT
`;
const SHARE_INDEX_SCHEMA = `CREATE INDEX share_scope_idx ON share_attempts (localId, origin, accountId)`;

const PIN_SCHEMA = `CREATE TABLE snapshot_pins (
  id TEXT PRIMARY KEY NOT NULL,
  generation TEXT NOT NULL
) STRICT`;

const formatSchemaResetMessage = (databasePath: string, version: number) =>
  `${STORAGE_SCHEMA_ERROR_PREFIX} (expected schema version ${CURRENT_SCHEMA_VERSION}, found ${version}). ${
    databasePath === ":memory:"
      ? "Reset local data to continue."
      : `Delete ${dirname(databasePath)} to reset local data.`
  }`;

/** Initializes a fresh metadata database or verifies that an existing one matches the current version. */
export const initializeSchema = (database: DatabaseSync, databasePath: string) =>
  inTransaction(database, () => {
    const versionRow = database.prepare("PRAGMA user_version").get();
    const version = readInteger(
      versionRow === undefined ? undefined : rowValue(versionRow, "user_version"),
      "user_version"
    );

    if (version === CURRENT_SCHEMA_VERSION) {
      return;
    }

    const existingObject = database
      .prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1")
      .get();

    if (version === 0 && existingObject === undefined) {
      database.exec(DOCUMENT_SCHEMA);
      database.exec(GENERATION_SCHEMA);
      database.exec(DOCUMENT_INDEX_SCHEMA);
      database.exec(SHARE_SCHEMA);
      database.exec(SHARE_INDEX_SCHEMA);
      database.exec(PIN_SCHEMA);
      database.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
      return;
    }

    throw new StorageSchemaError({
      path: databasePath,
      message: formatSchemaResetMessage(databasePath, version),
    });
  });
