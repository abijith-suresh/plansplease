import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter } from "node:path";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Effect } from "effect";
import type { LocalApplication } from "@plansplease/local";
import type { SkillPreference } from "@plansplease/core";
import {
  buildSkillInstallArgs,
  buildSkillRemoveArgs,
  channelTag,
  compareVersions,
  evaluateUpdateTarget,
  inferChannel,
  invocationFor,
  isGlobalInstall,
  isPlaceholderVersion,
  NO_SKILL_PROMPT_ENV,
  PACKAGE_NAME,
  parseSkillPromptAnswer,
  parseVersionOutput,
  shouldPromptForSkill,
  SKILLS_CLI_VERSION,
} from "../dist/cli-self.js";
import { runSkillPrompt } from "../dist/commands/skill.js";
import {
  cliEntryPath as cli,
  cliPackageRoot as packageRoot,
  createLocalFixture,
  homeEnvironment,
  removeFixture,
  withTempDirectory,
} from "./support/helpers.mts";

const packageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8")) as {
  readonly version: string;
};
const cliVersion: string = packageJson.version;

/** A plain release newer than the installed one, whatever the current patch is. */
const newerVersion = (): string => {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(cliVersion);
  assert.ok(match !== null, `current version ${cliVersion} should start with x.y.z`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
};

/** A plain release older than the installed one. */
const olderVersion = (): string => {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(cliVersion);
  assert.ok(match !== null, `current version ${cliVersion} should start with x.y.z`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (patch > 0) return `${major}.${minor}.${patch - 1}`;
  return minor > 0 ? `${major}.${minor - 1}.999` : "0.0.1";
};

test("channel inference follows -dev. prereleases and maps to npm tags", () => {
  assert.equal(inferChannel("0.2.0-dev.20261215.3"), "dev");
  assert.equal(inferChannel("1.0.0-dev.1"), "dev");
  assert.equal(inferChannel("0.2.0"), "stable");
  assert.equal(inferChannel("1.0.0-beta.2"), "stable");
  assert.equal(inferChannel("1.0.0-alpha.dev.1"), "stable");
  assert.equal(channelTag("dev"), "dev");
  assert.equal(channelTag("stable"), "latest");
});

test("version comparison follows semver prerelease rules", () => {
  assert.equal(compareVersions("0.1.7", "0.1.7"), 0);
  assert.equal(compareVersions("0.1.8", "0.1.7"), 1);
  assert.equal(compareVersions("0.1.6", "0.1.7"), -1);
  assert.equal(compareVersions("1.0.0", "1.0.0-dev.20261215.1"), 1);
  assert.equal(compareVersions("1.0.0-dev.20261215.2", "1.0.0-dev.20261215.10"), -1);
  assert.equal(compareVersions("1.0.0-dev.2", "1.0.0-dev.10"), -1);
  assert.equal(compareVersions("1.0.0-alpha", "1.0.0-alpha.1"), -1);
  assert.equal(compareVersions("1.0.0-alpha.1", "1.0.0-alpha.beta"), -1);
  assert.equal(compareVersions("1.0.0+build.5", "1.0.0"), 0);
  assert.equal(parseVersionOutput("plansplease 1.2.3\n"), "1.2.3");
  assert.equal(parseVersionOutput("1.2.3-dev.4"), "1.2.3-dev.4");
  assert.equal(parseVersionOutput("not a version"), undefined);
});

test("placeholder and downgrade targets are refused unless explicitly requested", () => {
  assert.equal(isPlaceholderVersion("0.0.0-dev.20261215.1"), true);
  assert.equal(isPlaceholderVersion("0.0.0"), true);
  assert.equal(isPlaceholderVersion("0.0.1-dev.1"), false);
  assert.equal(isPlaceholderVersion("0.1.0"), false);

  const newer = newerVersion();
  const older = olderVersion();
  assert.deepEqual(
    evaluateUpdateTarget({
      from: cliVersion,
      to: "0.0.0-dev.1",
      explicitChannel: true,
      check: false,
    }),
    {
      action: "refuse",
      code: "no-stable-release",
      message:
        "npm reports 0.0.0-dev.1 as the latest @abijith-suresh/plansplease release, which looks like a placeholder. Refusing to update.",
    }
  );
  const downgrade = evaluateUpdateTarget({
    from: cliVersion,
    to: older,
    explicitChannel: false,
    check: false,
  });
  assert.equal(downgrade.action, "refuse");
  if (downgrade.action === "refuse") assert.equal(downgrade.code, "no-stable-release");
  // An explicit channel is the user's downgrade request.
  assert.deepEqual(
    evaluateUpdateTarget({ from: cliVersion, to: older, explicitChannel: true, check: false }),
    { action: "update" }
  );
  // A check only reports, so an older target is not refused there.
  assert.deepEqual(
    evaluateUpdateTarget({ from: cliVersion, to: older, explicitChannel: false, check: true }),
    { action: "update" }
  );
  assert.deepEqual(
    evaluateUpdateTarget({ from: cliVersion, to: newer, explicitChannel: false, check: false }),
    { action: "update" }
  );
  assert.deepEqual(
    evaluateUpdateTarget({
      from: cliVersion,
      to: cliVersion,
      explicitChannel: false,
      check: false,
    }),
    { action: "up-to-date" }
  );
});

test("the Windows npm and npx invocations use the .cmd shims through a shell", () => {
  assert.deepEqual(invocationFor("win32", "npm", ["view", "x", "version"]), {
    command: "npm.cmd",
    args: ["view", "x", "version"],
    shell: true,
  });
  assert.deepEqual(invocationFor("win32", "npx", ["--yes", "skills@1"]), {
    command: "npx.cmd",
    args: ["--yes", "skills@1"],
    shell: true,
  });
  assert.deepEqual(invocationFor("linux", "npm", ["view"]), {
    command: "npm",
    args: ["view"],
    shell: false,
  });
  assert.deepEqual(invocationFor("darwin", "npx", ["--yes"]), {
    command: "npx",
    args: ["--yes"],
    shell: false,
  });
});

test("skill install and remove use the pinned Skills CLI non-interactively", () => {
  assert.equal(SKILLS_CLI_VERSION, "1.11.0");
  assert.deepEqual(buildSkillInstallArgs("/opt/plansplease/skills"), [
    "--yes",
    "skills@1.11.0",
    "add",
    "/opt/plansplease/skills",
    "-g",
    "--agent",
    "*",
    "--skill",
    "*",
    "-y",
    "--copy",
  ]);
  assert.deepEqual(buildSkillRemoveArgs(), [
    "--yes",
    "skills@1.11.0",
    "remove",
    "plansplease",
    "create-html",
    "-g",
    "-y",
  ]);
});

test("global-install detection compares the real package path under npm root -g", async () => {
  await withTempDirectory("plansplease-global-detect-", async (root) => {
    const realPackage = join(root, "real-package");
    const otherPackage = join(root, "other-package");
    const globalRoot = join(root, "lib", "node_modules");
    mkdirSync(realPackage, { recursive: true });
    mkdirSync(otherPackage, { recursive: true });
    mkdirSync(join(globalRoot, "@abijith-suresh"), { recursive: true });
    symlinkSync(
      realPackage,
      join(globalRoot, "@abijith-suresh", "plansplease"),
      process.platform === "win32" ? "junction" : "dir"
    );
    assert.equal(isGlobalInstall({ packageRoot: realPackage, globalRoot }), true);
    assert.equal(isGlobalInstall({ packageRoot: otherPackage, globalRoot }), false);
  });
});

const promptGate = (overrides: Partial<Parameters<typeof shouldPromptForSkill>[0]> = {}) => ({
  args: ["publish", "report.html"],
  env: {},
  stdinIsTTY: true,
  stdoutIsTTY: true,
  hasStoredPreference: false,
  exitCode: 0,
  ...overrides,
});

test("the first-run prompt is gated on TTY, CI, flags, env var and stored preference", () => {
  assert.equal(shouldPromptForSkill(promptGate()), true);
  assert.equal(shouldPromptForSkill(promptGate({ stdinIsTTY: false })), false);
  assert.equal(shouldPromptForSkill(promptGate({ stdoutIsTTY: false })), false);
  assert.equal(shouldPromptForSkill(promptGate({ env: { CI: "true" } })), false);
  assert.equal(shouldPromptForSkill(promptGate({ env: { [NO_SKILL_PROMPT_ENV]: "1" } })), false);
  assert.equal(shouldPromptForSkill(promptGate({ env: { [NO_SKILL_PROMPT_ENV]: "0" } })), true);
  assert.equal(shouldPromptForSkill(promptGate({ hasStoredPreference: true })), false);
  assert.equal(shouldPromptForSkill(promptGate({ exitCode: 1 })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: [] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["--help"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["--version"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["publish", "--json", "x.html"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["publish", "x.html", "--help"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["help"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["help", "publish"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["skill", "status"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["update"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["update", "--check"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["build-info"] })), false);
});

test("prompt answers default to yes and only y or yes accept", () => {
  for (const answer of ["", " ", "y", "Y", "yes", " YES "]) {
    assert.equal(parseSkillPromptAnswer(answer), true, JSON.stringify(answer));
  }
  for (const answer of ["n", "N", "no", "never", "maybe"]) {
    assert.equal(parseSkillPromptAnswer(answer), false, JSON.stringify(answer));
  }
});

const fakeApplication = (initial?: SkillPreference) => {
  let stored = initial;
  const application = {
    readSettings: () =>
      Effect.succeed({
        capBytes: null,
        expiryDays: null,
        path: "/unused/settings.json",
        ...(stored === undefined ? {} : { skill: stored }),
      }),
    updateSettings: (change: { readonly skill?: SkillPreference }) => {
      stored = change.skill ?? stored;
      return Effect.succeed({
        capBytes: null,
        expiryDays: null,
        path: "/unused/settings.json",
        ...(stored === undefined ? {} : { skill: stored }),
      });
    },
  } as unknown as LocalApplication;
  return {
    application,
    stored: () => stored,
  };
};

test("the prompt stores declined, installs on yes, and stores nothing after a failed install", async () => {
  const declined = fakeApplication();
  await runSkillPrompt({
    application: declined.application,
    deps: { version: cliVersion, skillsDir: "/unused/skills", platform: "linux" },
    ask: async () => "n\n",
  });
  assert.equal(declined.stored()?.choice, "declined");
  assert.equal(declined.stored()?.version, cliVersion);

  const accepted = fakeApplication();
  const seen: string[] = [];
  await runSkillPrompt({
    application: accepted.application,
    deps: {
      version: cliVersion,
      skillsDir: "/unused/skills",
      platform: "linux",
      inherit: async (invocation) => {
        seen.push(invocation.command);
        return 0;
      },
    },
    ask: async () => "",
  });
  assert.deepEqual(seen, ["npx"]);
  assert.equal(accepted.stored()?.choice, "installed");
  assert.equal(accepted.stored()?.version, cliVersion);
  assert.match(accepted.stored()?.at ?? "", /^\d{4}-\d{2}-\d{2}T/u);

  const failed = fakeApplication();
  const hints: string[] = [];
  await runSkillPrompt({
    application: failed.application,
    deps: {
      version: cliVersion,
      skillsDir: "/unused/skills",
      platform: "linux",
      inherit: async () => {
        throw new Error("offline");
      },
    },
    ask: async () => "y",
    notify: (message) => hints.push(message),
  });
  assert.equal(failed.stored(), undefined);
  assert.deepEqual(hints, [
    "Could not install the plansplease agent skill. Run `plansplease skill install` later.\n",
  ]);
});

const STUB_SOURCE = [
  "import { appendFileSync, chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';",
  "import { dirname, join } from 'node:path';",
  "const tool = process.argv[2];",
  "const args = process.argv.slice(3);",
  "appendFileSync(process.env.FAKE_TOOL_LOG, JSON.stringify({ tool, args }) + '\\n');",
  "const exitWith = (code, stdout = '', stderr = '') => { if (stdout) process.stdout.write(stdout); if (stderr) process.stderr.write(stderr); process.exit(code); };",
  "if (tool === 'npx') {",
  "  const code = Number(process.env.FAKE_NPX_EXIT ?? '0');",
  "  if (code !== 0) exitWith(code, '', 'fake npx failure\\n');",
  "  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';",
  "  if (args.includes('add')) {",
  "    for (const name of ['plansplease', 'create-html']) {",
  "      const dir = join(home, '.agents', 'skills', name);",
  "      mkdirSync(dir, { recursive: true });",
  "      writeFileSync(join(dir, 'SKILL.md'), '# fake installed skill\\n');",
  "    }",
  "  }",
  "  if (args.includes('remove')) {",
  "    for (const name of ['plansplease', 'create-html']) rmSync(join(home, '.agents', 'skills', name), { recursive: true, force: true });",
  "  }",
  "  exitWith(0);",
  "}",
  "if (tool === 'npm') {",
  "  if (args[0] === 'view') exitWith(0, process.env.FAKE_TARGET_VERSION + '\\n');",
  "  if (args[0] === 'root') exitWith(0, process.env.FAKE_GLOBAL_ROOT + '\\n');",
  "  if (args[0] === 'prefix') exitWith(0, process.env.FAKE_GLOBAL_PREFIX + '\\n');",
  "  if (args[0] === 'install') {",
  "    const code = Number(process.env.FAKE_INSTALL_EXIT ?? '0');",
  "    if (code !== 0) exitWith(code, '', 'fake npm install failure\\n');",
  "    const prefix = process.env.FAKE_GLOBAL_PREFIX;",
  "    const stubDir = process.env.FAKE_STUB_DIR;",
  "    if (process.platform === 'win32') {",
  "      writeFileSync(join(prefix, 'plansplease.cmd'), '@echo off\\r\\nnode \"' + join(stubDir, 'installed.mjs') + '\" %*\\r\\n');",
  "    } else {",
  "      const binDir = join(prefix, 'bin');",
  "      mkdirSync(binDir, { recursive: true });",
  "      const shim = join(binDir, 'plansplease');",
  "      writeFileSync(shim, '#!/bin/sh\\nexec node \"' + join(stubDir, 'installed.mjs') + '\" \"$@\"\\n');",
  "      chmodSync(shim, 0o755);",
  "      mkdirSync(dirname(shim), { recursive: true });",
  "    }",
  "    exitWith(0);",
  "  }",
  "}",
  "exitWith(0);",
  "",
].join("\n");

const INSTALLED_SOURCE = [
  "import { appendFileSync } from 'node:fs';",
  "const args = process.argv.slice(2);",
  "if (process.env.FAKE_TOOL_LOG) appendFileSync(process.env.FAKE_TOOL_LOG, JSON.stringify({ tool: 'installed-binary', args }) + '\\n');",
  "if (args[0] === '--version') process.stdout.write('plansplease ' + process.env.FAKE_TARGET_VERSION + '\\n');",
  "process.exit(Number(process.env.FAKE_SKILL_REFRESH_EXIT ?? '0'));",
  "",
].join("\n");

type FakeTools = Readonly<{
  readonly root: string;
  readonly home: string;
  readonly appDataDir: string;
  readonly logPath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly run: (...args: string[]) => SpawnSyncReturns<string>;
  readonly readLog: () => readonly { readonly tool: string; readonly args: readonly string[] }[];
  readonly resetLog: () => void;
  readonly cleanup: () => Promise<void>;
}>;

const withFakeTools = async (
  targetVersion: string,
  options: Readonly<{ readonly globalInstall?: boolean }> = {},
  callback: (tools: FakeTools) => Promise<void>
): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), "plansplease-fake-tools-"));
  const home = join(root, "home");
  const stubDir = join(root, "bin");
  const prefix = join(root, "global-prefix");
  const globalRoot =
    process.platform === "win32"
      ? join(prefix, "node_modules")
      : join(prefix, "lib", "node_modules");
  const packageLink = join(globalRoot, "@abijith-suresh", "plansplease");
  const logPath = join(root, "tool-log.jsonl");
  const stubPath = join(stubDir, "stub.mjs");
  const installedPath = join(stubDir, "installed.mjs");
  try {
    mkdirSync(home, { recursive: true });
    mkdirSync(stubDir, { recursive: true });
    mkdirSync(globalRoot, { recursive: true });
    writeFileSync(stubPath, STUB_SOURCE);
    writeFileSync(installedPath, INSTALLED_SOURCE);
    writeFileSync(logPath, "");
    if (options.globalInstall !== false) {
      mkdirSync(join(globalRoot, "@abijith-suresh"), { recursive: true });
      symlinkSync(packageRoot, packageLink, process.platform === "win32" ? "junction" : "dir");
    }
    const nodePath = JSON.stringify(process.execPath);
    const stubQuoted = JSON.stringify(stubPath);
    if (process.platform === "win32") {
      writeFileSync(join(stubDir, "npm.cmd"), `@echo off\r\n${nodePath} ${stubQuoted} npm %*\r\n`);
      writeFileSync(join(stubDir, "npx.cmd"), `@echo off\r\n${nodePath} ${stubQuoted} npx %*\r\n`);
    } else {
      for (const name of ["npm", "npx"]) {
        const wrapper = join(stubDir, name);
        writeFileSync(wrapper, `#!/bin/sh\nexec ${nodePath} ${stubQuoted} ${name} "$@"\n`);
        chmodSync(wrapper, 0o755);
      }
    }
    const environment: NodeJS.ProcessEnv = {
      ...homeEnvironment(home),
      PATH: `${stubDir}${delimiter}${process.env["PATH"] ?? ""}`,
      FAKE_TOOL_LOG: logPath,
      FAKE_STUB_DIR: stubDir,
      FAKE_GLOBAL_ROOT: globalRoot,
      FAKE_GLOBAL_PREFIX: prefix,
      FAKE_TARGET_VERSION: targetVersion,
    };
    const tools: FakeTools = {
      root,
      home,
      appDataDir: join(home, "data"),
      logPath,
      environment,
      run: (...args: string[]) =>
        spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: environment }),
      readLog: () =>
        readFileSync(logPath, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line) as { tool: string; args: string[] }),
      resetLog: () => writeFileSync(logPath, ""),
      cleanup: async () => {
        rmSync(packageLink, { recursive: true, force: true });
        await removeFixture(root);
      },
    };
    try {
      await callback(tools);
    } finally {
      await tools.cleanup();
    }
  } catch (cause) {
    rmSync(packageLink, { recursive: true, force: true });
    await removeFixture(root);
    throw cause;
  }
};

test("skill install, status and remove round-trip through the stored preference", async () => {
  await withFakeTools(newerVersion(), {}, async (tools) => {
    const capped = tools.run("config", "set", "storage-cap", "1GiB");
    assert.equal(capped.status, 0, capped.stderr);

    const before = tools.run("skill", "status", "--json");
    assert.equal(before.status, 0, before.stderr);
    assert.deepEqual(JSON.parse(before.stdout), {
      installed: false,
      installedVersion: null,
      cliVersion,
      upToDate: false,
      preference: null,
    });

    tools.resetLog();
    const installed = tools.run("skill", "install", "--json");
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(installed.stderr, "");
    const installedJson = JSON.parse(installed.stdout);
    assert.equal(installedJson.installed, true);
    assert.equal(installedJson.preference.choice, "installed");
    assert.equal(installedJson.preference.version, cliVersion);
    assert.deepEqual(tools.readLog(), [
      {
        tool: "npx",
        args: [
          "--yes",
          `skills@${SKILLS_CLI_VERSION}`,
          "add",
          resolve(packageRoot, "skills"),
          "-g",
          "--agent",
          "*",
          "--skill",
          "*",
          "-y",
          "--copy",
        ],
      },
    ]);
    const settings = JSON.parse(readFileSync(join(tools.appDataDir, "settings.json"), "utf8"));
    assert.equal(settings.capBytes, 1024 ** 3);
    assert.equal(settings.skill.choice, "installed");
    assert.equal(settings.skill.version, cliVersion);

    const status = tools.run("skill", "status", "--json");
    assert.equal(status.status, 0, status.stderr);
    assert.deepEqual(JSON.parse(status.stdout), {
      installed: true,
      installedVersion: cliVersion,
      cliVersion,
      upToDate: true,
      preference: settings.skill,
    });
    assert.match(tools.run("skill", "status").stdout, /agent skill installed/u);

    // Changing a storage limit afterwards keeps the recorded choice.
    assert.equal(tools.run("config", "unset", "storage-cap").status, 0);
    const afterUnset = JSON.parse(readFileSync(join(tools.appDataDir, "settings.json"), "utf8"));
    assert.equal(afterUnset.skill.choice, "installed");

    tools.resetLog();
    const removed = tools.run("skill", "remove", "--json");
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(JSON.parse(removed.stdout).installed, false);
    assert.equal(JSON.parse(removed.stdout).preference.choice, "declined");
    assert.deepEqual(tools.readLog(), [
      {
        tool: "npx",
        args: [
          "--yes",
          `skills@${SKILLS_CLI_VERSION}`,
          "remove",
          "plansplease",
          "create-html",
          "-g",
          "-y",
        ],
      },
    ]);
    assert.match(tools.run("skill").stdout, /not installed \(declined\)/u);
  });
});

test("a failed skill install stores nothing and exits 1", async () => {
  await withFakeTools(newerVersion(), {}, async (tools) => {
    const environment = { ...tools.environment, FAKE_NPX_EXIT: "3" };
    const result = spawnSync(process.execPath, [cli, "skill", "install", "--json"], {
      encoding: "utf8",
      env: environment,
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    const error = JSON.parse(result.stderr).error;
    assert.equal(error.code, "SkillCommandError");
    assert.match(error.message, /Could not install the plansplease agent skill/u);
    assert.equal(existsSync(join(tools.appDataDir, "settings.json")), false);

    for (const args of [
      ["skill", "bogus"],
      ["skill", "install", "extra"],
    ]) {
      const invalid = tools.run(...args);
      assert.equal(invalid.status, 1, args.join(" "));
      assert.equal(invalid.stdout, "");
    }
    assert.match(tools.run("skill", "install", "--help").stdout, /plansplease skill/u);
  });
});

test("update --check reports the target and channel without installing", async () => {
  const target = newerVersion();
  await withFakeTools(target, {}, async (tools) => {
    const result = tools.run("update", "--check", "--json");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: true,
      channel: "stable",
      from: cliVersion,
      to: target,
      updated: false,
      skillRefreshed: false,
    });
    assert.deepEqual(tools.readLog(), [
      { tool: "npm", args: ["view", `${PACKAGE_NAME}@latest`, "version"] },
    ]);
    assert.match(
      tools.run("update", "--check").stdout,
      new RegExp(`Update available: plansplease ${cliVersion} → ${target} \\(stable\\)`, "u")
    );

    tools.resetLog();
    const devTarget = `${target}-dev.20261215.1`;
    const devResult = spawnSync(
      process.execPath,
      [cli, "update", "--check", "--json", "--channel", "dev"],
      {
        encoding: "utf8",
        env: { ...tools.environment, FAKE_TARGET_VERSION: devTarget },
      }
    );
    assert.equal(devResult.status, 0, devResult.stderr);
    assert.deepEqual(JSON.parse(devResult.stdout), {
      ok: true,
      channel: "dev",
      from: cliVersion,
      to: devTarget,
      updated: false,
      skillRefreshed: false,
    });
    assert.deepEqual(tools.readLog(), [
      { tool: "npm", args: ["view", `${PACKAGE_NAME}@dev`, "version"] },
    ]);
  });
});

test("update refuses placeholder and implicit downgrade targets with no-stable-release", async () => {
  await withFakeTools("0.0.0-dev.20261215.1", {}, async (tools) => {
    const result = tools.run("update", "--json");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: false,
      channel: "stable",
      from: cliVersion,
      to: "0.0.0-dev.20261215.1",
      updated: false,
      skillRefreshed: false,
      code: "no-stable-release",
    });
    assert.equal(
      tools.readLog().some((entry) => entry.args[0] === "install"),
      false
    );
  });

  const older = olderVersion();
  await withFakeTools(older, {}, async (tools) => {
    const result = tools.run("update", "--json");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: false,
      channel: "stable",
      from: cliVersion,
      to: older,
      updated: false,
      skillRefreshed: false,
      code: "no-stable-release",
    });
    assert.equal(
      tools.readLog().some((entry) => entry.args[0] === "install"),
      false
    );

    // --check only reports that the channel target is older.
    const check = tools.run("update", "--check", "--json");
    assert.equal(check.status, 0, check.stderr);
    assert.equal(JSON.parse(check.stdout).ok, true);
    assert.equal(JSON.parse(check.stdout).to, older);
  });
});

