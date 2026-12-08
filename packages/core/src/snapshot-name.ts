import { cloudDocumentTitleMaxLength } from "./cloud-policy.js";
import { SUPPORTED_SOURCE_EXTENSIONS } from "./source-validation.js";

/** Local names share the cloud title bound so one name fits both destinations. */
export const SNAPSHOT_NAME_MAX_LENGTH = cloudDocumentTitleMaxLength;

export type SnapshotSourceKind = "file" | "folder";

export class InvalidSnapshotNameError extends Error {
  readonly _tag = "InvalidSnapshotNameError" as const;
  readonly code = "INVALID_SNAPSHOT_NAME" as const;
  readonly value: unknown;

  constructor(value: unknown, reason: string) {
    super(`Snapshot name ${reason}.`);
    this.name = "InvalidSnapshotNameError";
    this.value = value;
  }
}

// Control, bidirectional-override and line-separator characters would make a
// name render differently than it reads. Emoji joiners stay allowed.
const HIDDEN_CHARACTER_CLASS = String.raw`[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029\uFEFF]`;
const HIDDEN_CHARACTER = new RegExp(HIDDEN_CHARACTER_CLASS, "u");
const HIDDEN_CHARACTERS = new RegExp(HIDDEN_CHARACTER_CLASS, "gu");

const truncate = (value: string) => {
  const characters = Array.from(value);
  return characters.length <= SNAPSHOT_NAME_MAX_LENGTH
    ? value
    : characters.slice(0, SNAPSHOT_NAME_MAX_LENGTH).join("").trimEnd();
};

/**
 * Validates an explicit name. Surrounding whitespace is trimmed and internal
 * runs of whitespace collapse to one space, so names display on one line.
 */
export const normalizeSnapshotName = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new InvalidSnapshotNameError(value, "must be text");
  }
  if (HIDDEN_CHARACTER.test(value.replace(/[\t\n\r]/g, " "))) {
    throw new InvalidSnapshotNameError(value, "must not contain control characters");
  }
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length === 0) {
    throw new InvalidSnapshotNameError(value, "must not be empty");
  }
  if (Array.from(normalized).length > SNAPSHOT_NAME_MAX_LENGTH) {
    throw new InvalidSnapshotNameError(
      value,
      `must be at most ${SNAPSHOT_NAME_MAX_LENGTH} characters`
    );
  }
  return normalized;
};

/** Returns true when a stored or received name is already in normalized form. */
export const isSnapshotName = (value: unknown): value is string => {
  try {
    return normalizeSnapshotName(value) === value;
  } catch {
    return false;
  }
};

const finalSegment = (path: string) => {
  const segments = path.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return segments.at(-1) ?? "";
};

const stripSourceExtension = (fileName: string) => {
  const lower = fileName.toLowerCase();
  const extension = SUPPORTED_SOURCE_EXTENSIONS.find((candidate) => lower.endsWith(candidate));
  return extension === undefined ? fileName : fileName.slice(0, -extension.length);
};

/**
 * Turns a file or folder stem into a readable name: separators become spaces
 * and only the first letter is capitalized, so version tokens such as "v6" keep
 * their case. `typescript-v6-vs-v7-comparison` becomes "Typescript v6 vs v7 comparison".
 */
export const prettifySnapshotName = (stem: string): string | undefined => {
  const spaced = stem
    .replace(HIDDEN_CHARACTERS, " ")
    .replace(/[-_\s]+/gu, " ")
    .trim();
  if (spaced.length === 0) return undefined;
  const [first = "", ...rest] = Array.from(spaced);
  return truncate(`${first.toLocaleUpperCase("en-US")}${rest.join("")}`);
};

/**
 * Derives the default name from the published path. A file uses its own name
 * without the HTML extension; a page folder, whose entry is index.html, uses
 * the folder name. Callers pass an absolute path so `.` resolves to a folder.
 */
export const defaultSnapshotName = (
  sourcePath: string,
  kind: SnapshotSourceKind
): string | undefined => {
  const segment = finalSegment(sourcePath);
  const stem = kind === "file" ? stripSourceExtension(segment) : segment;
  return prettifySnapshotName(stem) ?? prettifySnapshotName(segment);
};
