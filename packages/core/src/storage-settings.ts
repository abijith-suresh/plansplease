import { validateSkillPreference, type SkillPreference } from "./skill-preference.js";

/**
 * Optional local storage limits plus the agent-skill preference. Both limits
 * are off by default: snapshots stay until they are deleted. This module only
 * validates and formats; adapters own the settings file.
 */

export const STORAGE_SETTINGS_FILE_NAME = "settings.json";
/** Settings files are tiny; anything larger is refused before parsing. */
export const STORAGE_SETTINGS_MAX_FILE_BYTES = 4 * 1024;

/** Suggested values when a limit is first turned on. */
export const SUGGESTED_STORAGE_CAP_BYTES = 1024 ** 3;
export const SUGGESTED_EXPIRY_DAYS = 30;

const MIN_STORAGE_CAP_BYTES = 1;
const MAX_STORAGE_CAP_BYTES = Number.MAX_SAFE_INTEGER;
export const MIN_EXPIRY_DAYS = 1;
export const MAX_EXPIRY_DAYS = 3650;

export const DAY_MILLISECONDS = 24 * 60 * 60 * 1_000;

export type StorageSettings = Readonly<{
  /** Largest allowed sum of stored snapshot sizes, or null for no cap. */
  capBytes: number | null;
  /** Days since a snapshot was last opened before cleanup removes it, or null to keep it. */
  expiryDays: number | null;
  /** Recorded agent-skill install choice; absent until the user is asked or runs `plansplease skill`. */
  readonly skill?: SkillPreference;
}>;

export const DEFAULT_STORAGE_SETTINGS: StorageSettings = Object.freeze({
  capBytes: null,
  expiryDays: null,
});

export class InvalidStorageSettingsError extends Error {
  readonly _tag = "InvalidStorageSettingsError" as const;

  constructor(message: string) {
    super(message);
    this.name = "InvalidStorageSettingsError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const validateStorageCapBytes = (value: unknown): number => {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < MIN_STORAGE_CAP_BYTES ||
    value > MAX_STORAGE_CAP_BYTES
  ) {
    throw new InvalidStorageSettingsError("The size cap must be a whole number of bytes above 0.");
  }
  return value;
};

const validateExpiryDays = (value: unknown): number => {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < MIN_EXPIRY_DAYS ||
    value > MAX_EXPIRY_DAYS
  ) {
    throw new InvalidStorageSettingsError(
      `Expiry must be a whole number of days from ${MIN_EXPIRY_DAYS} to ${MAX_EXPIRY_DAYS}.`
    );
  }
  return value;
};

const SETTINGS_KEYS = ["capBytes", "expiryDays", "skill"] as const;

/**
 * Validates a decoded settings object. A missing limit key means that limit
 * is off; unknown keys and null limit values are refused so a typo never
 * silently disables a limit.
 */
