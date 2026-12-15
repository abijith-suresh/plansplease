import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { Effect } from "effect";
import type { LocalApplication } from "@plansplease/local";
import {
  assessUpdateCheck,
  boundedSkillAgentIds,
  buildSkillInstallArgs,
  detectHostAgent,
  buildSkillRemoveArgs,
  channelTag,
  compareVersions,
  evaluateUpdateTarget,
  findOnPath,
  inferChannel,
  invocationFor,
  invocationTimeoutMs,
  isGlobalInstall,
  isInsideCodingAgent,
  isPlaceholderVersion,
  isShellSafeArg,
  NO_SKILL_PROMPT_ENV,
  nodeCliScriptCandidates,
  PACKAGE_NAME,
  parseSkillPromptAnswer,
  parseVersionOutput,
  resolveNodeCliScript,
  shouldPromptForSkill,
  skillLockPath,
  SKILL_PROMPT_QUESTION,
  SKILLS_CLI_VERSION,
} from "../dist/cli-self.js";
import {
  bundledSkillsMatchCanonical,
  directoriesMatch,
  installBundledSkill,
  readLastSelectedAgents,
  readSkillPreference,
  runSkillPrompt,
  skillStatus,
  type SkillCommandDeps,
} from "../dist/commands/skill.js";
import { runUpdateCommand } from "../dist/commands/update.js";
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
/**
 * The channel this build belongs to. The Publish workflow stamps the package
 * version to a `-dev.` prerelease before testing, so expectations must
 * derive the channel (and dist-tag) from the installed version instead of
 * assuming a stable build.
 */
const installedChannel = inferChannel(cliVersion);
const installedTag = channelTag(installedChannel);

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

