import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  readStorageSettings,
  StorageSettingsError,
  storageSettingsPath,
  updateStorageSettings,
  writeStorageSettings,
} from "../dist/index.js";

const withDirectory = async (callback: (directory: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "plansplease-settings-"));
  try {
    await callback(join(directory, "data"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

test("a missing settings file means both limits are off", () =>
  withDirectory(async (directory) => {
    assert.deepEqual(await readStorageSettings(directory), { capBytes: null, expiryDays: null });
  }));

test("writes atomically, round-trips and leaves no temporary files", () =>
  withDirectory(async (directory) => {
    await writeStorageSettings(directory, { capBytes: 2048, expiryDays: 30 });
    assert.deepEqual(await readStorageSettings(directory), { capBytes: 2048, expiryDays: 30 });
    assert.deepEqual(await readdir(directory), ["settings.json"]);
    assert.equal(
      await readFile(storageSettingsPath(directory), "utf8"),
      '{\n  "capBytes": 2048,\n  "expiryDays": 30\n}\n'
    );
  }));

test("a partial update keeps the other limit and null turns one off", () =>
  withDirectory(async (directory) => {
    await updateStorageSettings(directory, { capBytes: 4096 });
    await updateStorageSettings(directory, { expiryDays: 7 });
    assert.deepEqual(await readStorageSettings(directory), { capBytes: 4096, expiryDays: 7 });
    assert.deepEqual(await updateStorageSettings(directory, { capBytes: null }), {
      capBytes: null,
      expiryDays: 7,
    });
    await assert.rejects(updateStorageSettings(directory, { expiryDays: 0 }), StorageSettingsError);
    assert.deepEqual(await readStorageSettings(directory), { capBytes: null, expiryDays: 7 });
  }));

test("an invalid file is an error that names the file, never a silent default", () =>
  withDirectory(async (directory) => {
    await writeStorageSettings(directory, { capBytes: null, expiryDays: null });
    for (const text of ["not json", '{"capBytes": 0}', '{"unknown": 1}', "x".repeat(5000)]) {
      await writeFile(storageSettingsPath(directory), text);
      await assert.rejects(
        readStorageSettings(directory),
        (error) =>
          error instanceof StorageSettingsError &&
          error.message.includes(storageSettingsPath(directory))
      );
      await assert.rejects(updateStorageSettings(directory, { capBytes: 1 }), StorageSettingsError);
    }
  }));
