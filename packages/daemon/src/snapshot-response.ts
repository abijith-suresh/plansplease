import { isSnapshotName, validateDocumentId } from "@plansplease/core";
import type {
  SnapshotDeleteResult,
  SnapshotInventory,
  SnapshotRetention,
  SnapshotUsage,
} from "@plansplease/storage";

const record = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid daemon snapshot response.");
  return value as Record<string, unknown>;
};
const integer = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid daemon snapshot count.");
  return value;
};
const nullableInteger = (value: unknown): number | null => (value === null ? null : integer(value));
export const retentionFromPayload = (value: unknown): SnapshotRetention => {
  const row = record(value);
  return { expiresAt: nullableInteger(row["expiresAt"]) };
};
export const inventoryFromPayload = (value: unknown): SnapshotInventory => {
  const payload = record(value);
  if (!Array.isArray(payload["snapshots"]) || payload["snapshots"].length > 100)
    throw new Error("Invalid daemon inventory page.");
  return {
    snapshots: payload["snapshots"].map((value) => {
      const row = record(value);
      const createdAt = integer(row["createdAt"]);
      const lastAccessedAt = integer(row["lastAccessedAt"]);
      const retention = retentionFromPayload(row);
      if (
        lastAccessedAt < createdAt ||
        (retention.expiresAt !== null && retention.expiresAt < lastAccessedAt)
      )
        throw new Error("Invalid daemon snapshot times.");
      const name = row["name"];
      // An unnamed snapshot reports null; a daemon without names omits the field.
      if (name !== undefined && name !== null && !isSnapshotName(name))
        throw new Error("Invalid daemon snapshot name.");
      return {
        id: validateDocumentId(row["id"]),
        name: typeof name === "string" ? name : null,
        createdAt,
        lastAccessedAt,
        ...retention,
        size: integer(row["size"]),
      };
    }),
    ...(payload["nextAfter"] === undefined
      ? {}
      : { nextAfter: validateDocumentId(payload["nextAfter"]) }),
  };
};
export const usageFromPayload = (value: unknown): SnapshotUsage => {
  const row = record(value);
  return {
    bytes: integer(row["bytes"]),
    documentCount: integer(row["documentCount"]),
    capBytes: nullableInteger(row["capBytes"]),
    expiryDays: nullableInteger(row["expiryDays"]),
  };
};
export const deletionFromPayload = (value: unknown): SnapshotDeleteResult => {
  const row = record(value);
  const { status, removedMetadata, removedFile, fileState, recovery, message } = row;
  if (
    (status !== "deleted" &&
      status !== "not_found" &&
      status !== "stale" &&
      status !== "retained" &&
      status !== "partial") ||
    typeof removedMetadata !== "boolean" ||
    typeof removedFile !== "boolean" ||
    (fileState !== "absent" && fileState !== "retained" && fileState !== "unknown") ||
    (recovery !== "none" &&
      recovery !== "retry_selection" &&
      recovery !== "clean" &&
      recovery !== "inspect") ||
    (message !== undefined && typeof message !== "string")
  )
    throw new Error("Invalid daemon deletion response.");
  return {
    id: validateDocumentId(row["id"]),
    status,
    removedMetadata,
    removedFile,
    fileState,
    recovery,
    ...(message === undefined ? {} : { message }),
  };
};