test("placeholder and downgrade targets are refused with distinct codes, and check only reports", () => {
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
  if (downgrade.action === "refuse") assert.equal(downgrade.code, "downgrade");
  // An explicit channel is the user's downgrade request.
  assert.deepEqual(
    evaluateUpdateTarget({ from: cliVersion, to: older, explicitChannel: true, check: false }),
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

  assert.deepEqual(assessUpdateCheck({ from: cliVersion, to: "0.0.0", explicitChannel: false }), {
    updateAvailable: false,
    refusalCode: "no-stable-release",
    note: "An update would be refused because 0.0.0 looks like a placeholder release (no-stable-release).",
  });
  const olderCheck = assessUpdateCheck({ from: cliVersion, to: older, explicitChannel: false });
  assert.equal(olderCheck.updateAvailable, false);
  assert.equal(olderCheck.refusalCode, "downgrade");
  assert.match(olderCheck.note ?? "", /older than the installed/u);
  assert.deepEqual(assessUpdateCheck({ from: cliVersion, to: older, explicitChannel: true }), {
    updateAvailable: true,
  });
  assert.deepEqual(assessUpdateCheck({ from: cliVersion, to: newer, explicitChannel: false }), {
    updateAvailable: true,
  });
  assert.deepEqual(
    assessUpdateCheck({ from: cliVersion, to: cliVersion, explicitChannel: false }),
    {
      updateAvailable: false,
    }
  );
});

test("npm and npx invocations prefer the node-bundled CLI script and never need a shell", () => {
  // The PATH shim next to node itself: spawn node with its npm-cli.js.
  assert.deepEqual(
    invocationFor("win32", "npm", ["view", "x", "version"], {
      execPath: "C:\\node\\node.exe",
      pathFound: "C:\\node\\npm.cmd",
      nodeScript: "C:\\node\\node_modules\\npm\\bin\\npm-cli.js",
    }),
    {
      command: "C:\\node\\node.exe",
      args: ["C:\\node\\node_modules\\npm\\bin\\npm-cli.js", "view", "x", "version"],
      shell: false,
      timeoutMs: 120_000,
    }
  );
  // A custom npm earlier on PATH (a stub): its sibling CLI script runs
  // under this Node binary, still with no shell.
  assert.deepEqual(
    invocationFor("linux", "npm", ["view", "x", "version"], {
      execPath: "/opt/node/bin/node",
      pathFound: "/tmp/stub/npm",
      pathScript: "/tmp/stub/lib/node_modules/npm/bin/npm-cli.js",
      nodeScript: "/opt/node/lib/node_modules/npm/bin/npm-cli.js",
    }),
    {
      command: "/opt/node/bin/node",
      args: ["/tmp/stub/lib/node_modules/npm/bin/npm-cli.js", "view", "x", "version"],
      shell: false,
      timeoutMs: 120_000,
    }
  );
  // Windows stub in a spaced path: the sibling npx-cli.js runs directly,
  // so spaced paths never reach a shell at all.
  const spaced = invocationFor(
    "win32",
    "npx",
    ["--yes", "skills@1.11.0", "add", "C:\\Users\\John Doe\\skills", "-g"],
    {
      execPath: "C:\\node\\node.exe",
      pathFound: "C:\\stub dir\\npx.cmd",
      pathScript: "C:\\stub dir\\node_modules\\npm\\bin\\npx-cli.js",
      nodeScript: null,
    }
  );
  assert.equal(spaced.shell, false);
  assert.equal(spaced.command, "C:\\node\\node.exe");
  assert.deepEqual(spaced.args[0], "C:\\stub dir\\node_modules\\npm\\bin\\npx-cli.js");
  assert.equal(spaced.timeoutMs, 300_000);
  // Unsafe args never go through a shell when a node script is available.
  const unsafe = invocationFor("win32", "npm", ["install", "-g", "x & calc"], {
    execPath: "C:\\node\\node.exe",
    pathFound: "C:\\stub\\npm.cmd",
    pathScript: null,
    nodeScript: "C:\\node\\node_modules\\npm\\bin\\npm-cli.js",
  });
  assert.equal(unsafe.command, "C:\\node\\node.exe");
  assert.equal(unsafe.shell, false);
  assert.equal(unsafe.timeoutMs, 600_000);
  // …and are refused outright when no node script exists.
  assert.throws(
    () =>
      invocationFor("win32", "npm", ["install", "-g", "x & calc"], {
        execPath: "C:\\node\\node.exe",
        pathFound: "C:\\stub\\npm.cmd",
        pathScript: null,
        nodeScript: null,
      }),
    /Refusing to run npm through a Windows shell/u
  );
  // Bare fallback on Windows with safe args.
  assert.deepEqual(
    invocationFor("win32", "npm", ["root", "-g"], {
      execPath: "C:\\node\\node.exe",
      pathFound: null,
      pathScript: null,
      nodeScript: null,
    }),
    { command: "npm.cmd", args: ["root", "-g"], shell: true, timeoutMs: 120_000 }
  );
  // The shell fallback rejects whitespace-bearing args with a clear error.
  assert.throws(
    () =>
      invocationFor("win32", "npx", ["add", "C:\\Users\\John Doe\\skills"], {
        execPath: "C:\\node\\node.exe",
        pathFound: "C:\\stub\\npx.cmd",
        pathScript: null,
        nodeScript: null,
      }),
    /whitespace/u
  );
  assert.equal(isShellSafeArg("C:\\Users\\John Doe\\skills"), true);
  assert.equal(isShellSafeArg("x&calc"), false);
  assert.equal(isShellSafeArg("@abijith-suresh/plansplease@1.2.3"), true);
  assert.equal(invocationTimeoutMs("npm", ["view"]), 120_000);
  assert.equal(invocationTimeoutMs("npm", ["install", "-g", "x"]), 600_000);
  assert.equal(invocationTimeoutMs("npx", ["--yes"]), 300_000);
});

test("node CLI script candidates and PATH lookup follow the platform layout", async () => {
  const execPath = join("prefix", "bin", process.platform === "win32" ? "node.exe" : "node");
  const candidates = nodeCliScriptCandidates("npm", process.platform, execPath);
  assert.ok(candidates.length >= 1);
  assert.equal(
    resolveNodeCliScript("npm", process.platform, execPath, (p) => p === candidates[0]),
    candidates[0]
  );
  assert.equal(
    resolveNodeCliScript("npm", process.platform, execPath, () => false),
    undefined
  );

  await withTempDirectory("plansplease-path-lookup-", async (root) => {
    const stubDir = join(root, "stub bin");
    mkdirSync(stubDir, { recursive: true });
    const fileName = process.platform === "win32" ? "npm.cmd" : "npm";
    const file = join(stubDir, fileName);
    writeFileSync(file, "stub\n");
    if (process.platform !== "win32") chmodSync(file, 0o755);
    const found = findOnPath(
      "npm",
      process.platform,
      `${stubDir}${process.platform === "win32" ? ";" : ":"}/usr/bin`
    );
    assert.equal(found, file);
    assert.equal(findOnPath("npm", process.platform, join(root, "empty")), undefined);
  });
});

test("skill install delegates agent selection to the Skills CLI picker", () => {
  assert.equal(SKILLS_CLI_VERSION, "1.11.0");
  const base = [
    "--yes",
    "skills@1.11.0",
    "add",
    "/opt/plansplease/skills",
    "-g",
    "--skill",
    "*",
    "--copy",
    "--no-telemetry",
  ];
  // Interactive: no --agent, no -y, so the picker runs.
  assert.deepEqual(buildSkillInstallArgs("/opt/plansplease/skills", { interactive: true }), base);
  // Non-interactive always gets a bounded explicit list: universal first,
  // then stored choices (F4: replay always includes universal).
  assert.deepEqual(
    buildSkillInstallArgs("/opt/plansplease/skills", { agents: ["codex", "claude-code"], env: {} }),
    [...base, "--agent", "universal", "codex", "claude-code", "-y"]
  );
  assert.deepEqual(
    buildSkillInstallArgs("/opt/plansplease/skills", { agents: ["claude-code"], env: {} }),
    [...base, "--agent", "universal", "claude-code", "-y"]
  );
  // Clean environment, nothing stored: universal only — never bare -y.
  assert.deepEqual(buildSkillInstallArgs("/opt/plansplease/skills", { env: {} }), [
    ...base,
    "--agent",
    "universal",
    "-y",
  ]);
  assert.deepEqual(buildSkillInstallArgs("/opt/plansplease/skills", { agents: [], env: {} }), [
    ...base,
    "--agent",
    "universal",
    "-y",
  ]);
  // Host agent from env is included after universal.
  assert.deepEqual(
    buildSkillInstallArgs("/opt/plansplease/skills", { env: { CODEX_SANDBOX: "1" } }),
    [...base, "--agent", "universal", "codex", "-y"]
  );
  // Malformed stored values are filtered; '*' can never become an agent id.
  assert.deepEqual(boundedSkillAgentIds({ storedAgents: ["*", "Bad Id", "codex", "codex"] }), [
    "universal",
    "codex",
  ]);
  assert.equal(detectHostAgent({ CLAUDECODE: "1" }), "claude-code");
  assert.equal(detectHostAgent({ CLAUDE_CODE_ENTRYPOINT: "cli" }), "claude-code");
  assert.equal(detectHostAgent({ CODEX_HOME: "/x" }), "codex");
  assert.equal(detectHostAgent({ OPENCODE_CONFIG: "x" }), "opencode");
  assert.equal(detectHostAgent({ AI_AGENT: "opencode" }), "opencode");
  assert.equal(detectHostAgent({ COPILOT_MODEL: "gpt" }), "github-copilot");
  assert.equal(detectHostAgent({}), undefined);
  // No non-interactive path yields a bare -y or a '*' agent.
  for (const args of [
    buildSkillInstallArgs("/opt/plansplease/skills", { env: {} }),
    buildSkillInstallArgs("/opt/plansplease/skills", { agents: ["*"], env: { CODEX_X: "1" } }),
  ]) {
    const agentStart = args.indexOf("--agent");
    assert.ok(agentStart > 0, args.join(" "));
    const agents = args.slice(agentStart + 1, args.indexOf("-y"));
    assert.ok(agents.length > 0, args.join(" "));
    assert.ok(
      agents.every((id) => /^[a-z0-9][a-z0-9-]*$/u.test(id) && id !== "*"),
      args.join(" ")
    );
  }
  assert.deepEqual(buildSkillRemoveArgs(), [
    "--yes",
    "skills@1.11.0",
    "remove",
    "plansplease",
    "create-html",
    "-g",
    "-y",
    "--no-telemetry",
  ]);
});

test("the Skills CLI lock path mirrors $XDG_STATE_HOME or ~/.agents", () => {
  assert.equal(
    skillLockPath({ XDG_STATE_HOME: "/state" }, "/home/user"),
    join("/state", "skills", ".skill-lock.json")
  );
  assert.equal(skillLockPath({}, "/home/user"), join("/home/user", ".agents", ".skill-lock.json"));
  assert.equal(
    skillLockPath({ XDG_STATE_HOME: "" }, "/home/user"),
    join("/home/user", ".agents", ".skill-lock.json")
  );
});

test("directory comparison sorts file lists and compares bytes", async () => {
  await withTempDirectory("plansplease-dir-match-", async (root) => {
    const left = join(root, "left");
    const right = join(root, "right");
    mkdirSync(join(left, "sub"), { recursive: true });
    mkdirSync(join(right, "sub"), { recursive: true });
    writeFileSync(join(left, "b.txt"), "b");
    writeFileSync(join(left, "sub", "a.txt"), "a");
    writeFileSync(join(right, "sub", "a.txt"), "a");
    writeFileSync(join(right, "b.txt"), "b");
    assert.equal(directoriesMatch(left, right), true);
    writeFileSync(join(right, "b.txt"), "changed");
    assert.equal(directoriesMatch(left, right), false);
    writeFileSync(join(right, "b.txt"), "b");
    writeFileSync(join(right, "extra.txt"), "x");
    assert.equal(directoriesMatch(left, right), false);
    assert.equal(directoriesMatch(left, join(root, "missing")), false);
    assert.equal(bundledSkillsMatchCanonical(join(root, "missing"), right), false);
  });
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
  stderrIsTTY: true,
  hasStoredPreference: false,
  exitCode: 0,
  ...overrides,
});

test("the first-run prompt is gated on TTYs, CI, agent env, flags, env var and stored preference", () => {
  assert.equal(shouldPromptForSkill(promptGate()), true);
  assert.equal(shouldPromptForSkill(promptGate({ stdinIsTTY: false })), false);
  assert.equal(shouldPromptForSkill(promptGate({ stdoutIsTTY: false })), false);
  assert.equal(shouldPromptForSkill(promptGate({ stderrIsTTY: false })), false);
  assert.equal(shouldPromptForSkill(promptGate({ env: { CI: "true" } })), false);
  for (const value of ["1", "true", "yes", "TRUE", " Yes "]) {
    assert.equal(
      shouldPromptForSkill(promptGate({ env: { [NO_SKILL_PROMPT_ENV]: value } })),
      false,
      value
    );
  }
  assert.equal(shouldPromptForSkill(promptGate({ env: { [NO_SKILL_PROMPT_ENV]: "0" } })), true);
  for (const env of [
    { CLAUDECODE: "1" },
    { CLAUDE_CODE: "1" },
    { CLAUDE_CODE_ENTRYPOINT: "cli" },
    { CODEX_SANDBOX: "seatbelt" },
    { OPENCODE: "1" },
    { OPENCODE_CONFIG: "x" },
    { AI_AGENT: "something" },
    { GEMINI_CLI: "1" },
    { CURSOR_AGENT: "1" },
    { CURSOR_TRACE_ID: "abc" },
    { COPILOT_MODEL: "gpt-5" },
    { COPILOT_ALLOW_ALL: "true" },
    { COPILOT_GITHUB_TOKEN: "token" },
    { ANTIGRAVITY_AGENT: "1" },
    { AUGMENT_AGENT: "1" },
    { REPL_ID: "r1" },
    { AIDER_MODEL: "gpt" },
  ]) {
    assert.equal(shouldPromptForSkill(promptGate({ env })), false, JSON.stringify(env));
    assert.equal(isInsideCodingAgent(env), true, JSON.stringify(env));
  }
  assert.equal(isInsideCodingAgent({ CODEX: "not-a-prefix-match" }), false);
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
  assert.equal(shouldPromptForSkill(promptGate({ args: ["build-info"] })), false);
  assert.equal(shouldPromptForSkill(promptGate({ args: ["stop"] })), false);
});

test("prompt answers default to yes and only y or yes accept", () => {
  for (const answer of ["", " ", "y", "Y", "yes", " YES "]) {
    assert.equal(parseSkillPromptAnswer(answer), true, JSON.stringify(answer));
  }
  for (const answer of ["n", "N", "no", "never", "maybe"]) {
    assert.equal(parseSkillPromptAnswer(answer), false, JSON.stringify(answer));
  }
  assert.equal(
    SKILL_PROMPT_QUESTION,
    "Install the plansplease agent skill so your coding agents know how to use plansplease? You'll choose which agents next. [Y/n] "
  );
});

test("skill status is decided from disk, not the preference alone", () => {
  const recorded = {
    choice: "installed" as const,
    version: cliVersion,
    at: "2026-12-15T00:00:00.000Z",
    agents: ["codex"],
  };
  assert.deepEqual(skillStatus(recorded, cliVersion, true), {
    installed: true,
    installedVersion: cliVersion,
    cliVersion,
    upToDate: true,
    agents: ["codex"],
    canonicalSkillMatchesBundled: true,
    preference: recorded,
  });
  // Recorded but not on disk: not installed, and no installed version.
  const missing = skillStatus(recorded, cliVersion, false);
  assert.equal(missing.installed, false);
  assert.equal(missing.installedVersion, null);
  assert.equal(missing.upToDate, false);
  assert.equal(missing.canonicalSkillMatchesBundled, false);
  assert.equal(missing.preference?.choice, "installed");
  // On disk (byte-matching) without a recorded choice: installed.
  const manual = skillStatus(null, cliVersion, true);
  assert.equal(manual.installed, true);
  assert.equal(manual.installedVersion, cliVersion);
  assert.equal(manual.upToDate, true);
  assert.deepEqual(manual.agents, []);
});

test("the prompt stores declined, installs interactively on explicit yes, and stores nothing on EOF, timeout or failure", async () => {
  await withTempDirectory("plansplease-prompt-", async (root) => {
    const makeDeps = (
      inherit: NonNullable<SkillCommandDeps["inherit"]>
    ): {
      readonly deps: SkillCommandDeps;
      readonly appDataDir: string;
      readonly homeDir: string;
    } => {
      const appDataDir = join(root, `data-${Math.random().toString(36).slice(2)}`);
      const homeDir = join(root, `home-${Math.random().toString(36).slice(2)}`);
      mkdirSync(homeDir, { recursive: true });
      return {
        appDataDir,
        homeDir,
        deps: {
          version: cliVersion,
          skillsDir: join(packageRoot, "skills"),
          appDataDir,
          homeDir,
          platform: "linux",
          stdinIsTTY: true,
          stdoutIsTTY: true,
          env: {},
          inherit,
        },
      };
    };

    // Explicit "no" stores declined.
    {
      const { deps, appDataDir } = makeDeps(async () => 0);
      await runSkillPrompt({ deps, ask: async () => "n\n" });
      const stored = await readSkillPreference(appDataDir);
      assert.equal(stored?.choice, "declined");
      assert.equal(stored?.version, cliVersion);
    }

    // Explicit Enter (empty answer) installs interactively: no --agent, no
    // -y, and the picked agents are read back from the Skills lock file.
    {
      let seenArgs: readonly string[] = [];
      const homeDirHolder: { value: string } = { value: "" };
      const { deps, appDataDir, homeDir } = makeDeps(async (invocation) => {
        seenArgs = invocation.args;
        const lockPath = skillLockPath({}, homeDirHolder.value);
        mkdirSync(dirname(lockPath), { recursive: true });
        writeFileSync(
          lockPath,
          JSON.stringify({
            version: 3,
            skills: { plansplease: { updatedAt: "2026-12-15T00:00:00.000Z" } },
            lastSelectedAgents: ["codex"],
          })
        );
        return 0;
      });
      homeDirHolder.value = homeDir;
      await runSkillPrompt({ deps, ask: async () => "" });
      assert.ok(!seenArgs.includes("--agent"), seenArgs.join(" "));
      assert.ok(!seenArgs.includes("-y"), seenArgs.join(" "));
      const stored = await readSkillPreference(appDataDir);
      assert.equal(stored?.choice, "installed");
      assert.deepEqual(stored?.agents, ["codex"]);
    }

    // EOF (ask rejects, as readline does on close) stores nothing.
    {
      const { deps, appDataDir } = makeDeps(async () => 0);
      await runSkillPrompt({
        deps,
        ask: async () => {
          throw new Error("readline closed");
        },
      });
      assert.equal(await readSkillPreference(appDataDir), null);
    }

    // Timeout stores nothing.
    {
      const { deps, appDataDir } = makeDeps(async () => 0);
      await runSkillPrompt({
        deps,
        ask: () => new Promise<string>(() => undefined),
        timeoutMs: 25,
      });
      assert.equal(await readSkillPreference(appDataDir), null);
    }

    // Failed install stores nothing and hints once.
    {
      const { deps, appDataDir } = makeDeps(async () => {
        throw new Error("offline");
      });
      const hints: string[] = [];
      await runSkillPrompt({
        deps,
        ask: async () => "y",
        notify: (message) => hints.push(message),
      });
      assert.equal(await readSkillPreference(appDataDir), null);
      assert.deepEqual(hints, [
        "Could not install the plansplease agent skill. Run `plansplease skill install` later.\n",
      ]);
    }

    // Cancelled picker: the Skills CLI exits 0 but installs nothing (the
    // lock entry does not change), so nothing is stored.
    {
      const { deps, appDataDir } = makeDeps(async () => 0);
      const hints: string[] = [];
      await runSkillPrompt({
        deps,
        ask: async () => "y",
        notify: (message) => hints.push(message),
      });
      assert.equal(await readSkillPreference(appDataDir), null);
      assert.equal(hints.length, 1);
    }

    // Direct install with a cancelled picker fails non-zero, stores nothing.
    {
      const { deps, appDataDir } = makeDeps(async () => 0);
      await assert.rejects(installBundledSkill(deps, "inherit"), /cancelled/u);
      assert.equal(await readSkillPreference(appDataDir), null);
    }

    // Unchanged lastSelectedAgents (entry updated, agents same) stores [].
    {
      const { deps, appDataDir, homeDir } = makeDeps(async () => {
        const lockPath = skillLockPath({}, homeDir);
        writeFileSync(
          lockPath,
          JSON.stringify({
            version: 3,
            skills: { plansplease: { updatedAt: "2026-12-15T01:00:00.000Z" } },
            lastSelectedAgents: ["codex"],
          })
        );
        return 0;
      });
      const lockPath = skillLockPath({}, homeDir);
      mkdirSync(dirname(lockPath), { recursive: true });
      writeFileSync(
        lockPath,
        JSON.stringify({
          version: 3,
          skills: { plansplease: { updatedAt: "2026-12-15T00:00:00.000Z" } },
          lastSelectedAgents: ["codex"],
        })
      );
      await runSkillPrompt({ deps, ask: async () => "y" });
      const stored = await readSkillPreference(appDataDir);
      assert.equal(stored?.choice, "installed");
      assert.equal(stored?.agents, undefined);
    }
  });
});

test("a re-sorted but unchanged lock entry counts as cancelled, a changed entry as landed", async () => {
  await withTempDirectory("plansplease-lock-order-", async (root) => {
    // A pre-existing entry as Skills <=1.9 wrote it: keys in reverse order,
    // including a nested object. Skills 1.10+ re-sorts the whole lock when
    // the agent picker is submitted, before the final confirm.
    const unsortedLock = `{
  "version": 3,
  "skills": {
    "plansplease": {
      "updatedAt": "2026-12-15T00:00:00.000Z",
      "sourceType": "local",
      "source": "plansplease",
      "skillFolderHash": "abc123",
      "meta": { "zeta": 1, "alpha": 2 },
      "installedAt": "2026-01-01T00:00:00.000Z"
    }
  },
  "lastSelectedAgents": ["codex"]
}
`;
    // The same content with every object's keys sorted.
    const sortedLock = (updatedAt: string): string => `{
  "lastSelectedAgents": ["codex"],
  "skills": {
    "plansplease": {
      "installedAt": "2026-01-01T00:00:00.000Z",
      "meta": { "alpha": 2, "zeta": 1 },
      "skillFolderHash": "abc123",
      "source": "plansplease",
      "sourceType": "local",
      "updatedAt": "${updatedAt}"
    }
  },
  "version": 3
}
`;
    const makeDeps = (
      afterLock: string
    ): { readonly deps: SkillCommandDeps; readonly appDataDir: string } => {
      const suffix = Math.random().toString(36).slice(2);
      const appDataDir = join(root, `data-${suffix}`);
      const homeDir = join(root, `home-${suffix}`);
      const lockPath = skillLockPath({}, homeDir);
      mkdirSync(dirname(lockPath), { recursive: true });
      writeFileSync(lockPath, unsortedLock);
      return {
        appDataDir,
        deps: {
          version: cliVersion,
          skillsDir: join(packageRoot, "skills"),
          appDataDir,
          homeDir,
          platform: "linux",
          stdinIsTTY: true,
          stdoutIsTTY: true,
          env: {},
          // The Skills CLI exits 0 after re-sorting the lock, then the
          // user cancels at the confirm step: nothing is installed.
          inherit: async () => {
            writeFileSync(lockPath, afterLock);
            return 0;
          },
        },
      };
    };

    // Only the key order changed: treated as cancelled, nothing stored.
    {
      const { deps, appDataDir } = makeDeps(sortedLock("2026-12-15T00:00:00.000Z"));
      await assert.rejects(installBundledSkill(deps, "inherit"), /cancelled/u);
      assert.equal(await readSkillPreference(appDataDir), null);
    }

    // A genuinely changed entry (new updatedAt) still counts as landed.
    {
      const { deps, appDataDir } = makeDeps(sortedLock("2026-12-15T01:00:00.000Z"));
      await installBundledSkill(deps, "inherit");
      const stored = await readSkillPreference(appDataDir);
      assert.equal(stored?.choice, "installed");
      assert.equal(stored?.version, cliVersion);
    }
  });
});

test("LastSelectedAgents are read tolerantly from the lock file", async () => {
  await withTempDirectory("plansplease-lock-", async (root) => {
    const lockPath = join(root, ".skill-lock.json");
    assert.deepEqual(await readLastSelectedAgents(lockPath), []);
    writeFileSync(lockPath, "not json");
    assert.deepEqual(await readLastSelectedAgents(lockPath), []);
    writeFileSync(
      lockPath,
      JSON.stringify({
        lastSelectedAgents: ["codex", "codex", 42, "", "Bad_Agent", "x y", "*", "claude-code"],
      })
    );
    assert.deepEqual(await readLastSelectedAgents(lockPath), ["codex", "claude-code"]);
  });
});

const STUB_SOURCE = [
  "import { appendFileSync, chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';",
  "import { basename, dirname, join } from 'node:path';",
  "const tool = basename(process.argv[1] ?? '').startsWith('npx') ? 'npx' : 'npm';",
  "const args = process.argv.slice(2);",
  "appendFileSync(process.env.FAKE_TOOL_LOG, JSON.stringify({ tool, args }) + '\\n');",
  "const exitWith = (code, stdout = '', stderr = '') => { if (stdout) process.stdout.write(stdout); if (stderr) process.stderr.write(stderr); process.exit(code); };",
  "if (tool === 'npx') {",
  "  const code = Number(process.env.FAKE_NPX_EXIT ?? '0');",
  "  if (code !== 0) exitWith(code, '', 'fake npx failure\\n');",
  "  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';",
  "  const addIndex = args.indexOf('add');",
  "  if (addIndex >= 0) {",
  "    const bundled = args[addIndex + 1];",
  "    for (const name of ['plansplease', 'create-html']) {",
  "      const dir = join(home, '.agents', 'skills', name);",
  "      mkdirSync(dirname(dir), { recursive: true });",
  "      cpSync(join(bundled, name), dir, { recursive: true });",
  "    }",
  "    if (process.env.FAKE_NPX_NO_LOCK !== '1') {",
  "      const lockPath = process.env.XDG_STATE_HOME ? join(process.env.XDG_STATE_HOME, 'skills', '.skill-lock.json') : join(home, '.agents', '.skill-lock.json');",
  "      mkdirSync(dirname(lockPath), { recursive: true });",
  "      let lock = {};",
  "      try { lock = JSON.parse(readFileSync(lockPath, 'utf8')); } catch {}",
  "      lock.skills ??= {};",
  "      const now = new Date().toISOString();",
  "      lock.skills.plansplease = { updatedAt: now };",
  "      lock.skills['create-html'] = { updatedAt: now };",
  "      writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\\n');",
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
  "    process.stdout.write('added 1 package in 1s\\n');",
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
  "if (args[0] === '--version') {",
  "  process.stdout.write('plansplease ' + (process.env.FAKE_INSTALLED_VERSION ?? process.env.FAKE_TARGET_VERSION) + '\\n');",
  "  process.exit(0);",
  "}",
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
  readonly runWithEnv: (extra: NodeJS.ProcessEnv, ...args: string[]) => SpawnSyncReturns<string>;
  readonly readLog: () => readonly { readonly tool: string; readonly args: readonly string[] }[];
  readonly resetLog: () => void;
  readonly cleanup: () => Promise<void>;
}>;

const withFakeTools = async (
  targetVersion: string,
  options: Readonly<{ readonly globalInstall?: boolean; readonly spaced?: boolean }> = {},
  callback: (tools: FakeTools) => Promise<void>
): Promise<void> => {
  const root = await mkdtemp(
    join(tmpdir(), options.spaced === true ? "plansplease fake tools-" : "plansplease-fake-tools-")
  );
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
    // The stub lives where the CLI resolves npm-cli.js/npx-cli.js: sibling
    // to the stub npm/npx shims on PATH (Windows layout), or under lib/
    // next to them (POSIX layout). The shims themselves are PATH markers.
    const cliScriptDir =
      process.platform === "win32"
        ? join(stubDir, "node_modules", "npm", "bin")
        : join(root, "lib", "node_modules", "npm", "bin");
    mkdirSync(cliScriptDir, { recursive: true });
    for (const name of ["npm", "npx"]) {
      writeFileSync(join(cliScriptDir, `${name}-cli.js`), STUB_SOURCE);
    }
    if (process.platform === "win32") {
      for (const name of ["npm", "npx"]) {
        writeFileSync(
          join(stubDir, `${name}.cmd`),
          `@echo off\r\n${nodePath} ${JSON.stringify(join(cliScriptDir, `${name}-cli.js`))} %*\r\n`
        );
      }
    } else {
      for (const name of ["npm", "npx"]) {
        const wrapper = join(stubDir, name);
        writeFileSync(
          wrapper,
          `#!/bin/sh\nexec ${nodePath} ${JSON.stringify(join(cliScriptDir, `${name}-cli.js`))} "$@"\n`
        );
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
    // Hermetic agent environment: host-agent detection must not depend on
    // whichever coding agent happens to run the test suite.
    for (const key of Object.keys(environment)) {
      if (
        key === "CLAUDECODE" ||
        key === "CLAUDE_CODE" ||
        key.startsWith("CLAUDE_CODE_") ||
        key.startsWith("CODEX_") ||
        key.startsWith("OPENCODE") ||
        key === "AI_AGENT" ||
        key.startsWith("COPILOT_") ||
        key === "GEMINI_CLI" ||
        key.startsWith("CURSOR_") ||
        key.startsWith("AIDER_") ||
        key === "ANTIGRAVITY_AGENT" ||
        key === "AUGMENT_AGENT" ||
        key === "REPL_ID"
      ) {
        delete environment[key];
      }
    }
    const tools: FakeTools = {
      root,
      home,
      appDataDir: join(home, "data"),
      logPath,
      environment,
      run: (...args: string[]) =>
        spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: environment }),
      runWithEnv: (extra, ...args: string[]) =>
        spawnSync(process.execPath, [cli, ...args], {
          encoding: "utf8",
          env: { ...environment, ...extra },
        }),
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

const seedPreference = (tools: FakeTools, preference: Readonly<Record<string, unknown>>): void => {
  mkdirSync(tools.appDataDir, { recursive: true });
  writeFileSync(
    join(tools.appDataDir, "preferences.json"),
    `${JSON.stringify({ skill: preference }, null, 2)}\n`
  );
};

test("skill install, status and remove round-trip through preferences.json without touching settings.json", async () => {
  await withFakeTools(newerVersion(), {}, async (tools) => {
    const capped = tools.run("config", "set", "storage-cap", "1GiB");
    assert.equal(capped.status, 0, capped.stderr);
    seedPreference(tools, {
      choice: "declined",
      version: cliVersion,
      at: "2026-01-01T00:00:00.000Z",
      agents: ["codex"],
    });

    const before = tools.run("skill", "status", "--json");
    assert.equal(before.status, 0, before.stderr);
    assert.deepEqual(JSON.parse(before.stdout), {
      installed: false,
      installedVersion: null,
      cliVersion,
      upToDate: false,
      agents: ["codex"],
      canonicalSkillMatchesBundled: false,
      preference: {
        choice: "declined",
        version: cliVersion,
        at: "2026-01-01T00:00:00.000Z",
        agents: ["codex"],
      },
    });

    tools.resetLog();
    const installed = tools.run("skill", "install", "--json");
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(installed.stderr, "");
    const installedJson = JSON.parse(installed.stdout);
    assert.equal(installedJson.installed, true);
    assert.equal(installedJson.preference.choice, "installed");
    assert.deepEqual(installedJson.preference.agents, ["universal", "codex"]);
    assert.deepEqual(tools.readLog(), [
      {
        tool: "npx",
        args: [
          "--yes",
          `skills@${SKILLS_CLI_VERSION}`,
          "add",
          resolve(packageRoot, "skills"),
          "-g",
          "--skill",
          "*",
          "--copy",
          "--no-telemetry",
          "--agent",
          "universal",
          "codex",
          "-y",
        ],
      },
    ]);
    // settings.json is left exactly as older CLIs expect it: limits only.
    assert.deepEqual(JSON.parse(readFileSync(join(tools.appDataDir, "settings.json"), "utf8")), {
      capBytes: 1024 ** 3,
    });
    const preferences = JSON.parse(
      readFileSync(join(tools.appDataDir, "preferences.json"), "utf8")
    );
    assert.equal(preferences.skill.choice, "installed");
    assert.deepEqual(preferences.skill.agents, ["universal", "codex"]);

    const status = tools.run("skill", "status", "--json");
    assert.equal(status.status, 0, status.stderr);
    assert.deepEqual(JSON.parse(status.stdout), {
      installed: true,
      installedVersion: cliVersion,
      cliVersion,
      upToDate: true,
      agents: ["universal", "codex"],
      canonicalSkillMatchesBundled: true,
      preference: preferences.skill,
    });
    assert.match(tools.run("skill", "status").stdout, /agent skill installed/u);

    // Tampering with the canonical copy flips installed to false on disk,
    // even though the preference still says installed.
    const canonicalSkill = join(tools.home, ".agents", "skills", "plansplease", "SKILL.md");
    writeFileSync(canonicalSkill, `${readFileSync(canonicalSkill, "utf8")}tampered\n`);
    const tampered = tools.run("skill", "status", "--json");
    assert.equal(JSON.parse(tampered.stdout).installed, false);
    assert.equal(JSON.parse(tampered.stdout).canonicalSkillMatchesBundled, false);
    assert.equal(JSON.parse(tampered.stdout).preference.choice, "installed");

    tools.resetLog();
    const removed = tools.run("skill", "remove", "--json");
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(JSON.parse(removed.stdout).installed, false);
    assert.equal(JSON.parse(removed.stdout).preference.choice, "declined");
    assert.equal(Object.hasOwn(JSON.parse(removed.stdout).preference, "agents"), false);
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
          "--no-telemetry",
        ],
      },
    ]);
    assert.equal(existsSync(join(tools.home, ".agents", "skills", "plansplease")), false);
    assert.match(tools.run("skill").stdout, /not installed \(declined\)/u);
    // The limit survives the whole round-trip.
    assert.deepEqual(JSON.parse(readFileSync(join(tools.appDataDir, "settings.json"), "utf8")), {
      capBytes: 1024 ** 3,
    });
  });
});

