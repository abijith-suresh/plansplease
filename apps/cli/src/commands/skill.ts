import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  resolveAppDataPaths,
  validateSkillPreference,
  type SkillPreference,
} from "@plansplease/core";
import { Effect } from "effect";
import {
  boundedSkillAgentIds,
  buildSkillInstallArgs,
  buildSkillRemoveArgs,
  BUNDLED_SKILL_NAMES,
  captureCommand,
  inheritCommand,
  invocationFor,
  parseSkillPromptAnswer,
  sanitizeAgentIds,
  skillLockPath,
  SKILL_PROMPT_QUESTION,
  type CommandCapture,
  type CommandInherit,
} from "../cli-self.js";
import { parseOptions } from "../arguments.js";
import { formatHelp } from "../help.js";
import {
  SkillCommandError,
  describe,
  unexpectedArguments,
  writeCommandResult,
  writeOutput,
  writeStderr,
  type CliError,
  type StdoutWriter,
} from "../output.js";

export type SkillExecutionDeps = Readonly<{
  readonly capture?: CommandCapture;
  readonly inherit?: CommandInherit;
  readonly platform?: NodeJS.Platform;
  readonly stdinIsTTY?: boolean;
  readonly stdoutIsTTY?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}>;

export type SkillCommandDeps = SkillExecutionDeps &
  Readonly<{
    readonly version: string;
    readonly skillsDir: string;
    readonly appDataDir?: string;
  }>;

/** How long the first-run prompt waits for an answer before doing nothing. */
export const SKILL_PROMPT_TIMEOUT_MS = 60_000;

/** The preferences file name inside the data directory. */
export const PREFERENCES_FILE_NAME = "preferences.json";

const skillFailure = (command: string, cause: unknown, message: string) =>
  new SkillCommandError({ command, cause, message });

/**
 * The plansplease data directory: the same directory `settings.json` lives
 * in, honoring the PLANSPLEASE_APP_DATA_DIR/PLANSPLEASE_DATA_DIR overrides.
 */
export const resolveAppDataDir = (
  env: Readonly<Record<string, string | undefined>> = process.env
): string => {
  const configured = env["PLANSPLEASE_APP_DATA_DIR"] ?? env["PLANSPLEASE_DATA_DIR"];
  if (configured !== undefined && configured !== "") {
    if (!isAbsolute(configured)) {
      throw new Error("The plansplease app-data directory must be an absolute path.");
    }
    return resolve(configured);
  }
  return resolveAppDataPaths({ env }).appDataDir;
};

const appDataDirFor = (deps: SkillCommandDeps): string =>
  deps.appDataDir ?? resolveAppDataDir(deps.env ?? process.env);

const homeDirFor = (deps: SkillExecutionDeps): string => deps.homeDir ?? homedir();

/** The preferences file holding the agent-skill choice. */
export const preferencesPath = (appDataDir: string): string =>
  join(appDataDir, PREFERENCES_FILE_NAME);

/**
 * Reads the stored skill preference tolerantly: a missing, unreadable, or
 * malformed file — or a malformed `skill` entry — simply means no stored
 * preference. This file is separate from `settings.json` so older CLIs with
 * a strict settings decoder are never broken by the extra key.
 */
export const readSkillPreference = async (appDataDir: string): Promise<SkillPreference | null> => {
  try {
    const text = await readFile(preferencesPath(appDataDir), "utf8");
    if (text.length > 64 * 1024) return null;
    const decoded: unknown = JSON.parse(text);
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
      return null;
    }
    const skill = (decoded as Record<string, unknown>)["skill"];
    if (skill === undefined) return null;
    return validateSkillPreference(skill);
  } catch {
    return null;
  }
};

const serializePreference = (preference: SkillPreference): SkillPreference => ({
  choice: preference.choice,
  ...(preference.version === undefined ? {} : { version: preference.version }),
  ...(preference.at === undefined ? {} : { at: preference.at }),
  ...(preference.agents === undefined ? {} : { agents: [...preference.agents] }),
});

const syncDirectory = async (directory: string): Promise<void> => {
  if (process.platform === "win32") return;
  try {
    const handle = await open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Directory sync is best effort; the rename already replaced the file.
  }
};