test("update refuses a non-global install with the exact npm command", async () => {
  const target = newerVersion();
  await withFakeTools(target, { globalInstall: false }, async (tools) => {
    const result = tools.run("update", "--json");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: false,
      channel: "stable",
      from: cliVersion,
      to: target,
      updated: false,
      skillRefreshed: false,
      code: "unsupported-install",
    });
    assert.equal(
      tools.readLog().some((entry) => entry.args[0] === "install"),
      false
    );

    const text = tools.run("update");
    assert.equal(text.status, 1);
    assert.equal(text.stdout, "");
    assert.match(
      text.stderr,
      new RegExp(`npm install -g ${PACKAGE_NAME.replace("/", "\\/")}@${target}`, "u")
    );
  });
});

test("update installs the exact target, verifies the new binary and refreshes the skill", async () => {
  const target = newerVersion();
  await withFakeTools(target, {}, async (tools) => {
    mkdirSync(tools.appDataDir, { recursive: true });
    writeFileSync(
      join(tools.appDataDir, "settings.json"),
      JSON.stringify({
        skill: { choice: "installed", version: "0.0.1", at: "2026-01-01T00:00:00.000Z" },
      })
    );
    const result = tools.run("update", "--json");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: true,
      channel: "stable",
      from: cliVersion,
      to: target,
      updated: true,
      skillRefreshed: true,
    });
    const log = tools.readLog();
    assert.deepEqual(
      log.filter((entry) => entry.tool === "npm").map((entry) => entry.args),
      [
        ["view", `${PACKAGE_NAME}@latest`, "version"],
        ["root", "-g"],
        ["install", "-g", `${PACKAGE_NAME}@${target}`],
        ["prefix", "-g"],
      ]
    );
    const installIndex = log.findIndex((entry) => entry.args[0] === "install");
    const refreshIndex = log.findIndex(
      (entry) => entry.tool === "installed-binary" && entry.args[0] === "skill"
    );
    assert.ok(installIndex >= 0 && refreshIndex > installIndex);
    assert.deepEqual(log[refreshIndex]?.args, ["skill", "install"]);
  });
});