const validateStorageSettings = (value: unknown): StorageSettings => {
  if (!isRecord(value)) {
    throw new InvalidStorageSettingsError("Settings must be a JSON object.");
  }
  const unknown = Object.keys(value).filter(
    (key) => !(SETTINGS_KEYS as readonly string[]).includes(key)
  );
  if (unknown.length > 0) {
    throw new InvalidStorageSettingsError(
      `Unknown setting${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. Expected only capBytes, expiryDays and skill.`
    );
  }
  let skill: SkillPreference | undefined;
  if (value["skill"] !== undefined) {
    try {
      skill = validateSkillPreference(value["skill"]);
    } catch (cause) {
      throw new InvalidStorageSettingsError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  return Object.freeze({
    capBytes: value["capBytes"] === undefined ? null : validateStorageCapBytes(value["capBytes"]),
    expiryDays: value["expiryDays"] === undefined ? null : validateExpiryDays(value["expiryDays"]),
    ...(skill === undefined ? {} : { skill }),
  });
};

export const parseStorageSettings = (text: string): StorageSettings => {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new InvalidStorageSettingsError("Settings are not valid JSON.");
  }
  return validateStorageSettings(decoded);
};

const validLimit = <A>(value: A | null, validate: (value: unknown) => number) =>
  value === null ? null : validate(value);

/** Stable file contents. Limits that are off and an absent skill preference are omitted. */
export const serializeStorageSettings = (settings: StorageSettings) => {
  const capBytes = validLimit(settings.capBytes, validateStorageCapBytes);
  const expiryDays = validLimit(settings.expiryDays, validateExpiryDays);
  const skill = settings.skill === undefined ? undefined : validateSkillPreference(settings.skill);
  return `${JSON.stringify(
    {
      ...(capBytes === null ? {} : { capBytes }),
      ...(expiryDays === null ? {} : { expiryDays }),
      ...(skill === undefined ? {} : { skill }),
    },
    null,
    2
  )}\n`;
};

/**
 * Applies a partial change. A limit set to null turns that limit off; a
 * missing key keeps it. The skill preference follows the same missing-key rule.
 */
export const mergeStorageSettings = (
  current: StorageSettings,
  change: Partial<StorageSettings>
): StorageSettings => {
  const skill =
    change.skill === undefined
      ? current.skill === undefined
        ? undefined
        : validateSkillPreference(current.skill)
      : validateSkillPreference(change.skill);
  return Object.freeze({
    capBytes: validLimit(
      change.capBytes === undefined ? current.capBytes : change.capBytes,
      validateStorageCapBytes
    ),
    expiryDays: validLimit(
      change.expiryDays === undefined ? current.expiryDays : change.expiryDays,
      validateExpiryDays
    ),
    ...(skill === undefined ? {} : { skill }),
  });
};

const SIZE_UNITS = [
  ["TiB", 1024 ** 4],
  ["GiB", 1024 ** 3],
  ["MiB", 1024 ** 2],
  ["KiB", 1024],
] as const;

/**
 * Parses a size such as "2GiB", "500 MiB", "1.5GiB" or a plain number of bytes.
 * Units are 1024-based and must be spelled KiB, MiB, GiB or TiB (any case).
 */
export const parseStorageSize = (text: string): number => {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(text);
  if (match === null) {
    throw new InvalidStorageSettingsError(
      `Invalid size "${text}". Use bytes or a size such as 500MiB or 2GiB.`
    );
  }
  const [, amount = "", unitText = ""] = match;
  const unit = unitText.toLowerCase();
  const multiplier =
    unit === "" || unit === "b" ? 1 : SIZE_UNITS.find(([name]) => name.toLowerCase() === unit)?.[1];
  if (multiplier === undefined) {
    throw new InvalidStorageSettingsError(
      `Unknown size unit "${unitText}". Use B, KiB, MiB, GiB or TiB.`
    );
  }
  const bytes = Number(amount) * multiplier;
  if (!Number.isFinite(bytes) || !Number.isInteger(bytes)) {
    throw new InvalidStorageSettingsError(
      `Invalid size "${text}". It must come to a whole number of bytes.`
    );
  }
  return validateStorageCapBytes(bytes);
};

/** Parses a day count such as "30" or "30d". */
export const parseExpiryDays = (text: string): number => {
  const match = /^\s*(\d+)\s*d?\s*$/i.exec(text);
  if (match === null) {
    throw new InvalidStorageSettingsError(`Invalid number of days "${text}". Use a value like 30.`);
  }
  return validateExpiryDays(Number(match[1]));
};

const sizeNumber = (value: number) =>
  Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);

/** Formats bytes with the largest 1024-based unit that keeps the value at 1 or more. */
export const formatStorageSize = (bytes: number) => {
  for (const [name, size] of SIZE_UNITS) {
    if (bytes >= size) return `${sizeNumber(bytes / size)} ${name}`;
  }
  return bytes === 1 ? "1 byte" : `${bytes} bytes`;
};
