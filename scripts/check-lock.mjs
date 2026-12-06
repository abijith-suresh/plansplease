import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const POLL_MS = 1000;
const MISSING_PID_GRACE_MS = 2000;
const STALE_TAKEOVER_GRACE_MS = 5000;

export function isTruthyEnv(value) {
  return Boolean(value && value !== "0" && value.toLowerCase() !== "false");
}

function defaultLockDir() {
  const user = process.getuid?.() ?? userInfo().username.replace(/[^a-zA-Z0-9._-]/g, "_");
  return join(tmpdir(), `plansplease-check-lock-${user}`);
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function readLockPid(lockDir) {
  try {
    const pid = Number(readFileSync(join(lockDir, "pid"), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff ? pid : undefined;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function directoryAge(path) {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

function isStale(lockDir, pid) {
  if (pid !== undefined) return !isProcessAlive(pid);
  const age = directoryAge(lockDir);
  return age !== undefined && age >= MISSING_PID_GRACE_MS;
}

function removeStaleLock(lockDir) {
  // Serialize stale removal and check the owner again before deleting.
  const takeoverDir = `${lockDir}.takeover`;
  try {
    mkdirSync(takeoverDir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const age = directoryAge(takeoverDir);
    if (age !== undefined && age >= STALE_TAKEOVER_GRACE_MS) {
      rmSync(takeoverDir, { force: true, recursive: true });
    }
    return false;
  }
  try {
    if (!isStale(lockDir, readLockPid(lockDir))) return false;
    rmSync(lockDir, { force: true, recursive: true });
    return true;
  } finally {
    rmSync(takeoverDir, { force: true, recursive: true });
  }
}

async function acquireLock(lockDir, signal) {
  let announced = false;
  while (true) {
    signal.throwIfAborted();
    try {
      mkdirSync(lockDir, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const pid = readLockPid(lockDir);
      if (pid === undefined) {
        const age = directoryAge(lockDir);
        if (age === undefined) continue;
        if (age < 200) {
          await setTimeout(Math.min(POLL_MS, 50), undefined, { signal });
          continue;
        }
      }
      if (isStale(lockDir, pid) && removeStaleLock(lockDir)) continue;
      if (!announced) {
        announced = true;
        const owner = pid === undefined ? "" : ` held by pid ${pid}`;
        process.stderr.write(`Waiting for local check lock${owner} (${lockDir})...\n`);
      }
      await setTimeout(POLL_MS, undefined, { signal });
      continue;
    }

    try {
      writeFileSync(join(lockDir, "pid"), `${process.pid}\n`);
    } catch (error) {
      rmSync(lockDir, { force: true, recursive: true });
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      try {
        if (readLockPid(lockDir) === process.pid) {
          rmSync(lockDir, { force: true, recursive: true });
        }
      } catch {}
    };
  }
}

function onInterrupt(handler) {
  const onSigint = () => handler("SIGINT");
  const onSigterm = () => handler("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  return () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  };
}

function signalExitCode(signal) {
  if (signal === "SIGINT") return 130;
  if (signal === "SIGTERM") return 143;
  return 1;
}

function resolveCommand(command, args) {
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

function runChild(executable, args, env, locked = false) {
  // Signal the npm command and its shell descendants together on POSIX.
  const detached = locked && process.platform !== "win32";
  const child = spawn(executable, args, { stdio: "inherit", env, detached });
  let interrupted;
  const unsubscribe = onInterrupt((signal) => {
    interrupted ??= signal;
    if (!child.pid) return;
    try {
      if (detached) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  });
  return new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      resolvePromise(interrupted ? signalExitCode(interrupted) : (code ?? signalExitCode(signal)))
    );
  }).finally(unsubscribe);
}

export function execOrRun(executable, args) {
  if (
    process.platform !== "win32" &&
    isAbsolute(executable) &&
    existsSync(executable) &&
    typeof process.execve === "function"
  ) {
    process.execve(executable, [executable, ...args], process.env);
  }
  return runChild(executable, args, process.env);
}

async function runWithLock(command, args) {
  const [executable, spawnArgs] = resolveCommand(command, args);
  if (
    isTruthyEnv(process.env.CI) ||
    isTruthyEnv(process.env.PLANSPLEASE_NO_TEST_LOCK) ||
    isTruthyEnv(process.env.PLANSPLEASE_CHECK_LOCK_HELD)
  ) {
    return execOrRun(executable, spawnArgs);
  }

  const controller = new AbortController();
  const unsubscribe = onInterrupt((signal) => controller.abort(signal));
  let release;
  try {
    release = await acquireLock(defaultLockDir(), controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return signalExitCode(controller.signal.reason);
    throw error;
  } finally {
    unsubscribe();
  }

  process.on("exit", release);
  try {
    return await runChild(
      executable,
      spawnArgs,
      {
        ...process.env,
        PLANSPLEASE_CHECK_LOCK_HELD: "1",
      },
      true
    );
  } finally {
    release();
    process.off("exit", release);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(process.argv[2] === "--" ? 3 : 2);
  if (!command) {
    process.stderr.write("Usage: node scripts/check-lock.mjs [--] <command> [args...]\n");
    process.exitCode = 2;
  } else {
    process.exitCode = await runWithLock(command, args);
  }
}