test("update stops a running daemon through the existing stop path first", async () => {
  const target = newerVersion();
  // Build fake-tool environment pieces by hand so the daemon fixture controls
  // the app-data and runtime directories used by both processes.
  await withFakeTools(target, {}, async (tools) => {
    const { appDataDir, runtimeDir, executeInFixture, cleanup } = await createLocalFixture(
      "skill-update-daemon",
      {
        PATH: tools.environment["PATH"],
        FAKE_TOOL_LOG: tools.logPath,
        FAKE_STUB_DIR: tools.environment["FAKE_STUB_DIR"],
        FAKE_GLOBAL_ROOT: tools.environment["FAKE_GLOBAL_ROOT"],
        FAKE_GLOBAL_PREFIX: tools.environment["FAKE_GLOBAL_PREFIX"],
        FAKE_TARGET_VERSION: target,
      }
    );
    try {
      const started = executeInFixture("start");
      assert.equal(started.status, 0, started.stderr);
      assert.equal(JSON.parse(executeInFixture("status", "--json").stdout).state, "running");
      assert.equal(existsSync(join(runtimeDir, "daemon.json")), true);

      const result = executeInFixture("update", "--json");
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).updated, true);
      assert.match(result.stderr, /Stopped the running plansplease daemon/u);
      assert.equal(JSON.parse(executeInFixture("status", "--json").stdout).state, "stopped");
      assert.ok(appDataDir.length > 0);
    } finally {
      await cleanup();
    }
  });
});

test("update validates its options before looking anything up", async () => {
  await withFakeTools(newerVersion(), {}, async (tools) => {
    for (const args of [
      ["update", "--channel"],
      ["update", "--channel", "beta"],
      ["update", "--channel=nightly"],
      ["update", "extra"],
      ["update", "--force"],
    ]) {
      const result = tools.run(...args, "--json");
      assert.equal(result.status, 1, args.join(" "));
      assert.equal(result.stdout, "", args.join(" "));
      assert.ok(JSON.parse(result.stderr).error, args.join(" "));
    }
    assert.deepEqual(tools.readLog(), []);
    const help = tools.run("update", "--help");
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /--channel <dev\|stable>/u);
    assert.equal(tools.run("help", "update").stdout, help.stdout);
    assert.equal(tools.run("help", "skill").status, 0);
  });
});