test("a clean-home non-interactive install uses bounded agents, never bare -y or '*'", async () => {
  await withFakeTools(newerVersion(), {}, async (tools) => {
    // Scrub any host-agent variables the test runner itself may carry.
    const scrubbed: NodeJS.ProcessEnv = {};
    for (const key of [
      "CLAUDECODE",
      "CLAUDE_CODE",
      "CODEX_HOME",
      "OPENCODE",
      "AI_AGENT",
      "COPILOT_MODEL",
    ]) {
      scrubbed[key] = undefined;
    }
    const installed = tools.runWithEnv(scrubbed, "skill", "install", "--json");
    assert.equal(installed.status, 0, installed.stderr);
    const log = tools.readLog();
    assert.equal(log.length, 1);
    assert.deepEqual(log[0]?.args, [
      "--yes",
      `skills@${SKILLS_CLI_VERSION}`,
      "add",
      resolve(packageRoot, "skills"),
      "-g",
      "--skill",
      "*",
      "--copy",
      "--no-telemetry",
      "--agent",
      "universal",
      "-y",
    ]);
  });
});

test("a cancelled skills install stores nothing and exits non-zero", async () => {
  await withFakeTools(newerVersion(), {}, async (tools) => {
    const result = tools.runWithEnv({ FAKE_NPX_NO_LOCK: "1" }, "skill", "install", "--json");
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    const error = JSON.parse(result.stderr).error;
    assert.equal(error.code, "SkillCommandError");
    assert.match(error.message, /cancelled/u);
    assert.equal(existsSync(join(tools.appDataDir, "preferences.json")), false);
  });
});

