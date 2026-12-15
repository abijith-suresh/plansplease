import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The npm package this CLI installs and updates itself from. */
export const PACKAGE_NAME = "@abijith-suresh/plansplease";
/** The binary name exposed by that package. */
export const CLI_NAME = "plansplease";
/**
 * Pinned Vercel Skills CLI version used to install the bundled skills. Keep
 * this identical wherever the bundled skill is installed from this package.
 */
export const SKILLS_CLI_VERSION = "1.11.0";
/** Bundled skill directory names, in install order. */
export const BUNDLED_SKILL_NAMES = ["plansplease", "create-html"] as const;
/** Environment variable that suppresses the first-run skill prompt. */
export const NO_SKILL_PROMPT_ENV = "PLANSPLEASE_NO_SKILL_PROMPT";

export type UpdateChannel = "dev" | "stable";

/** The channel a CLI version belongs to: `-dev.` prereleases track `dev`, everything else `stable`. */
export const inferChannel = (version: string): UpdateChannel =>
  version.includes("-dev.") ? "dev" : "stable";

/** Maps a channel to its npm dist-tag. */
export const channelTag = (channel: UpdateChannel): string =>
  channel === "dev" ? "dev" : "latest";

export const isUpdateChannel = (value: string | undefined): value is UpdateChannel =>
  value === "dev" || value === "stable";

const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export const isValidVersion = (version: string): boolean => VERSION_PATTERN.test(version);

type ParsedVersion = Readonly<{
  readonly core: readonly [number, number, number];
  readonly prerelease: readonly string[];
}>;

const parseVersion = (version: string): ParsedVersion => {
  const match = VERSION_PATTERN.exec(version);
  if (match === null) {
    throw new Error(`Invalid version: ${version}`);
  }
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
};

const comparePrereleaseIdentifier = (left: string, right: string): number => {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    // Identifiers have no leading zeros in valid semver, but compare by
    // length then lexically so very large numbers stay exact.
    if (left.length !== right.length) return left.length < right.length ? -1 : 1;
    return left === right ? 0 : left < right ? -1 : 1;
  }
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left === right ? 0 : left < right ? -1 : 1;
};

/** Semver comparison; build metadata is ignored. Throws on an invalid version. */
export const compareVersions = (left: string, right: string): number => {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let index = 0; index < 3; index += 1) {
    const av = a.core[index] ?? 0;
    const bv = b.core[index] ?? 0;
    if (av !== bv) return av < bv ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const av = a.prerelease[index];
    const bv = b.prerelease[index];
    if (av === undefined) return -1;
    if (bv === undefined) return 1;
    const order = comparePrereleaseIdentifier(av, bv);
    if (order !== 0) return order;
  }
  return 0;
};

/** Placeholder releases such as `0.0.0-dev.1` are never a real update target. */
export const isPlaceholderVersion = (version: string): boolean =>
  version === "0.0.0" || version.startsWith("0.0.0-");

export type UpdateRefusalCode = "no-stable-release" | "downgrade";

export type UpdateTargetDecision =
  | Readonly<{ readonly action: "update" }>
  | Readonly<{ readonly action: "up-to-date" }>
  | Readonly<{
      readonly action: "refuse";
      readonly code: UpdateRefusalCode;
      readonly message: string;
    }>;

/**
 * Decides what an update to `to` may do. A placeholder is always refused. An
 * older target is refused unless the user explicitly picked the channel (an
 * explicit downgrade) or this is only a `--check` report.
 */
export const evaluateUpdateTarget = (
  options: Readonly<{
    readonly from: string;
    readonly to: string;
    readonly explicitChannel: boolean;
    readonly check: boolean;
  }>
): UpdateTargetDecision => {
  const { from, to, explicitChannel, check } = options;
  if (isPlaceholderVersion(to)) {
    return {
      action: "refuse",
      code: "no-stable-release",
      message: `npm reports ${to} as the latest ${PACKAGE_NAME} release, which looks like a placeholder. Refusing to update.`,
    };
  }
  const order = compareVersions(to, from);
  if (order === 0) {
    return { action: "up-to-date" };
  }
  if (order < 0 && !explicitChannel && !check) {
    return {
      action: "refuse",
      code: "downgrade",
      message: `The available ${PACKAGE_NAME} version ${to} is older than the installed ${from}. Refusing to downgrade; pass --channel to update from that channel anyway.`,
    };
  }
  return { action: "update" };
};

