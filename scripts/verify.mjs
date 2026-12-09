import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BUILD_SESSION_ENV,
  hasFreshOutputs,
  isMarkedBuilt,
  markBuilt,
  withBuildSession,
} from "./build-once.mjs";
import { spawnCommand } from "./npm-command.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const tscBin = require.resolve("typescript/bin/tsc");
const biomeBin = require.resolve("@biomejs/biome/bin/biome");
const nodeTestScript = resolve(root, "scripts/node-test.mjs");

const PACKAGE_WORKSPACES = [
  { name: "@plansplease/core", dir: "packages/core" },
  { name: "@plansplease/daemon", dir: "packages/daemon" },
  { name: "@plansplease/local", dir: "packages/local" },
  { name: "@plansplease/storage", dir: "packages/storage" },
];

const CLI_OUTPUTS = [
  "apps/cli/dist/index.js",
  "apps/cli/dist/daemon.js",
  "apps/cli/dist/cloud.js",
  "apps/cli/dist/index.d.ts",
  "apps/cli/dist/manager/index.html",
];

async function runOrThrow(command, args, options = {}) {
  const code = await spawnCommand(command, args, { cwd: root, ...options });
  if (code !== 0) {
    process.exitCode = code;
    throw new Error(`Command failed (${code}): ${command} ${args.join(" ")}`);
  }
}

async function runTsc(args, cwd = root) {
  await runOrThrow("node", [tscBin, ...args], { cwd });
}

async function ensureOnce(sessionDir, env, key, outputs, fn, also = []) {
  if (isMarkedBuilt(sessionDir, key) && hasFreshOutputs(root, outputs)) {
    return;
  }
  await fn();
  markBuilt(sessionDir, [key, ...also]);
}

async function prepareAuthAdapter(sessionDir, env) {
  await ensureOnce(sessionDir, env, "auth-adapter", [], () =>
    runOrThrow("node", ["scripts/prepare-auth-adapter.mjs"], { env })
  );
}

async function buildPackages(sessionDir, env) {
  await ensureOnce(
    sessionDir,
    env,
    "local",
    [
      "packages/core/dist/index.js",
      "packages/storage/dist/index.js",
      "packages/daemon/dist/index.js",
      "packages/daemon/dist/entry.js",
      "packages/local/dist/index.js",
    ],
    () => runTsc(["--build", "tsconfig.json"]),
    ["core", "storage", "daemon"]
  );
}

async function buildCliTs(sessionDir, env) {
  await buildPackages(sessionDir, env);
  await ensureOnce(
    sessionDir,
    env,
    "cli-ts",
    ["apps/cli/dist/cloud.js", "apps/cli/dist/cloud.d.ts", "apps/cli/dist/index.d.ts"],
    () => runTsc(["--project", "tsconfig.json"], resolve(root, "apps/cli"))
  );
}

async function buildCliFull(sessionDir, env) {
  await buildPackages(sessionDir, env);
  await ensureOnce(
    sessionDir,
    env,
    "cli",
    CLI_OUTPUTS,
    async () => {
      await runTsc(["--project", "tsconfig.json"], resolve(root, "apps/cli"));
      await runOrThrow("node", ["scripts/bundle.mjs"], { cwd: resolve(root, "apps/cli"), env });
      await runOrThrow("node", ["scripts/make-executable.mjs", "dist/index.js"], {
        cwd: resolve(root, "apps/cli"),
        env,
      });
      await runOrThrow(
        "npm",
        ["run", "build:manager", "--workspace", "@abijith-suresh/plansplease"],
        {
          env,
        }
      );
    },
    ["cli-ts"]
  );
}

async function buildDocs(sessionDir, env) {
  await ensureOnce(
    sessionDir,
    env,
    "docs",
    ["apps/docs/dist/index.html", "apps/docs/dist/docs-runtime.json"],
    () => runOrThrow("npm", ["run", "build", "--workspace", "@plansplease/docs"], { env })
  );
}

async function buildSite(sessionDir, env) {
  await ensureOnce(sessionDir, env, "site", ["apps/site/dist/index.html"], () =>
    runOrThrow("npm", ["run", "build", "--workspace", "@plansplease/site"], { env })
  );
}

async function buildApp(sessionDir, env) {
  await prepareAuthAdapter(sessionDir, env);
  await buildPackages(sessionDir, env);
  await ensureOnce(sessionDir, env, "app", ["apps/app/.output/server/index.mjs"], () =>
    runOrThrow("npm", ["exec", "--workspace", "@plansplease/app", "--", "vite", "build"], {
      env,
    })
  );
}

async function buildCloud(sessionDir, env) {
  await buildPackages(sessionDir, env);
  await ensureOnce(sessionDir, env, "cloud", ["apps/cloud/dist/index.js"], () =>
    runTsc([], resolve(root, "apps/cloud"))
  );
}

async function typecheckCliAndPackages(sessionDir, env) {
  await buildPackages(sessionDir, env);
  await runTsc(["--project", "tsconfig.json", "--noEmit"], resolve(root, "apps/cli"));
  await runTsc(["--project", "ui/tsconfig.json"], resolve(root, "apps/cli"));
  for (const { dir } of PACKAGE_WORKSPACES) {
    await runTsc(["--project", "tsconfig.typecheck.json"], resolve(root, dir));
  }
  await runTsc(["--project", "tsconfig.test.json"], resolve(root, "packages/design"));
}