/** Atomically replaces preferences.json with the given skill preference. */
export const writeSkillPreference = async (
  appDataDir: string,
  preference: SkillPreference
): Promise<void> => {
  const path = preferencesPath(appDataDir);
  const contents = `${JSON.stringify({ skill: serializePreference(preference) }, null, 2)}\n`;
  const temporary = join(
    appDataDir,
    `.${PREFERENCES_FILE_NAME}.${randomBytes(6).toString("hex")}.tmp`
  );
  try {
    await mkdir(appDataDir, { recursive: true, mode: 0o700 });
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(contents, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
    await syncDirectory(appDataDir);
  } catch (cause) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new Error(`Could not save plansplease preferences at ${path}: ${describe(cause)}`);
  }
};

const storePreference = async (
  deps: SkillCommandDeps,
  kind: "install" | "remove",
  preference: SkillPreference
): Promise<SkillPreference> => {
  try {
    await writeSkillPreference(appDataDirFor(deps), preference);
  } catch (cause) {
    throw skillFailure(
      kind,
      cause,
      kind === "install"
        ? `The agent skill was installed, but plansplease could not save that choice: ${describe(cause)}`
        : `The agent skill was removed, but plansplease could not save that choice: ${describe(cause)}`
    );
  }
  return preference;
};

export type SkillsLockSnapshot = Readonly<{
  /** Sanitized `lastSelectedAgents` (well-formed IDs, de-duplicated). */
  readonly agents: readonly string[];
  /** The lock's `plansplease` skill entry, or null when absent/unreadable. */
  readonly planspleaseEntry: unknown;
}>;

/**
 * Snapshots the parts of the Skills CLI lock that prove an install landed:
 * the selected agents and plansplease's own lock entry. Tolerant of a
 * missing or malformed lock file.
 */
export const readSkillsLockSnapshot = async (lockPath: string): Promise<SkillsLockSnapshot> => {
  try {
    const decoded: unknown = JSON.parse(await readFile(lockPath, "utf8"));
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
      return { agents: [], planspleaseEntry: null };
    }
    const record = decoded as Record<string, unknown>;
    const agents = Array.isArray(record["lastSelectedAgents"])
      ? sanitizeAgentIds(record["lastSelectedAgents"])
      : [];
    const skills = record["skills"];
    const entry =
      skills !== null && typeof skills === "object" && !Array.isArray(skills)
        ? ((skills as Record<string, unknown>)["plansplease"] ?? null)
        : null;
    return { agents, planspleaseEntry: entry };
  } catch {
    return { agents: [], planspleaseEntry: null };
  }
};

/** Reads sanitized `lastSelectedAgents` from a Skills CLI lock file, tolerantly. */
export const readLastSelectedAgents = async (lockPath: string): Promise<readonly string[]> =>
  (await readSkillsLockSnapshot(lockPath)).agents;

/**
 * Recursively sorts object keys, mirroring the Skills CLI's `stringifyLock`:
 * Skills 1.10+ re-sorts the whole lock when the agent picker is submitted, so
 * a cancel after the picker can rewrite an entry's bytes (key order only)
 * without changing its content.
 */
const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortKeysDeep(record[key]);
    }
    return sorted;
  }
  return value;
};

const stringifyLockEntry = (value: unknown): string | undefined =>
  JSON.stringify(sortKeysDeep(value));

const lockEntriesEqual = (left: unknown, right: unknown): boolean =>
  stringifyLockEntry(left) === stringifyLockEntry(right);

const sameAgents = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((agent, index) => right[index] === agent);

/** The canonical user-wide skills directory the Skills CLI writes to. */
export const canonicalSkillsDir = (homeDir: string): string => join(homeDir, ".agents", "skills");