export type UpdateCheckAssessment = Readonly<{
  readonly updateAvailable: boolean;
  readonly refusalCode?: UpdateRefusalCode;
  readonly note?: string;
}>;

/**
 * Assesses a `--check` report. A check never refuses: it reports whether an
 * update is available and notes when an actual update would be refused
 * (placeholder or implicit downgrade).
 */
export const assessUpdateCheck = (
  options: Readonly<{
    readonly from: string;
    readonly to: string;
    readonly explicitChannel: boolean;
  }>
): UpdateCheckAssessment => {
  const { from, to, explicitChannel } = options;
  if (isPlaceholderVersion(to)) {
    return {
      updateAvailable: false,
      refusalCode: "no-stable-release",
      note: `An update would be refused because ${to} looks like a placeholder release (no-stable-release).`,
    };
  }
  const order = compareVersions(to, from);
  if (order === 0) {
    return { updateAvailable: false };
  }
  if (order < 0 && !explicitChannel) {
    return {
      updateAvailable: false,
      refusalCode: "downgrade",
      note: `An update would be refused because ${to} is older than the installed ${from} (downgrade); pass --channel to downgrade deliberately.`,
    };
  }
  return { updateAvailable: true };
};

/** Extracts the CLI version from `--version` output such as `plansplease 1.2.3`. */
export const parseVersionOutput = (output: string): string | undefined => {
  const labelled = new RegExp(`${CLI_NAME} (\\S+)`).exec(output);
  const candidate = (labelled?.[1] ?? output.trim().split(/\s+/).at(-1) ?? "").trim();
  return candidate !== "" && isValidVersion(candidate) ? candidate : undefined;
};

export type SkillCommandKind = "install" | "remove" | "status";

/**
 * The shared base flags for installing every bundled skill user-wide.
 * `--copy` (rather than symlinking) keeps the installed skill working when
 * the package is replaced by an update and avoids Windows symlink issues.
 * Agent selection is deliberately delegated to the Skills CLI: interactively
 * it shows its own picker, and non-interactively a bounded explicit agent
 * list (universal, stored choices, host agent) is used. Never pass `--agent '*'`, which would write a
 * copy into every agent folder the Skills CLI knows about. Keep this flag
 * set identical across the CLIs that bundle skills.
 */
export const SKILL_INSTALL_BASE_FLAGS = ["-g", "--skill", "*", "--copy", "--no-telemetry"] as const;

/**
 * The canonical universal agent in skills 1.11.0 (`UNIVERSAL_AGENT_ID` in
 * its discovery chunk): installs into the shared `~/.agents/skills` copy.
 */
export const UNIVERSAL_AGENT_ID = "universal";

const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/u;

/** Keeps only well-formed agent IDs, de-duplicated in first-seen order. */
export const sanitizeAgentIds = (values: readonly unknown[]): readonly string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || !AGENT_ID_PATTERN.test(value) || seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return Object.freeze(result);
};

/**
 * The host agent from environment variables, when the command runs inside a
 * coding agent: Claude Code, Codex, OpenCode, or Muse.
 */
export const detectHostAgent = (
  env: Readonly<Record<string, string | undefined>>
): string | undefined => {
  const keys = Object.keys(env).filter((key) => env[key] !== undefined);
  if (
    keys.some(
      (key) => key === "CLAUDECODE" || key === "CLAUDE_CODE" || key.startsWith("CLAUDE_CODE_")
    )
  ) {
    return "claude-code";
  }
  if (keys.some((key) => key.startsWith("CODEX_"))) {
    return "codex";
  }
  if (
    keys.some((key) => key.startsWith("OPENCODE")) ||
    env["AI_AGENT"]?.trim().toLowerCase() === "opencode"
  ) {
    return "opencode";
  }
  if (keys.some((key) => key.startsWith("COPILOT_"))) {
    return "github-copilot";
  }
  return undefined;
};

