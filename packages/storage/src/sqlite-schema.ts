import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { SNAPSHOT_NAME_MAX_LENGTH } from "@plansplease/core";
import { StorageSchemaError } from "./metadata-contracts.js";
import { inTransaction, readInteger, rowValue } from "./sqlite-primitives.js";

export const CURRENT_SCHEMA_VERSION = 5;

/**
 * The one store shape that upgrades in place. Version 5 only adds the nullable
 * display-name column, so a version 4 store keeps its snapshots. Every other
 * version still requires a reset.
 */
const ADDITIVE_UPGRADE_FROM_VERSION = 4;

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
// Added with ALTER TABLE in both paths so fresh and upgraded stores match.
const DOCUMENT_NAME_COLUMN = `
  ALTER TABLE documents ADD COLUMN name TEXT
    CHECK (name IS NULL OR (
      typeof(name) = 'text'
      AND length(trim(name)) > 0
      AND length(name) <= ${SNAPSHOT_NAME_MAX_LENGTH}
    ))
`;
const GENERATION_SCHEMA = `
  CREATE TABLE ${GENERATION_TABLE_NAME} (
    id TEXT PRIMARY KEY NOT NULL
      CHECK (typeof(id) = 'text' AND length(trim(id)) > 0),
    generation TEXT NOT NULL
      CHECK (typeof(generation) = 'text' AND length(generation) > 0)
  ) STRICT
`;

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
      database.exec(DOCUMENT_NAME_COLUMN);
      database.exec(GENERATION_SCHEMA);
      database.exec(DOCUMENT_INDEX_SCHEMA);
      database.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
      return;
    }

    if (version === ADDITIVE_UPGRADE_FROM_VERSION) {
      try {
        database.exec(DOCUMENT_NAME_COLUMN);
      } catch (cause) {
        // A store labelled 4 without the version 4 tables cannot be upgraded.
        throw new StorageSchemaError({
          path: databasePath,
          cause,
          message: formatSchemaResetMessage(databasePath, version),
        });
      }
      database.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
      return;
    }

    throw new StorageSchemaError({
      path: databasePath,
      message: formatSchemaResetMessage(databasePath, version),
    });
  });
