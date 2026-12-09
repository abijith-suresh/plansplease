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
  // A daemon that predates names omits the field; clients report null.
  assert.deepEqual(inventoryFromPayload({ snapshots: [row] }), {
    snapshots: [{ ...row, name: null }],
  });
  // Expiry off reports null.
  assert.deepEqual(inventoryFromPayload({ snapshots: [{ ...row, expiresAt: null }] }), {
    snapshots: [{ ...row, expiresAt: null, name: null }],
  });
  const named = { ...row, name: "Typescript v6 vs v7 comparison" };
  assert.deepEqual(inventoryFromPayload({ snapshots: [named] }), { snapshots: [named] });
  assert.deepEqual(inventoryFromPayload({ snapshots: [{ ...row, name: null }] }), {
    snapshots: [{ ...row, name: null }],
  });
  for (const payload of [
    null,
    {},
    { snapshots: Array(101).fill(row) },
    { snapshots: [{ ...row, id: "bad" }] },
    { snapshots: [{ ...row, lastAccessedAt: 0 }] },
    { snapshots: [{ ...row, size: -1 }] },
    { snapshots: [{ ...row, name: "" }] },
    { snapshots: [{ ...row, name: " padded " }] },
    { snapshots: [{ ...row, name: 7 }] },
    { snapshots: [], nextAfter: "bad" },
  ]) {
    assert.throws(() => inventoryFromPayload(payload));
  }
  const usage = { bytes: 4, documentCount: 1, capBytes: 1024 ** 3, expiryDays: 30 };
  assert.deepEqual(usageFromPayload(usage), usage);
  const unlimited = { bytes: 4, documentCount: 1, capBytes: null, expiryDays: null };
  assert.deepEqual(usageFromPayload(unlimited), unlimited);
  assert.throws(() => usageFromPayload({ bytes: 4, documentCount: 1 }));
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
  assert.deepEqual(retentionFromPayload({ expiresAt: null }), { expiresAt: null });
  for (const retention of [{}, { expiresAt: "soon" }, { expiresAt: -1 }])
    assert.throws(() => retentionFromPayload(retention));
});