/**
 * The bounded agent list for a non-interactive install: the canonical
 * universal target first (so the shared copy always exists), then the
 * stored picker choices, then the host agent — sanitized, de-duplicated,
 * and never empty, never `*`, never a bare `-y` with no `--agent`.
 */
export const boundedSkillAgentIds = (
  options: Readonly<{
    readonly storedAgents?: readonly string[] | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  }> = {}
): readonly string[] => {
  const host = detectHostAgent(options.env ?? {});
  return sanitizeAgentIds([
    UNIVERSAL_AGENT_ID,
    ...(options.storedAgents ?? []),
    ...(host === undefined ? [] : [host]),
  ]);
};

/**
 * Arguments for installing every bundled skill. Interactive installs get no
 * `--agent` and no `-y`, so the Skills CLI picker runs. Non-interactive
 * installs always pass an explicit bounded `--agent` list (universal,
 * stored choices, host agent) plus `-y`; never a bare `-y`, never `'*'`.
 */
export const buildSkillInstallArgs = (
  bundledSkillsDir: string,
  options: Readonly<{
    readonly agents?: readonly string[];
    readonly interactive?: boolean;
    readonly env?: Readonly<Record<string, string | undefined>>;
  }> = {}
): readonly string[] => {
  const base = [
    "--yes",
    `skills@${SKILLS_CLI_VERSION}`,
    "add",
    bundledSkillsDir,
    ...SKILL_INSTALL_BASE_FLAGS,
  ];
  if (options.interactive === true) {
    return base;
  }
  const agents = boundedSkillAgentIds({ storedAgents: options.agents, env: options.env });
  return [...base, "--agent", ...agents, "-y"];
};

/** Arguments for removing every bundled skill, user-wide and non-interactively. */
export const buildSkillRemoveArgs = (): readonly string[] => [
  "--yes",
  `skills@${SKILLS_CLI_VERSION}`,
  "remove",
  ...BUNDLED_SKILL_NAMES,
  "-g",
  "-y",
  "--no-telemetry",
];

/**
 * The Skills CLI global lock path, resolved exactly as skills 1.11.0 does in
 * `getSkillLockPath`: `$XDG_STATE_HOME/skills/.skill-lock.json` when that
 * variable is set, otherwise `~/.agents/.skill-lock.json`.
 */
export const skillLockPath = (
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string
): string => {
  const xdgStateHome = env["XDG_STATE_HOME"];
  return xdgStateHome
    ? join(xdgStateHome, "skills", ".skill-lock.json")
    : join(homeDir, ".agents", ".skill-lock.json");
};

export type CommandInvocation = Readonly<{
  readonly command: string;
  readonly args: readonly string[];
  readonly shell: boolean;
  /** Kill the child after this long: SIGTERM first, then SIGKILL after a grace period. */
  readonly timeoutMs?: number;
}>;

/** Per-call timeouts for commands this CLI spawns on the user's behalf. */
export const COMMAND_TIMEOUTS = {
  npmViewMs: 120_000,
  npmInstallMs: 600_000,
  skillsCliMs: 300_000,
  versionVerifyMs: 60_000,
} as const;

const KILL_GRACE_MS = 5_000;

/** The timeout for an npm/npx invocation, by command. */
export const invocationTimeoutMs = (name: string, args: readonly string[]): number => {
  if (name === "npx") return COMMAND_TIMEOUTS.skillsCliMs;
  if (args[0] === "install") return COMMAND_TIMEOUTS.npmInstallMs;
  return COMMAND_TIMEOUTS.npmViewMs;
};

type PathProbe = (path: string) => boolean;

const defaultExecutableProbe: PathProbe = (path) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * An argument is safe to pass through a Windows shell only when it contains
 * no shell metacharacters. Versions reaching this point have already been
 * validated against the strict semver pattern; paths with spaces are safe
 * because the shell quoting handles them, but metacharacters are not.
 */
