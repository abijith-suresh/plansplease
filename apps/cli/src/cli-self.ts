import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";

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

export type UpdateTargetDecision =
  | Readonly<{ readonly action: "update" }>
  | Readonly<{ readonly action: "up-to-date" }>
  | Readonly<{
      readonly action: "refuse";
      readonly code: "no-stable-release";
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
      code: "no-stable-release",
      message: `The available ${PACKAGE_NAME} version ${to} is older than the installed ${from}. Refusing to downgrade; pass --channel to update from that channel anyway.`,
    };
  }
  return { action: "update" };
};

/** Extracts the CLI version from `--version` output such as `plansplease 1.2.3`. */
export const parseVersionOutput = (output: string): string | undefined => {
  const labelled = new RegExp(`${CLI_NAME} (\\S+)`).exec(output);
  const candidate = (labelled?.[1] ?? output.trim().split(/\s+/).at(-1) ?? "").trim();
  return candidate !== "" && isValidVersion(candidate) ? candidate : undefined;
};

export type SkillCommandKind = "install" | "remove" | "status";

/**
 * The non-interactive flags for installing every bundled skill user-wide.
 * `--copy` (rather than symlinking) keeps the installed skill working when
 * the package is replaced by an update and avoids Windows symlink issues.
 * Keep this flag set identical across the CLIs that bundle skills.
 */
export const SKILL_INSTALL_FLAGS = ["-g", "--agent", "*", "--skill", "*", "-y", "--copy"] as const;

/** Arguments for installing every bundled skill, user-wide and non-interactively. */
export const buildSkillInstallArgs = (bundledSkillsDir: string): readonly string[] => [
  "--yes",
  `skills@${SKILLS_CLI_VERSION}`,
  "add",
  bundledSkillsDir,
  ...SKILL_INSTALL_FLAGS,
];

/** Arguments for removing every bundled skill, user-wide and non-interactively. */
export const buildSkillRemoveArgs = (): readonly string[] => [
  "--yes",
  `skills@${SKILLS_CLI_VERSION}`,
  "remove",
  ...BUNDLED_SKILL_NAMES,
  "-g",
  "-y",
];

/**
 * Runs `name` on this platform. On Windows npm and npx are `.cmd` shims, so
 * they are invoked through the shell as `npm.cmd`/`npx.cmd`.
 */
export const invocationFor = (
  platform: NodeJS.Platform,
  name: string,
  args: readonly string[]
): Readonly<{
  readonly command: string;
  readonly args: readonly string[];
  readonly shell: boolean;
}> =>
  platform === "win32"
    ? { command: `${name}.cmd`, args, shell: true }
    : { command: name, args, shell: false };

export type CapturedCommand = Readonly<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}>;

export type CommandCapture = (
  invocation: Readonly<{
    readonly command: string;
    readonly args: readonly string[];
    readonly shell: boolean;
  }>
) => Promise<CapturedCommand>;

export type CommandInherit = (
  invocation: Readonly<{
    readonly command: string;
    readonly args: readonly string[];
    readonly shell: boolean;
  }>
) => Promise<number | null>;

export const captureCommand: CommandCapture = (invocation) =>
  new Promise<CapturedCommand>((resolvePromise, rejectPromise) => {
    const child = spawn(invocation.command, [...invocation.args], {
      shell: invocation.shell,
      windowsHide: true,
    });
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
    child.once("error", rejectPromise);
    child.once("close", (code) => resolvePromise({ code, stdout, stderr }));
  });

export const inheritCommand: CommandInherit = (invocation) =>
  new Promise<number | null>((resolvePromise, rejectPromise) => {
    const child = spawn(invocation.command, [...invocation.args], {
      shell: invocation.shell,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", rejectPromise);
    child.once("close", (code) => resolvePromise(code));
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

const PROMPT_EXCLUDED_COMMANDS = new Set(["skill", "update", "help", "build-info"]);

/**
 * Whether the first-run skill prompt may be shown after a command. It needs
 * an interactive terminal on both streams, no CI, no `--json`/`--help`/
 * `--version` invocation, no stored preference, and a command that is not
 * `skill`, `update`, `help` or an internal entry point.
 */
export const shouldPromptForSkill = (
  options: Readonly<{
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly stdinIsTTY: boolean;
    readonly stdoutIsTTY: boolean;
    readonly hasStoredPreference: boolean;
    readonly exitCode?: number;
  }>
): boolean => {
  if (options.exitCode !== undefined && options.exitCode !== 0) return false;
  if (options.hasStoredPreference) return false;
  if (!options.stdinIsTTY || !options.stdoutIsTTY) return false;
  if (options.env["CI"] !== undefined) return false;
  if (options.env[NO_SKILL_PROMPT_ENV] === "1") return false;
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
export const SKILL_PROMPT_QUESTION = `Install the ${CLI_NAME} agent skill so coding agents (Claude Code, Codex, OpenCode, Copilot…) know how to use ${CLI_NAME}? [Y/n] `;

/** Interprets a prompt answer: empty, `y` and `yes` accept; anything else declines. */
export const parseSkillPromptAnswer = (answer: string): boolean => {
  const normalized = answer.trim().toLowerCase();
  return normalized === "" || normalized === "y" || normalized === "yes";
};