async function typecheckAll(sessionDir, env) {
  await prepareAuthAdapter(sessionDir, env);
  await buildPackages(sessionDir, env);
  await buildCliTs(sessionDir, env);
  await runTsc(["--noEmit"], resolve(root, "apps/app"));
  await typecheckCliAndPackages(sessionDir, env);
  await runTsc(["--noEmit"], resolve(root, "apps/cloud"));
  await runTsc(["--project", "tsconfig.test.json"], resolve(root, "apps/cloud"));
  await runOrThrow("npm", ["run", "typecheck", "--workspace", "@plansplease/docs"], { env });
  await runOrThrow("npm", ["run", "typecheck", "--workspace", "@plansplease/site"], { env });
}

async function testScriptsAndMarkCli(sessionDir, env) {
  await runOrThrow("node", [nodeTestScript, "scripts/**/*.test.mjs"], { env });
  if (hasFreshOutputs(root, CLI_OUTPUTS)) {
    markBuilt(sessionDir, ["cli", "cli-ts", "core", "storage", "daemon", "local"]);
  }
}

async function testCliAndPackages(sessionDir, env) {
  await buildCliFull(sessionDir, env);
  await runTsc(["--project", "tsconfig.test.json"], resolve(root, "apps/cli"));
  await runOrThrow("node", [nodeTestScript, "test/**/*.test.mts"], {
    cwd: resolve(root, "apps/cli"),
    env,
  });
  for (const { dir } of PACKAGE_WORKSPACES) {
    const cwd = resolve(root, dir);
    await runTsc(["--project", "tsconfig.test.json"], cwd);
    await runOrThrow("node", [nodeTestScript, "test/**/*.test.mts"], { cwd, env });
  }
  await runOrThrow("node", [nodeTestScript, "test/**/*.test.mts"], {
    cwd: resolve(root, "packages/design"),
    env,
  });
}

async function testAll(sessionDir, env) {
  await prepareAuthAdapter(sessionDir, env);
  await buildPackages(sessionDir, env);
  await testScriptsAndMarkCli(sessionDir, env);
  await buildDocs(sessionDir, env);
  await buildSite(sessionDir, env);

  await runTsc(["--project", "tsconfig.test.json"], resolve(root, "apps/app"));
  await runOrThrow("node", [nodeTestScript, "--experimental-strip-types", "test/**/*.test.mts"], {
    cwd: resolve(root, "apps/app"),
    env,
  });

  await testCliAndPackages(sessionDir, env);

  await runOrThrow("node", [nodeTestScript, "--test-concurrency=1", "test/**/*.test.mts"], {
    cwd: resolve(root, "apps/cloud"),
    env,
  });
  await runOrThrow("node", [nodeTestScript, "test/**/*.test.mjs"], {
    cwd: resolve(root, "apps/docs"),
    env,
  });
  await runOrThrow("node", [nodeTestScript, "test/**/*.test.mjs"], {
    cwd: resolve(root, "apps/site"),
    env,
  });
}

async function buildAll(sessionDir, env) {
  await buildPackages(sessionDir, env);
  await buildCliFull(sessionDir, env);
  await buildApp(sessionDir, env);
  await buildCloud(sessionDir, env);
  await buildDocs(sessionDir, env);
  await buildSite(sessionDir, env);
}

export async function runVerifyMode(mode) {
  return withBuildSession(async (sessionDir) => {
    const env = { ...process.env, [BUILD_SESSION_ENV]: sessionDir };
    switch (mode) {
      case "verify":
        await runOrThrow("node", [biomeBin, "format", "."], { env });
        await runOrThrow("node", [biomeBin, "lint", "."], { env });
        await typecheckAll(sessionDir, env);
        await testAll(sessionDir, env);
        await buildAll(sessionDir, env);
        return;
      case "check":
        await runOrThrow("node", [biomeBin, "format", "."], { env });
        await runOrThrow("node", [biomeBin, "lint", "."], { env });
        await typecheckAll(sessionDir, env);
        await testAll(sessionDir, env);
        return;
      case "typecheck":
        await typecheckAll(sessionDir, env);
        return;
      case "test":
        await testAll(sessionDir, env);
        return;
      case "build":
        await buildAll(sessionDir, env);
        return;
      case "ci-cli":
        await typecheckCliAndPackages(sessionDir, env);
        await testScriptsAndMarkCli(sessionDir, env);
        await testCliAndPackages(sessionDir, env);
        await runOrThrow(
          "npm",
          ["pack", "--dry-run", "--ignore-scripts", "--workspace", "@abijith-suresh/plansplease"],
          { env }
        );
        return;
      default:
        throw new Error(
          `Unknown mode "${mode}". Expected one of: verify, check, typecheck, test, build, ci-cli.`
        );
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2] ?? "verify";
  try {
    await runVerifyMode(mode);
  } catch (error) {
    if (!process.exitCode) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}