test("skill install and update detection work from spaced paths", async () => {
  await withFakeTools(newerVersion(), { spaced: true }, async (tools) => {
    const installed = tools.run("skill", "install", "--json");
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(JSON.parse(installed.stdout).installed, true);
    assert.equal(
      existsSync(join(tools.home, ".agents", "skills", "plansplease", "SKILL.md")),
      true
    );
    // The global root itself contains spaces; parsing it must not truncate.
    const check = tools.run("update", "--check", "--json");
    assert.equal(check.status, 0, check.stderr);
    assert.equal(JSON.parse(check.stdout).installMethod, "global-npm");
  });
});

test("a failed skill install stores nothing and exits 1", async () => {
  await withFakeTools(newerVersion(), {}, async (tools) => {
    const result = tools.runWithEnv({ FAKE_NPX_EXIT: "3" }, "skill", "install", "--json");
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    const error = JSON.parse(result.stderr).error;
    assert.equal(error.code, "SkillCommandError");
    assert.match(error.message, /Could not install the plansplease agent skill/u);
    assert.equal(existsSync(join(tools.appDataDir, "preferences.json")), false);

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

test("a preference write failure is a friendly one-line error, not a stack trace", async () => {
  await withFakeTools(newerVersion(), {}, async (tools) => {
    // The data directory path is a regular file, so preferences cannot be saved.
    writeFileSync(tools.appDataDir, "not a directory");
    const result = tools.run("skill", "install", "--json");
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    const error = JSON.parse(result.stderr).error;
    assert.equal(error.code, "SkillCommandError");
    assert.match(error.message, /Could not save plansplease preferences/u);
    assert.doesNotMatch(result.stderr, /\n\s+at\s/u);
  });
});

test("update --check is read-only, reports installMethod, and exits 0", async () => {
  const target = newerVersion();
  await withFakeTools(target, {}, async (tools) => {
    const result = tools.run("update", "--check", "--json");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), {
      from: cliVersion,
      to: target,
      channel: installedChannel,
      updateAvailable: true,
      installMethod: "global-npm",
    });
    assert.deepEqual(tools.readLog(), [
      { tool: "npm", args: ["view", `${PACKAGE_NAME}@${installedTag}`, "version"] },
      { tool: "npm", args: ["root", "-g"] },
    ]);
    const text = tools.run("update", "--check");
    assert.equal(text.status, 0, text.stderr);
    assert.match(
      text.stdout,
      new RegExp(
        `Update available: plansplease ${cliVersion} → ${target} \\(${installedChannel}\\)`,
        "u"
      )
    );
    assert.match(text.stdout, /Install method: global-npm/u);

    tools.resetLog();
    const devTarget = `${target}-dev.20261215.1`;
    const devResult = tools.runWithEnv(
      { FAKE_TARGET_VERSION: devTarget },
      "update",
      "--check",
      "--json",
      "--channel",
      "dev"
    );
    assert.equal(devResult.status, 0, devResult.stderr);
    assert.deepEqual(JSON.parse(devResult.stdout), {
      from: cliVersion,
      to: devTarget,
      channel: "dev",
      updateAvailable: true,
      installMethod: "global-npm",
    });
    assert.deepEqual(tools.readLog(), [
      { tool: "npm", args: ["view", `${PACKAGE_NAME}@dev`, "version"] },
      { tool: "npm", args: ["root", "-g"] },
    ]);
  });

  // Unsupported install method: still exit 0, with a refusal note.
  await withFakeTools(target, { globalInstall: false }, async (tools) => {
    const result = tools.run("update", "--check", "--json");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      from: cliVersion,
      to: target,
      channel: installedChannel,
      updateAvailable: true,
      installMethod: "unsupported",
      note: "An update would be refused because this is not a global npm installation (unsupported-install).",
    });
  });

  // Placeholder: exit 0 with a note, never refused.
  await withFakeTools("0.0.0-dev.20261215.1", {}, async (tools) => {
    const result = tools.run("update", "--check", "--json");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      from: cliVersion,
      to: "0.0.0-dev.20261215.1",
      channel: installedChannel,
      updateAvailable: false,
      installMethod: "global-npm",
      note: "An update would be refused because 0.0.0-dev.20261215.1 looks like a placeholder release (no-stable-release).",
    });
  });

  // Older target: exit 0 with a downgrade note.
  const older = olderVersion();
  await withFakeTools(older, {}, async (tools) => {
    const result = tools.run("update", "--check", "--json");
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.updateAvailable, false);
    assert.equal(parsed.installMethod, "global-npm");
    assert.match(parsed.note, /\(downgrade\)/u);
  });

  // A failed lookup is the only --check failure.
  await withFakeTools("not-a-version", {}, async (tools) => {
    const result = tools.run("update", "--check", "--json");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: false,
      channel: installedChannel,
      from: cliVersion,
      to: null,
      updated: false,
      skillRefreshed: false,
      code: "update-check-failed",
    });
  });
});

