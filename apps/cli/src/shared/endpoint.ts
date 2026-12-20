import { join } from "node:path";

/** Where a daemon with this `run` folder listens for commands. */
export function socketPath(dir: string, instance: string) {
  if (process.platform === "win32") return `\\\\.\\pipe\\plansplease-${instance}`;
  const path = join(dir, "socket");
  if (Buffer.byteLength(path) < 100) return path;
  // All callers must agree even when their TMPDIR differs.
  const hash = process.getBuiltinModule("node:crypto").hash("sha256", dir).slice(0, 20);
  return `/tmp/plansplease-${process.getuid?.()}-${hash}/socket`;
}