const SHELL_UNSAFE_CHARS = new Set([..."&|<>^%\"'`$;()"]);

export const isShellSafeArg = (arg: string): boolean => {
  if (arg === "") return false;
  for (const char of arg) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127 || SHELL_UNSAFE_CHARS.has(char)) {
      return false;
    }
  }
  return true;
};

/**
 * Where npm's `npm-cli.js`/`npx-cli.js` would live relative to a directory
 * containing a node binary or an npm/npx shim, checking both the Windows
 * layout (`<prefix>/node_modules/...`) and the POSIX layout
 * (`<prefix>/lib/node_modules/...`).
 */
export const nodeCliScriptCandidatesForDir = (
  name: string,
  platform: NodeJS.Platform,
  dir: string
): readonly string[] => {
  const file = `${name}-cli.js`;
  return platform === "win32"
    ? [join(dir, "node_modules", "npm", "bin", file)]
    : [
        join(dir, "..", "lib", "node_modules", "npm", "bin", file),
        join(dir, "node_modules", "npm", "bin", file),
        join(dir, "lib", "node_modules", "npm", "bin", file),
      ];
};

/** Where npm's CLI script would live for the Node binary at `execPath`. */
export const nodeCliScriptCandidates = (
  name: string,
  platform: NodeJS.Platform,
  execPath: string
): readonly string[] => nodeCliScriptCandidatesForDir(name, platform, dirname(execPath));

/** The first existing npm CLI script for this Node binary, if any. */
export const resolveNodeCliScript = (
  name: string,
  platform: NodeJS.Platform,
  execPath: string,
  exists: PathProbe = existsSync
): string | undefined => nodeCliScriptCandidates(name, platform, execPath).find(exists);

/** The npm CLI script sitting next to a PATH-found npm/npx shim, if any. */
export const resolveSiblingCliScript = (
  name: string,
  platform: NodeJS.Platform,
  shimPath: string,
  exists: PathProbe = existsSync
): string | undefined =>
  nodeCliScriptCandidatesForDir(name, platform, dirname(shimPath)).find(exists);

const WINDOWS_EXECUTABLE_EXTENSIONS = [".cmd", ".bat", ".exe", ".com", ""] as const;