test("update refuses placeholder and implicit downgrade targets with distinct codes", async () => {
  await withFakeTools("0.0.0-dev.20261215.1", {}, async (tools) => {
    const result = tools.run("update", "--json");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: false,
      channel: installedChannel,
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
      channel: installedChannel,
      from: cliVersion,
      to: older,
      updated: false,
      skillRefreshed: false,
      code: "downgrade",
    });
    assert.equal(
      tools.readLog().some((entry) => entry.args[0] === "install"),
      false
    );
  });
});

test("update refuses a non-global install with the exact npm command", async () => {
  const target = newerVersion();
  await withFakeTools(target, { globalInstall: false }, async (tools) => {
    const result = tools.run("update", "--json");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: false,
      channel: installedChannel,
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

test("update installs the exact target, verifies the shim and refreshes the skill, with clean JSON stdout", async () => {
  const target = newerVersion();
  await withFakeTools(target, {}, async (tools) => {
    seedPreference(tools, {
      choice: "installed",
      version: "0.0.1",
      at: "2026-01-01T00:00:00.000Z",
      agents: ["codex"],
    });
    const result = tools.run("update", "--json");
    assert.equal(result.status, 0, result.stderr);
    // The fake npm install echoes a line; in JSON mode it must be captured,
    // so stdout is exactly one JSON object.
    assert.equal(result.stdout.trim().split("\n").length, 1);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: true,
      channel: installedChannel,
      from: cliVersion,
      to: target,
      updated: true,
      skillRefreshed: true,
    });
    const log = tools.readLog();
    assert.deepEqual(
      log.filter((entry) => entry.tool === "npm").map((entry) => entry.args),
      [
        ["view", `${PACKAGE_NAME}@${installedTag}`, "version"],
        ["root", "-g"],
        ["install", "-g", `${PACKAGE_NAME}@${target}`],
        ["prefix", "-g"],
      ]
    );
    const installIndex = log.findIndex((entry) => entry.args[0] === "install");
    const versionIndex = log.findIndex(
      (entry) => entry.tool === "installed-binary" && entry.args[0] === "--version"
    );
    const refreshIndex = log.findIndex(
      (entry) => entry.tool === "installed-binary" && entry.args[0] === "skill"
    );
    assert.ok(installIndex >= 0 && versionIndex > installIndex && refreshIndex > versionIndex);
    assert.deepEqual(log[refreshIndex]?.args, ["skill", "install"]);
  });
});

test("update text mode inherits the npm install output", async () => {
  const target = newerVersion();
  await withFakeTools(target, {}, async (tools) => {
    const result = tools.run("update");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /added 1 package in 1s/u);
    assert.match(
      result.stdout,
      new RegExp(`plansplease updated ${cliVersion} → ${target} \\(${installedChannel}\\)`, "u")
    );
  });
});

test("a failed skill refresh after a successful update warns but still succeeds", async () => {
  const target = newerVersion();
  await withFakeTools(target, {}, async (tools) => {
    seedPreference(tools, {
      choice: "installed",
      version: "0.0.1",
      at: "2026-01-01T00:00:00.000Z",
      agents: ["codex"],
    });
    const result = tools.runWithEnv({ FAKE_SKILL_REFRESH_EXIT: "1" }, "update", "--json");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: true,
      channel: installedChannel,
      from: cliVersion,
      to: target,
      updated: true,
      skillRefreshed: false,
    });
    assert.match(result.stderr, /could not be refreshed/u);
  });
});

