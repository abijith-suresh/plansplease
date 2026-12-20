import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type DaemonRecord, PlanspleaseError } from "../protocol.ts";
import { socketPath } from "./endpoint.ts";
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
  const home = resolve(PLANSPLEASE_HOME ?? join(base, "plansplease"));
  if (PLANSPLEASE_HOME !== undefined && !isAbsolute(PLANSPLEASE_HOME))
    throw new PlanspleaseError("InputInvalid", "PLANSPLEASE_HOME must be an absolute path.");
  const dir = join(home, "run");
  return {
    home,
    dir,
    record: join(dir, "daemon.json"),
    log: join(dir, "daemon.log"),
  };
}
export function alive(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

export type Runtime = ReturnType<typeof runtime>;

export function readRecord({ dir, record }: Runtime) {
  try {
    const info = lstatSync(dir);
    if (!info.isDirectory() || !privateMode(info)) return;
    const state: DaemonRecord = JSON.parse(readBytes(record, 4096, true).toString());
    if (!state || !/^[a-f0-9-]{36}$/.test(state.instance) || !/^[a-f0-9]{64}$/.test(state.token))
      return;
    // Found from where the folder is now, so a moved home still reaches its daemon.
    const endpoint = socketPath(realpathSync.native(dir), state.instance);
    if (process.platform !== "win32") {
      const socket = lstatSync(endpoint);
      if (!socket.isSocket() || !privateMode(socket)) return;
    }
    return { ...state, endpoint };
  } catch {
    // Missing or damaged. Windows also denies access during deletion.
    return;
  }
}
