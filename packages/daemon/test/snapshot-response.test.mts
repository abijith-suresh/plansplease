import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inventoryFromPayload,
  usageFromPayload,
  deletionFromPayload,
  retentionFromPayload,
} from "../dist/snapshot-response.js";

const row = {
  id: "a".repeat(21),
  createdAt: 1,
  lastAccessedAt: 2,
  expiresAt: 3,
  size: 4,
};
test("daemon snapshot clients validate bounded responses before exposing them", () => {
  assert.deepEqual(inventoryFromPayload({ snapshots: [row] }), { snapshots: [row] });
  for (const payload of [
    null,
    {},
    { snapshots: Array(101).fill(row) },
    { snapshots: [{ ...row, id: "bad" }] },
    { snapshots: [{ ...row, lastAccessedAt: 0 }] },
    { snapshots: [{ ...row, size: -1 }] },
    { snapshots: [], nextAfter: "bad" },
  ]) {
    assert.throws(() => inventoryFromPayload(payload));
  }
  const usage = {
    bytes: 4,
    documentCount: 1,
    quotaBytes: 1024 ** 3,
    retentionMilliseconds: 30 * 86400000,
  };
  assert.deepEqual(usageFromPayload(usage), usage);
  assert.throws(() => usageFromPayload({ ...usage, bytes: Infinity }));
  assert.throws(() => usageFromPayload({ ...usage, bytes: -1 }));
  const deleted = {
    id: row.id,
    status: "deleted",
    removedMetadata: true,
    removedFile: true,
    fileState: "absent",
    recovery: "none",
  };
  assert.deepEqual(deletionFromPayload(deleted), deleted);
  for (const payload of [
    { ...deleted, id: "bad" },
    { ...deleted, status: "ok" },
    { ...deleted, removedFile: 1 },
    { ...deleted, fileState: "maybe" },
    { ...deleted, recovery: "retry" },
    { ...deleted, message: { secret: "not rendered" } },
  ])
    assert.throws(() => deletionFromPayload(payload));
});

test("retention is explicit and invalid payloads fail closed", () => {
  assert.deepEqual(retentionFromPayload({ expiresAt: 3 }), { expiresAt: 3 });
  for (const retention of [{}, { expiresAt: null }, { expiresAt: -1 }])
    assert.throws(() => retentionFromPayload(retention));
});