test("update refreshes a manually installed skill even without a stored preference", async () => {
  const target = newerVersion();
  await withFakeTools(target, {}, async (tools) => {
    for (const name of ["plansplease", "create-html"]) {
      cpSync(join(packageRoot, "skills", name), join(tools.home, ".agents", "skills", name), {
        recursive: true,
      });
    }
    assert.equal(await readSkillPreference(tools.appDataDir), null);
    const result = tools.run("update", "--json");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).skillRefreshed, true);
  });
});

test("update refuses with stop-failed when the running daemon cannot be stopped", async () => {
  await withTempDirectory("plansplease-stop-fail-", async (root) => {
    const realPackage = join(root, "pkg");
    const globalRoot = join(root, "lib", "node_modules");
    mkdirSync(realPackage, { recursive: true });
    mkdirSync(join(globalRoot, "@abijith-suresh"), { recursive: true });
    symlinkSync(
      realPackage,
      join(globalRoot, "@abijith-suresh", "plansplease"),
      process.platform === "win32" ? "junction" : "dir"
    );
    const target = newerVersion();
    const calls: string[][] = [];
    const callTimeouts: (number | undefined)[] = [];
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const application = {
      inspect: () =>
        Effect.succeed({
          state: "running" as const,
          pid: 1234,
          host: "127.0.0.1",
          port: 4777,
          startedAt: 1,
        }),
      stop: () => Effect.fail(new Error("shutdown timeout")),
      start: () => Effect.fail(new Error("should not be called")),
    } as unknown as LocalApplication;
    const code = await Effect.runPromise(
      runUpdateCommand(
        application,
        ["--json"],
        (message) => {
          stdoutChunks.push(String(message));
        },
        {
          version: cliVersion,
          packageRoot: realPackage,
          appDataDir: join(root, "data"),
          homeDir: join(root, "home"),
          stderr: (message) => stderrChunks.push(message),
          capture: async (invocation) => {
            calls.push([...invocation.args]);
            callTimeouts.push(invocation.timeoutMs);
            const flat = invocation.args.join(" ");
            if (flat.includes("view")) return { code: 0, stdout: `${target}\n`, stderr: "" };
            if (flat.includes("root")) return { code: 0, stdout: `${globalRoot}\n`, stderr: "" };
            return { code: 0, stdout: "", stderr: "" };
          },
          inherit: async () => 0,
        }
      )
    );
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(stdoutChunks.join("")), {
      ok: false,
      channel: installedChannel,
      from: cliVersion,
      to: target,
      updated: false,
      skillRefreshed: false,
      code: "stop-failed",
    });
    assert.match(stderrChunks.join(""), /Stop it with Ctrl\+C there, then run update again\./u);
    assert.equal(
      calls.some((args) => args.includes("install")),
      false
    );
    // The npm view lookup carries the 120s timeout.
    const viewIndex = calls.findIndex((args) => args.includes("view"));
    assert.ok(viewIndex >= 0);
    assert.equal(callTimeouts[viewIndex], 120_000);
  });
});

