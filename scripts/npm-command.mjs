import { execFileSync, spawn } from "node:child_process";
import { isAbsolute } from "node:path";

/** Resolve `node` and `npm` commands without a shell, using npm's JS entry point when invoked via npm. */
export function resolveCommand(command, args) {
  if (command === "node") return [process.execPath, args];
  if (command === "npm") {
    const entry = process.env.npm_execpath;
    if (entry && isAbsolute(entry) && /\.(?:c?js|mjs)$/i.test(entry)) {
      return [process.execPath, [entry, ...args]];
    }
    if (process.platform === "win32") {
      throw new Error(
        "Run this check through npm so npm_execpath identifies its JavaScript entry point."
      );
    }
  }
  return [command, args];
}

/** npm supplies its JavaScript entry point to scripts; invoke it without a shell. */
export function runNpm(args, options = {}) {
  const [, spawnArgs] = resolveCommand("npm", args);
  if (spawnArgs === args && process.platform !== "win32" && !process.env.npm_execpath) {
    throw new Error(
      "Run this check through npm so npm_execpath identifies its JavaScript entry point."
    );
  }
  return execFileSync(process.execPath, spawnArgs, { ...options, shell: false });
}

/** Spawn a command synchronously-style, forwarding stdio and resolving with its exit code. */
export function spawnCommand(command, args, options = {}) {
  const [executable, spawnArgs] = resolveCommand(command, args);
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(executable, spawnArgs, {
      stdio: "inherit",
      ...options,
      shell: false,
    });
    child.once("error", rejectPromise);
    child.once("exit", (code, signal) => {
      if (code !== null) {
        resolvePromise(code);
        return;
      }
      resolvePromise(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1);
    });
  });
}
