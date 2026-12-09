import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnCommand } from "./npm-command.mjs";

export const BUILD_SESSION_ENV = "PLANSPLEASE_BUILD_SESSION";

function markerPath(sessionDir, key) {
  return join(sessionDir, `${key.replace(/[^a-zA-Z0-9._-]/g, "_")}.done`);
}

export function isMarkedBuilt(sessionDir, key) {
  return Boolean(sessionDir && existsSync(markerPath(sessionDir, key)));
}

export function markBuilt(sessionDir, keys) {
  if (!sessionDir) return;
  mkdirSync(sessionDir, { recursive: true });
  for (const key of keys) {
    writeFileSync(markerPath(sessionDir, key), "1\n");
  }
}

export function clearBuilt(sessionDir, keys) {
  if (!sessionDir) return;
  for (const key of keys) {
    rmSync(markerPath(sessionDir, key), { force: true });
  }
}

export function hasFreshOutputs(cwd, outputs) {
  return outputs.every((output) => existsSync(resolve(cwd, output)));
}

export async function withBuildSession(callback, env = process.env) {
  const existing = env[BUILD_SESSION_ENV];
  if (existing) {
    mkdirSync(existing, { recursive: true });
    return callback(existing);
  }
  const sessionDir = mkdtempSync(join(tmpdir(), "plansplease-build-session-"));
  try {
    return await callback(sessionDir);
  } finally {
    rmSync(sessionDir, { force: true, recursive: true });
  }
}

export function parseBuildOnceArgs(argv) {
  if (argv[0] === "--session") {
    const rest = argv.slice(1);
    const command = rest[0] === "--" ? rest.slice(1) : rest;
    if (command.length === 0) {
      throw new Error("Usage: node scripts/build-once.mjs --session [--] <command> [args...]");
    }
    return { mode: "session", command };
  }

  const key = argv[0];
  if (!key || key.startsWith("-")) {
    throw new Error(
      "Usage: node scripts/build-once.mjs <key> [--outputs a,b] [--also x,y] [--base-args N] -- <command> [args...]"
    );
  }

  const outputs = [];
  const also = [];
  let baseArgs;
  let index = 1;
  while (index < argv.length) {
    const token = argv[index];
    if (token === "--") {
      index += 1;
      break;
    }
    if (token === "--outputs") {
      outputs.push(
        ...(argv[index + 1] ?? "")
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      );
      index += 2;
      continue;
    }
    if (token === "--also") {
      also.push(
        ...(argv[index + 1] ?? "")
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      );
      index += 2;
      continue;
    }
    if (token === "--base-args") {
      baseArgs = Number.parseInt(argv[index + 1] ?? "", 10);
      if (!Number.isInteger(baseArgs) || baseArgs < 1) {
        throw new Error("--base-args requires a positive integer.");
      }
      index += 2;
      continue;
    }
    break;
  }

  const command = argv.slice(index);
  if (command.length === 0) {
    throw new Error("Missing command for build-once.");
  }
  return { mode: "guard", key, outputs, also, baseArgs, command };
}

export async function runBuildOnce(argv, options = {}) {
  const parsed = parseBuildOnceArgs(argv);
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  if (parsed.mode === "session") {
    return withBuildSession(
      (sessionDir) =>
        spawnCommand(parsed.command[0], parsed.command.slice(1), {
          cwd,
          env: { ...env, [BUILD_SESSION_ENV]: sessionDir },
        }),
      env
    );
  }

  const sessionDir = env[BUILD_SESSION_ENV];
  const hasExtraArgs = parsed.baseArgs !== undefined && parsed.command.length > parsed.baseArgs;
  if (
    sessionDir &&
    !hasExtraArgs &&
    isMarkedBuilt(sessionDir, parsed.key) &&
    hasFreshOutputs(cwd, parsed.outputs)
  ) {
    return 0;
  }

  const code = await spawnCommand(parsed.command[0], parsed.command.slice(1), { cwd, env });
  if (code === 0 && sessionDir && !hasExtraArgs) {
    markBuilt(sessionDir, [parsed.key, ...parsed.also]);
  }
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = await runBuildOnce(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