test("update stops a running daemon through the existing stop path first", async () => {
  const target = newerVersion();
  await withFakeTools(target, {}, async (tools) => {
    const { runtimeDir, executeInFixture, cleanup } = await createLocalFixture(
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
    } finally {
      await cleanup();
    }
  });
});

for (const scenario of [
  { name: "install", code: "install-failed", extra: { FAKE_INSTALL_EXIT: "1" } },
  { name: "verify", code: "verify-failed", extra: { FAKE_INSTALLED_VERSION: "0.0.1" } },
] as const) {
  test(`a failed ${scenario.name} relaunches the daemon and prints the recovery command`, async () => {
    const target = newerVersion();
    await withFakeTools(target, {}, async (tools) => {
      const { executeInFixture, cleanup } = await createLocalFixture(
        `skill-update-recover-${scenario.name}`,
        {
          PATH: tools.environment["PATH"],
          FAKE_TOOL_LOG: tools.logPath,
          FAKE_STUB_DIR: tools.environment["FAKE_STUB_DIR"],
          FAKE_GLOBAL_ROOT: tools.environment["FAKE_GLOBAL_ROOT"],
          FAKE_GLOBAL_PREFIX: tools.environment["FAKE_GLOBAL_PREFIX"],
          FAKE_TARGET_VERSION: target,
          ...scenario.extra,
        }
      );
      try {
        assert.equal(executeInFixture("start").status, 0);
        assert.equal(JSON.parse(executeInFixture("status", "--json").stdout).state, "running");
        const result = executeInFixture("update", "--json");
        assert.equal(result.status, 1);
        const parsed = JSON.parse(result.stdout);
        assert.equal(parsed.ok, false);
        assert.equal(parsed.code, scenario.code);
        assert.equal(parsed.updated, false);
        assert.match(result.stderr, /still answers --version and the daemon was restarted/u);
        assert.match(
          result.stderr,
          new RegExp(`npm install -g ${PACKAGE_NAME.replace("/", "\\/")}@${target}`, "u")
        );
        assert.equal(JSON.parse(executeInFixture("status", "--json").stdout).state, "running");
      } finally {
        await cleanup();
      }
    });
  });
}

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
