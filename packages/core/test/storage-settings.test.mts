import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_STORAGE_SETTINGS,
  formatStorageSize,
  InvalidStorageSettingsError,
  mergeStorageSettings,
  parseExpiryDays,
  parseStorageSettings,
  parseStorageSize,
  serializeStorageSettings,
} from "../dist/index.js";

test("both limits are off by default and a missing key means off", () => {
  assert.deepEqual(DEFAULT_STORAGE_SETTINGS, { capBytes: null, expiryDays: null });
  assert.deepEqual(parseStorageSettings("{}"), DEFAULT_STORAGE_SETTINGS);
  assert.deepEqual(parseStorageSettings('{"capBytes": 2048}'), {
    capBytes: 2048,
    expiryDays: null,
  });
  assert.deepEqual(parseStorageSettings('{"expiryDays": 30}'), {
    capBytes: null,
    expiryDays: 30,
  });
});

test("settings files are validated strictly", () => {
  for (const text of [
    "",
    "[]",
    "null",
    '{"capBytes": null}',
    '{"capBytes": 0}',
    '{"capBytes": 1.5}',
    '{"capBytes": "1GiB"}',
    '{"expiryDays": 0}',
    '{"expiryDays": 3651}',
    '{"expiryDays": 7.5}',
    '{"cap": 1}',
    '{"capBytes": 1, "extra": true}',
  ]) {
    assert.throws(() => parseStorageSettings(text), InvalidStorageSettingsError, text);
  }
  assert.throws(() => parseStorageSettings('{"cap": 1}'), /Unknown setting: cap/);
});

test("serialization omits limits that are off and round-trips", () => {
  assert.equal(serializeStorageSettings(DEFAULT_STORAGE_SETTINGS), "{}\n");
  const settings = { capBytes: 1024 ** 3, expiryDays: 30 };
  assert.deepEqual(parseStorageSettings(serializeStorageSettings(settings)), settings);
  assert.throws(() => serializeStorageSettings({ capBytes: -1, expiryDays: null }));
});

test("the skill preference round-trips beside the limits and survives partial changes", () => {
  const skill = {
    choice: "installed" as const,
    version: "0.2.0",
    at: "2026-12-15T00:00:00.000Z",
  };
  assert.deepEqual(parseStorageSettings(JSON.stringify({ skill })), {
    capBytes: null,
    expiryDays: null,
    skill,
  });
  assert.deepEqual(
    parseStorageSettings(serializeStorageSettings({ capBytes: null, expiryDays: null, skill })),
    {
      capBytes: null,
      expiryDays: null,
      skill,
    }
  );
  assert.equal(
    serializeStorageSettings({ capBytes: null, expiryDays: null, skill }),
    '{\n  "skill": {\n    "choice": "installed",\n    "version": "0.2.0",\n    "at": "2026-12-15T00:00:00.000Z"\n  }\n}\n'
  );
  const current = { capBytes: 4096, expiryDays: null, skill };
  assert.deepEqual(mergeStorageSettings(current, { capBytes: null }), {
    capBytes: null,
    expiryDays: null,
    skill,
  });
  const declined = {
    choice: "declined" as const,
    version: "0.2.0",
    at: "2026-12-15T00:00:00.000Z",
  };
  assert.deepEqual(mergeStorageSettings(current, { skill: declined }), {
    capBytes: 4096,
    expiryDays: null,
    skill: declined,
  });
  for (const text of [
    '{"skill": "installed"}',
    '{"skill": {"choice": "maybe"}}',
    '{"skill": {"choice": "installed", "version": 3}}',
    '{"skill": {"choice": "installed", "at": "not a date"}}',
    '{"skill": {"choice": "installed", "extra": true}}',
    '{"skill": null}',
  ]) {
    assert.throws(() => parseStorageSettings(text), InvalidStorageSettingsError, text);
  }
});

test("a partial change keeps other limits, and null turns a limit off", () => {
  const current = { capBytes: 4096, expiryDays: 7 };
  assert.deepEqual(mergeStorageSettings(current, { expiryDays: null }), {
    capBytes: 4096,
    expiryDays: null,
  });
  assert.deepEqual(mergeStorageSettings(current, { capBytes: 10 }), {
    capBytes: 10,
    expiryDays: 7,
  });
  assert.throws(() => mergeStorageSettings(current, { expiryDays: 0 }));
});

test("sizes use 1024-based units and refuse ambiguous ones", () => {
  assert.equal(parseStorageSize("100"), 100);
  assert.equal(parseStorageSize("100B"), 100);
  assert.equal(parseStorageSize("2GiB"), 2 * 1024 ** 3);
  assert.equal(parseStorageSize("500 mib"), 500 * 1024 ** 2);
  assert.equal(parseStorageSize("1.5GiB"), 1.5 * 1024 ** 3);
  for (const text of ["", "0", "-1", "2GB", "2 G", "0.1KiB", "abc", "1e3"]) {
    assert.throws(() => parseStorageSize(text), InvalidStorageSettingsError, text);
  }
  assert.equal(formatStorageSize(1), "1 byte");
  assert.equal(formatStorageSize(100), "100 bytes");
  assert.equal(formatStorageSize(1536), "1.5 KiB");
  assert.equal(formatStorageSize(2 * 1024 ** 3), "2 GiB");
});

test("expiry takes whole days", () => {
  assert.equal(parseExpiryDays("30"), 30);
  assert.equal(parseExpiryDays("7d"), 7);
  for (const text of ["0", "3651", "1.5", "-3", "week"]) {
    assert.throws(() => parseExpiryDays(text), InvalidStorageSettingsError, text);
  }
});