/** The first `name` executable found on `pathEnv`, if any. */
export const findOnPath = (
  name: string,
  platform: NodeJS.Platform,
  pathEnv: string | undefined,
  isExecutable: PathProbe = defaultExecutableProbe
): string | undefined => {
  if (pathEnv === undefined || pathEnv === "") {
    return undefined;
  }
  const separator = platform === "win32" ? ";" : ":";
  for (const entry of pathEnv.split(separator)) {
    const directory = entry === "" ? "." : entry;
    if (platform === "win32") {
      for (const extension of WINDOWS_EXECUTABLE_EXTENSIONS) {
        const candidate = join(directory, `${name}${extension}`);
        if (isExecutable(candidate)) {
          return candidate;
        }
      }
    } else {
      const candidate = join(directory, name);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
};

/**
 * How to run `name` (npm/npx) without ever interpolating into a shell.
 * Spawns this Node binary (`process.execPath`) with the
 * `npm-cli.js`/`npx-cli.js` script: first the one sitting next to the
 * npm/npx shim found on PATH (which is how a stub on PATH, or a packaged
 * shim directory, is honored), then the one shipped next to this Node
 * binary. Only when neither script exists does it fall back to running the
 * PATH executable directly — on Windows that is the `.cmd` shim through a
 * shell, used only when every argument is shell-safe. The package spec and
 * every argument are passed as separate argv entries in the normal path.
 */
export const invocationFor = (
  platform: NodeJS.Platform,
  name: string,
  args: readonly string[],
  options: Readonly<{
    readonly execPath?: string;
    readonly pathEnv?: string | undefined;
    readonly pathFound?: string | null;
    readonly pathScript?: string | null;
    readonly nodeScript?: string | null;
    readonly isExecutable?: PathProbe;
    readonly exists?: PathProbe;
  }> = {}
): CommandInvocation => {
  const execPath = options.execPath ?? process.execPath;
  const pathFound =
    options.pathFound !== undefined
      ? options.pathFound
      : (findOnPath(name, platform, options.pathEnv ?? process.env["PATH"], options.isExecutable) ??
        null);
  const pathScript =
    options.pathScript !== undefined
      ? options.pathScript
      : pathFound === null
        ? null
        : (resolveSiblingCliScript(name, platform, pathFound, options.exists) ?? null);
  const nodeScript =
    options.nodeScript !== undefined
      ? options.nodeScript
      : (resolveNodeCliScript(name, platform, execPath, options.exists) ?? null);
  const script = pathScript ?? nodeScript;
  const timeoutMs = invocationTimeoutMs(name, args);
  if (script !== null) {
    return { command: execPath, args: [script, ...args], shell: false, timeoutMs };
  }
  // Last resort only: a .cmd shim through a shell. Whitespace-bearing or
  // otherwise unsafe arguments are refused outright rather than mangled by
  // cmd.exe quoting (DEP0190 territory).
  const shellFallback = (command: string): CommandInvocation => {
    const whitespaceArg = args.find((arg) => /\s/u.test(arg));
    if (whitespaceArg !== undefined) {
      throw new Error(
        `Refusing to run ${name} through a Windows shell with an argument containing whitespace (${JSON.stringify(whitespaceArg)}); no npm CLI script was found next to node or the PATH shim.`
      );
    }
    if (!args.every(isShellSafeArg)) {
      throw new Error(`Refusing to run ${name} through a Windows shell with unsafe arguments.`);
    }
    return { command, args, shell: true, timeoutMs };
  };
  if (pathFound !== null) {
    if (platform === "win32" && /\.(cmd|bat)$/iu.test(pathFound)) {
      return shellFallback(pathFound.includes(" ") ? `"${pathFound}"` : pathFound);
    }
    return { command: pathFound, args, shell: false, timeoutMs };
  }
  if (platform === "win32") {
    return shellFallback(`${name}.cmd`);
  }
  return { command: name, args, shell: false, timeoutMs };
};

export type CapturedCommand = Readonly<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}>;

export type CommandCapture = (invocation: CommandInvocation) => Promise<CapturedCommand>;

export type CommandInherit = (invocation: CommandInvocation) => Promise<number | null>;

type KillTimers = Readonly<{ readonly cancel: () => void }>;

const armKillTimers = (
  child: ReturnType<typeof spawn>,
  timeoutMs: number | undefined
): KillTimers => {
  if (timeoutMs === undefined) {
    return { cancel: () => undefined };
  }
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const termTimer = setTimeout(() => {
    try {
      child.kill("SIGTERM");
    } catch {
      // The child already exited.
    }
    killTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The child already exited.
      }
    }, KILL_GRACE_MS);
  }, timeoutMs);
  return {
    cancel: () => {
      clearTimeout(termTimer);
      if (killTimer !== undefined) clearTimeout(killTimer);
    },
  };
};

export const captureCommand: CommandCapture = (invocation) =>
  new Promise<CapturedCommand>((resolvePromise, rejectPromise) => {
    const child = spawn(invocation.command, [...invocation.args], {
      shell: invocation.shell,
      windowsHide: true,
    });
    const timers = armKillTimers(child, invocation.timeoutMs);
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (cause) => {
      timers.cancel();
      rejectPromise(cause);
    });
    child.once("close", (code) => {
      timers.cancel();
      resolvePromise({ code, stdout, stderr });
    });
  });

export const inheritCommand: CommandInherit = (invocation) =>
  new Promise<number | null>((resolvePromise, rejectPromise) => {
    const child = spawn(invocation.command, [...invocation.args], {
      shell: invocation.shell,
      stdio: "inherit",
      windowsHide: true,
    });
    const timers = armKillTimers(child, invocation.timeoutMs);
    child.once("error", (cause) => {
      timers.cancel();
      rejectPromise(cause);
    });
    child.once("close", (code) => {
      timers.cancel();
      resolvePromise(code);
    });
  });

