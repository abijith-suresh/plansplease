import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type DaemonRecord, PlanspleaseError } from "../protocol.ts";
import { privateMode, readBytes } from "./files.ts";

declare const PLANSPLEASE_VERSION: string;
declare const PLANSPLEASE_BUILD: string;
export const version = PLANSPLEASE_VERSION;
export const build = PLANSPLEASE_BUILD;
export const serverFile = fileURLToPath(new URL("./daemon.js", import.meta.url));

export function runtime() {
  const { PLANSPLEASE_HOME, LOCALAPPDATA, XDG_DATA_HOME } = process.env;
  const base =
    process.platform === "win32"
      ? LOCALAPPDATA && isAbsolute(LOCALAPPDATA)
        ? LOCALAPPDATA
        : join(homedir(), "AppData", "Local")
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : XDG_DATA_HOME && isAbsolute(XDG_DATA_HOME)
          ? XDG_DATA_HOME
          : join(homedir(), ".local", "share");
  const home = PLANSPLEASE_HOME ?? join(base, "plansplease");
  if (!isAbsolute(home))
    throw new PlanspleaseError("InputInvalid", "PLANSPLEASE_HOME must be an absolute path.");
  const dir = join(home, "run");
  return {
    home,
    dir,
    record: join(dir, "daemon.json"),
  };
}
export type Runtime = ReturnType<typeof runtime>;

export function socketPath(dir: string, instance: string) {
  if (process.platform === "win32") return `\\\\.\\pipe\\plansplease-${instance}`;
  const path = join(dir, "socket");
  if (Buffer.byteLength(path) < 100) return path;
  // All callers must agree even when their TMPDIR differs.
  const hash = process.getBuiltinModule("node:crypto").hash("sha256", dir).slice(0, 20);
  return `/tmp/plansplease-${process.getuid?.()}-${hash}/socket`;
}

export function readRecord({ dir, record }: Runtime): DaemonRecord | undefined {
  try {
    const info = lstatSync(dir);
    if (!info.isDirectory() || !privateMode(info)) return;
    const state: DaemonRecord = JSON.parse(readBytes(record, 4096, true).toString());
    if (
      !state ||
      !/^[a-f0-9-]{36}$/.test(state.instance) ||
      state.endpoint !== socketPath(realpathSync.native(dir), state.instance) ||
      !/^[a-f0-9]{64}$/.test(state.token)
    )
      return;
    if (process.platform !== "win32") {
      const socket = lstatSync(state.endpoint);
      if (!socket.isSocket() || !privateMode(socket)) return;
    }
    return state;
  } catch {
    // Missing or damaged. Windows also denies access during deletion.
    return;
  }
}

// Parse the raw target before URL normalization can hide a traversal attempt.
export function reference(target: string) {
  const match = /^([\w-]{21})(?:\/(.*))?$/.exec(target);
  if (!match?.[1]) throw new PlanspleaseError("InputInvalid");
  const id = match[1];
  if (!match[2]) return { id };
  const path = match[2]
    .split("/")
    .map((segment) => {
      let part: string;
      try {
        part = decodeURIComponent(segment);
      } catch {
        throw new PlanspleaseError("InputInvalid");
      }
      if (!part || part === "." || part === ".." || /[\\/\0]/.test(part))
        throw new PlanspleaseError("InputInvalid");
      return part;
    })
    .join("/");
  return { id, path };
}
