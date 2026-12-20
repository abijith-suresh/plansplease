import { appendFileSync, lstatSync, rmSync } from "node:fs";
import { runtime } from "../shared/runtime.ts";

/** Nobody sees the daemon's output, so its unexpected errors go to a small private file. */
export function report(error: unknown) {
  const { log } = runtime();
  try {
    if ((lstatSync(log, { throwIfNoEntry: false })?.size ?? 0) > 65536) rmSync(log);
    const text = error instanceof Error ? error.stack : String(error);
    appendFileSync(log, `${new Date().toISOString()} ${text}\n`);
  } catch {}
}
