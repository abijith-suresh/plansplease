import { lstatSync, opendirSync, type Stats } from "node:fs";
import { basename, join } from "node:path";
import { ERRORS, LIMITS, PlanspleaseError } from "../protocol.ts";
import { readBytes } from "../shared/files.ts";

const hidden = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029\uFEFF]/gu;
const extension = /\.html?$/i;

function snapshotName(path: string, folder: boolean, explicit?: string) {
  if (explicit !== undefined) {
    const text = explicit.replace(/[\t\r\n]/g, " ");
    const name = text.trim().replace(/\s+/gu, " ");
    if (text.match(hidden) || !name || Array.from(name).length > LIMITS.nameLength)
      throw new PlanspleaseError("NameInvalid");
    return name;
  }
  const segment = basename(path);
  const stem = folder ? segment : segment.replace(extension, "");
  const clean = (value: string) =>
    value
      .replace(hidden, " ")
      .replace(/[-_\s]+/gu, " ")
      .trim();
  const name = clean(stem) || clean(segment) || "Untitled";
  const title = name.replace(/^./u, (letter) => letter.toLocaleUpperCase("en-US"));
  return Array.from(title).slice(0, LIMITS.nameLength).join("").trimEnd();
}

export function source(root: string, database: Stats, explicit?: string) {
  const files = new Map<string, Buffer>();
  let bytes = 0;
  let current = root;
  function visit(path: string, relative: string) {
    current = path;
    const info = lstatSync(path);
    if (info.isDirectory()) {
      const dir = opendirSync(path);
      try {
        for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
          visit(join(path, entry.name), relative ? `${relative}/${entry.name}` : entry.name);
          current = path;
        }
      } finally {
        dir.closeSync();
      }
      return true;
    }
    // On Unix even closing a second descriptor for the database drops SQLite's process lock.
    if (
      (info.dev === database.dev && info.ino === database.ino) ||
      !info.isFile() ||
      (!relative && !extension.test(path)) ||
      relative.includes("\\")
    )
      throw new PlanspleaseError("SourceUnsupported");
    if (files.size >= LIMITS.files) throw new PlanspleaseError("SourceTooLarge");
    const body = readBytes(path, LIMITS.snapshotBytes - bytes);
    files.set(relative || "index.html", body);
    bytes += body.length;
    return false;
  }
  try {
    const folder = visit(root, "");
    if (!files.has("index.html")) throw new PlanspleaseError("SourceUnsupported");
    return { name: snapshotName(root, folder, explicit), folder, files, bytes };
  } catch (error) {
    const code =
      error instanceof PlanspleaseError
        ? error.code
        : (error as NodeJS.ErrnoException).code === "ENOENT"
          ? "SourceNotFound"
          : "SourceUnreadable";
    throw new PlanspleaseError(code, `${ERRORS[code]} ${JSON.stringify(current)}`);
  }
}