const listFiles = (root: string): string[] | undefined => {
  const results: string[] = [];
  const walk = (directory: string, relative: string): void => {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
    for (const entry of entries) {
      const relativePath = relative === "" ? entry.name : join(relative, entry.name);
      if (entry.isDirectory()) {
        walk(join(directory, entry.name), relativePath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        results.push(relativePath);
      }
    }
  };
  try {
    walk(root, "");
  } catch {
    return undefined;
  }
  return results;
};

/**
 * Whether two skill directories hold the same files with the same bytes.
 * File lists are sorted before comparing, so discovery order never matters.
 */
export const directoriesMatch = (left: string, right: string): boolean => {
  const leftFiles = listFiles(left);
  const rightFiles = listFiles(right);
  if (leftFiles === undefined || rightFiles === undefined) return false;
  leftFiles.sort();
  rightFiles.sort();
  if (leftFiles.length !== rightFiles.length) return false;
  return leftFiles.every((relativePath, index) => {
    if (rightFiles[index] !== relativePath) return false;
    try {
      return readFileSync(join(left, relativePath)).equals(readFileSync(join(right, relativePath)));
    } catch {
      return false;
    }
  });
};

/** Whether every bundled skill's canonical copy matches the bundled bytes. */
export const bundledSkillsMatchCanonical = (
  bundledSkillsDir: string,
  canonicalDir: string
): boolean =>
  BUNDLED_SKILL_NAMES.every((name) =>
    directoriesMatch(join(bundledSkillsDir, name), join(canonicalDir, name))
  );

/** Whether both skills have a canonical copy directory at all. */
export const canonicalSkillsPresent = (canonicalDir: string): boolean =>
  BUNDLED_SKILL_NAMES.every((name) => existsSync(join(canonicalDir, name)));

const preferenceFor = (
  choice: SkillPreference["choice"],
  version: string,
  agents?: readonly string[]
): SkillPreference => ({
  choice,
  version,
  at: new Date().toISOString(),
  ...(agents === undefined || agents.length === 0 ? {} : { agents: [...agents] }),
});

const shortOutput = (text: string): string => {
  const collapsed = text.trim().replace(/\s+/gu, " ");
  return collapsed.length > 300 ? `${collapsed.slice(0, 300)}...` : collapsed;
};

const executeSkillsCli = async (
  kind: "install" | "remove",
  deps: SkillCommandDeps,
  mode: "capture" | "inherit",
  interactive: boolean,
  agents: readonly string[]
): Promise<void> => {
  const capture = deps.capture ?? captureCommand;
  const inherit = deps.inherit ?? inheritCommand;
  const args =
    kind === "install"
      ? buildSkillInstallArgs(deps.skillsDir, {
          agents,
          interactive,
          env: deps.env ?? process.env,
        })
      : buildSkillRemoveArgs();
  const invocation = invocationFor(deps.platform ?? process.platform, "npx", args);
  const result =
    mode === "capture"
      ? await capture(invocation)
      : { code: await inherit(invocation), stdout: "", stderr: "" };
  if (result.code !== 0) {
    const detail = shortOutput(result.stderr);
    throw new Error(
      `the Vercel Skills CLI exited with ${result.code === null ? "an unknown status" : `code ${result.code}`}${detail === "" ? "" : `: ${detail}`}`
    );
  }
};

const isInteractive = (deps: SkillExecutionDeps, mode: "capture" | "inherit"): boolean =>
  mode === "inherit" &&
  (deps.stdinIsTTY ?? process.stdin.isTTY === true) &&
  (deps.stdoutIsTTY ?? process.stdout.isTTY === true);

/**
 * Installs the bundled skills with the pinned Vercel Skills CLI and records
 * the choice. In a terminal the Skills CLI's own agent picker runs;
 * otherwise a bounded explicit agent list (universal, stored choices, host
 * agent) is passed. The install only counts as landed when plansplease's
 * lock entry is new or changed — a picker cancelled with Ctrl+C/Esc exits 0
 * without installing, so that case fails and stores nothing. Throws
 * SkillCommandError and stores nothing when the Skills CLI fails or the
 * install did not land.
 */
export const installBundledSkill = async (
  deps: SkillCommandDeps,
  mode: "capture" | "inherit" = "inherit"
): Promise<SkillPreference> => {
  let appDataDir: string;
  try {
    appDataDir = appDataDirFor(deps);
  } catch (cause) {
    throw skillFailure("install", cause, describe(cause));
  }
  const stored = await readSkillPreference(appDataDir);
  const interactive = isInteractive(deps, mode);
  const env = deps.env ?? process.env;
  const lockPath = skillLockPath(env, homeDirFor(deps));
  const before = await readSkillsLockSnapshot(lockPath);
  try {
    await executeSkillsCli("install", deps, mode, interactive, stored?.agents ?? []);
  } catch (cause) {
    throw skillFailure(
      "install",
      cause,
      `Could not install the plansplease agent skill: ${describe(cause)}. Check that npx is available and can reach the npm registry, then run plansplease skill install again.`
    );
  }
  const after = await readSkillsLockSnapshot(lockPath);
  if (lockEntriesEqual(before.planspleaseEntry, after.planspleaseEntry)) {
    throw skillFailure(
      "install",
      new Error("the Skills CLI lock entry for plansplease did not change"),
      "Could not install the plansplease agent skill: the Skills CLI finished without installing it (it may have been cancelled). Run plansplease skill install again in a terminal."
    );
  }
  const agents = interactive
    ? sameAgents(before.agents, after.agents)
      ? []
      : after.agents
    : boundedSkillAgentIds({ storedAgents: stored?.agents, env });
  return storePreference(deps, "install", preferenceFor("installed", deps.version, agents));
};

/** Removes the bundled skills and records the declined choice, clearing agents. */
export const removeBundledSkill = async (
  deps: SkillCommandDeps,
  mode: "capture" | "inherit" = "inherit"
): Promise<SkillPreference> => {
  try {
    appDataDirFor(deps);
  } catch (cause) {
    throw skillFailure("remove", cause, describe(cause));
  }
  try {
    await executeSkillsCli("remove", deps, mode, false, []);
  } catch (cause) {
    throw skillFailure(
      "remove",
      cause,
      `Could not remove the plansplease agent skill: ${describe(cause)}. Run plansplease skill remove again.`
    );
  }
  return storePreference(deps, "remove", preferenceFor("declined", deps.version));
};

export type SkillStatus = Readonly<{
  readonly installed: boolean;
  readonly installedVersion: string | null;
  readonly cliVersion: string;
  readonly upToDate: boolean;
  readonly agents: readonly string[];
  readonly canonicalSkillMatchesBundled: boolean;
  readonly preference: SkillPreference | null;
}>;

/**
 * Status is decided from disk, not from the stored preference alone: the
 * skill counts as installed only when both canonical copies are present and
 * byte-match the bundled skills. The preference still reports the recorded
 * version and agents.
 */
export const skillStatus = (
  preference: SkillPreference | null,
  cliVersion: string,
  canonicalSkillMatchesBundled = false
): SkillStatus => {
  const recordedVersion = preference?.choice === "installed" ? (preference.version ?? null) : null;
  // No installed skill on disk means no installed version to report.
  const installedVersion = canonicalSkillMatchesBundled ? (recordedVersion ?? cliVersion) : null;
  return {
    installed: canonicalSkillMatchesBundled,
    installedVersion,
    cliVersion,
    upToDate: canonicalSkillMatchesBundled && installedVersion === cliVersion,
    agents: preference?.agents ?? [],
    canonicalSkillMatchesBundled,
    preference,
  };
};

const statusText = (status: SkillStatus): string => {
  if (status.installed) {
    const version =
      status.installedVersion === null ? "unknown version" : `version ${status.installedVersion}`;
    const lines = [`plansplease agent skill installed (${version}, CLI ${status.cliVersion}).`];
    lines.push(
      status.agents.length > 0
        ? `Agents: ${status.agents.join(", ")}.`
        : "No agents recorded; run plansplease skill install in a terminal to choose agents."
    );
    if (!status.upToDate) {
      lines.push(
        `The installed skill is for a different CLI version; run plansplease skill install to refresh it.`
      );
    }
    return `${lines.join("\n")}\n`;
  }
  if (status.preference?.choice === "installed") {
    return "plansplease agent skill is recorded as installed but is missing or differs in ~/.agents/skills. Run plansplease skill install to install it for the agents you choose.\n";
  }
  if (status.preference?.choice === "declined") {
    return "plansplease agent skill not installed (declined). Run plansplease skill install to install it.\n";
  }
  return "plansplease agent skill not installed. Run plansplease skill install to install it.\n";
};

const NO_ANSWER = Symbol("no-answer");

/**
 * Asks the first-run question once and acts on the answer. Only an explicit
 * Enter, `y`, or `yes` accepts: EOF/Ctrl-D, a rejected question, and the
 * 60-second timeout are all no-answer and store nothing. Never throws: a
 * failed install prints a one-line hint and leaves the caller's exit code
 * untouched.
 */
export const runSkillPrompt = async (
  options: Readonly<{
    readonly deps: SkillCommandDeps;
    readonly ask: (question: string) => Promise<string>;
    readonly notify?: (message: string) => void;
    readonly timeoutMs?: number;
  }>
): Promise<void> => {
  const notify = options.notify ?? writeStderr;
  const timeoutMs = options.timeoutMs ?? SKILL_PROMPT_TIMEOUT_MS;
  const answered = Promise.resolve()
    .then(() => options.ask(SKILL_PROMPT_QUESTION))
    .then(
      (value): string | typeof NO_ANSWER => value,
      (): typeof NO_ANSWER => NO_ANSWER
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<typeof NO_ANSWER>((resolvePromise) => {
    timer = setTimeout(() => resolvePromise(NO_ANSWER), timeoutMs);
  });
  const answer = await Promise.race([answered, timedOut]);
  if (timer !== undefined) clearTimeout(timer);
  if (answer === NO_ANSWER) {
    return;
  }
  if (!parseSkillPromptAnswer(answer)) {
    try {
      await writeSkillPreference(
        appDataDirFor(options.deps),
        preferenceFor("declined", options.deps.version)
      );
    } catch {
      // Storing the answer is best effort; never prompt over a failed write here.
    }
    return;
  }
  try {
    await installBundledSkill(options.deps, "inherit");
  } catch {
    notify(
      "Could not install the plansplease agent skill. Run `plansplease skill install` later.\n"
    );
  }
};

export const runSkillCommand = (
  args: readonly string[],
  stdout: StdoutWriter,
  deps: SkillCommandDeps
): Effect.Effect<number, CliError> =>
  parseOptions(args, { allowJson: true, helpTopic: "skill" }).pipe(
    Effect.flatMap((parsed): Effect.Effect<number, CliError> => {
      if (parsed.help) {
        return writeOutput(stdout, formatHelp("skill")).pipe(Effect.as(0));
      }
      const [action = "status", ...extra] = parsed.operands;
      if (
        extra.length > 0 ||
        (action !== "install" && action !== "remove" && action !== "status")
      ) {
        return Effect.fail(
          unexpectedArguments(
            parsed.operands,
            `${extra.length > 0 ? "Unexpected arguments" : `Unknown skill action: ${action}`}: ${parsed.operands.join(" ")}\n\n${formatHelp("skill")}`
          )
        );
      }
      const format = parsed.json ? "json" : "text";
      const mode = parsed.json ? "capture" : "inherit";
      if (action === "status") {
        return Effect.tryPromise({
          try: async () => {
            let appDataDir: string;
            try {
              appDataDir = appDataDirFor(deps);
            } catch (cause) {
              throw skillFailure("status", cause, describe(cause));
            }
            const preference = await readSkillPreference(appDataDir);
            const matches = bundledSkillsMatchCanonical(
              deps.skillsDir,
              canonicalSkillsDir(homeDirFor(deps))
            );
            const status = skillStatus(preference, deps.version, matches);
            await Effect.runPromise(writeCommandResult(stdout, format, status, statusText));
            return 0;
          },
          catch: (cause) =>
            cause instanceof SkillCommandError
              ? cause
              : skillFailure(
                  "status",
                  cause,
                  `Could not read plansplease preferences: ${describe(cause)}`
                ),
        });
      }
      const run =
        action === "install" ? installBundledSkill(deps, mode) : removeBundledSkill(deps, mode);
      return Effect.tryPromise({
        try: async () => {
          const preference = await run;
          const installed = action === "install";
          // Text output honours the actual on-disk state, not just the action.
          const textMessage = installed
            ? statusText(
                skillStatus(
                  preference,
                  deps.version,
                  bundledSkillsMatchCanonical(deps.skillsDir, canonicalSkillsDir(homeDirFor(deps)))
                )
              )
            : "plansplease agent skill removed.\n";
          await Effect.runPromise(
            writeCommandResult(
              stdout,
              format,
              { installed, preference, version: deps.version },
              () => textMessage
            )
          );
          return 0;
        },
        catch: (cause) =>
          cause instanceof SkillCommandError ? cause : skillFailure(action, cause, describe(cause)),
      });
    })
  );
