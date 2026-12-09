import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  DEFAULT_STORAGE_SETTINGS,
  mergeStorageSettings,
  parseStorageSettings,
  serializeStorageSettings,
  STORAGE_SETTINGS_FILE_NAME,
  STORAGE_SETTINGS_MAX_FILE_BYTES,
  type StorageSettings,
} from "@plansplease/core";
import { Data } from "effect";

export class StorageSettingsError extends Data.TaggedError("StorageSettingsError")<{
  readonly path: string;
  readonly cause?: unknown;
  readonly message: string;
}> {}

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const isMissing = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";

export const storageSettingsPath = (appDataDir: string) => {
  if (!isAbsolute(appDataDir)) {
    throw new StorageSettingsError({
      path: appDataDir,
      message: "The plansplease app-data directory must be an absolute path.",
    });
  }
  return join(appDataDir, STORAGE_SETTINGS_FILE_NAME);
};

/**
 * Reads the optional storage limits. A missing file means both limits are off.
 * An unreadable or invalid file is an error, never a silent default.
 */
export const readStorageSettings = async (appDataDir: string): Promise<StorageSettings> => {
  const path = storageSettingsPath(appDataDir);
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("it is not a regular file");
    if (info.size > STORAGE_SETTINGS_MAX_FILE_BYTES)
      throw new Error(`it is larger than ${STORAGE_SETTINGS_MAX_FILE_BYTES} bytes`);
    text = await readFile(path, "utf8");
  } catch (cause) {
    if (isMissing(cause)) return DEFAULT_STORAGE_SETTINGS;
    throw new StorageSettingsError({
      path,
      cause,
      message: `Could not read settings at ${path}: ${describe(cause)}.`,
    });
  }
  try {
    return parseStorageSettings(text);
  } catch (cause) {
    throw new StorageSettingsError({
      path,
      cause,
      message: `Settings at ${path} are invalid: ${describe(cause)} Fix the file, or delete it to turn both limits off.`,
    });
  }
};

const syncDirectory = async (directory: string) => {
  // Windows has no directory fsync in Node. POSIX failures are not fatal: the
  // rename already replaced the file atomically for every reader.
  if (process.platform === "win32") return;
  try {
    const handle = await open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Directory sync is best effort; see above.
  }
};

/** Replaces the settings file atomically: readers see the old or the new file, never a partial one. */
export const writeStorageSettings = async (
  appDataDir: string,
  settings: StorageSettings
): Promise<StorageSettings> => {
  const path = storageSettingsPath(appDataDir);
  let contents: string;
  try {
    contents = serializeStorageSettings(settings);
  } catch (cause) {
    throw new StorageSettingsError({ path, cause, message: describe(cause) });
  }
  const temporary = join(
    appDataDir,
    `.${STORAGE_SETTINGS_FILE_NAME}.${randomBytes(6).toString("hex")}.tmp`
  );
  try {
    await mkdir(appDataDir, { recursive: true, mode: 0o700 });
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(contents, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
    await syncDirectory(appDataDir);
  } catch (cause) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new StorageSettingsError({
      path,
      cause,
      message: `Could not save settings at ${path}: ${describe(cause)}.`,
    });
  }
  return parseStorageSettings(contents);
};

/** Reads, applies a partial change and writes. A key set to null turns that limit off. */
export const updateStorageSettings = async (
  appDataDir: string,
  change: Partial<StorageSettings>
): Promise<StorageSettings> => {
  const current = await readStorageSettings(appDataDir);
  let next: StorageSettings;
  try {
    next = mergeStorageSettings(current, change);
  } catch (cause) {
    throw new StorageSettingsError({
      path: storageSettingsPath(appDataDir),
      cause,
      message: describe(cause),
    });
  }
  return writeStorageSettings(appDataDir, next);
};