const realPathOrResolved = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** Where the package would live inside a global npm root. */
export const globalPackagePath = (globalRoot: string, packageName: string = PACKAGE_NAME): string =>
  join(globalRoot, ...packageName.split("/"));

/**
 * True only when the running package is the global npm install: its realpath
 * is exactly the package directory under `npm root -g`. Local checkouts, npx
 * caches and other package managers never match.
 */
export const isGlobalInstall = (
  options: Readonly<{
    readonly packageRoot: string;
    readonly globalRoot: string;
    readonly packageName?: string;
  }>
): boolean =>
  realPathOrResolved(options.packageRoot) ===
  realPathOrResolved(globalPackagePath(options.globalRoot, options.packageName));

const PROMPT_EXCLUDED_COMMANDS = new Set(["skill", "update", "help", "build-info", "stop"]);

/** Whether the environment opts out of the skill prompt (`1`, `true` or `yes`). */
export const promptOptOutFromEnv = (env: Readonly<Record<string, string | undefined>>): boolean => {
  const value = env[NO_SKILL_PROMPT_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
};

const AGENT_ENV_EXACT_KEYS = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE",
  "AI_AGENT",
  "GEMINI_CLI",
  "CURSOR_AGENT",
  "CURSOR_TRACE_ID",
  "COPILOT_MODEL",
  "COPILOT_ALLOW_ALL",
  "COPILOT_GITHUB_TOKEN",
  "ANTIGRAVITY_AGENT",
  "AUGMENT_AGENT",
  "REPL_ID",
]);
const AGENT_ENV_PREFIXES = ["CLAUDE_CODE_", "CODEX_", "OPENCODE", "AIDER_"] as const;

/**
 * Whether the environment shows this command is running inside a coding
 * agent (which may allocate a PTY but must never be prompted).
 */
export const isInsideCodingAgent = (env: Readonly<Record<string, string | undefined>>): boolean => {
  for (const key of Object.keys(env)) {
    if (env[key] === undefined) continue;
    if (AGENT_ENV_EXACT_KEYS.has(key)) return true;
    if (AGENT_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  }
  return false;
};

/**
 * Whether the first-run skill prompt may be shown after a command. It needs
 * an interactive terminal on both streams, a successful command that is not
 * a stop-type or excluded command, no CI, no coding-agent environment, no
 * `--json`/`--help`/`--version` invocation, no opt-out, and no stored
 * preference.
 */
export const shouldPromptForSkill = (
  options: Readonly<{
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly stdinIsTTY: boolean;
    readonly stdoutIsTTY: boolean;
    readonly stderrIsTTY?: boolean;
    readonly hasStoredPreference: boolean;
    readonly exitCode?: number;
  }>
): boolean => {
  if (options.exitCode !== undefined && options.exitCode !== 0) return false;
  if (options.hasStoredPreference) return false;
  if (!options.stdinIsTTY || !options.stdoutIsTTY) return false;
  // The question is written to stderr, so stderr must be a TTY too.
  if (options.stderrIsTTY !== undefined && !options.stderrIsTTY) return false;
  if (options.env["CI"] !== undefined) return false;
  if (isInsideCodingAgent(options.env)) return false;
  if (promptOptOutFromEnv(options.env)) return false;
  const [command] = options.args;
  if (command === undefined || command.startsWith("-")) return false;
  if (PROMPT_EXCLUDED_COMMANDS.has(command)) return false;
  if (
    options.args.some(
      (argument) =>
        argument === "--json" ||
        argument === "--help" ||
        argument === "-h" ||
        argument === "--version" ||
        argument === "-v"
    )
  ) {
    return false;
  }
  return true;
};

/** The first-run prompt question. */
export const SKILL_PROMPT_QUESTION = `Install the ${CLI_NAME} agent skill so your coding agents know how to use ${CLI_NAME}? You'll choose which agents next. [Y/n] `;

/** Interprets a prompt answer: empty, `y` and `yes` accept; anything else declines. */
export const parseSkillPromptAnswer = (answer: string): boolean => {
  const normalized = answer.trim().toLowerCase();
  return normalized === "" || normalized === "y" || normalized === "yes";
};
