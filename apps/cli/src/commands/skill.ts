import type { SkillPreference } from "@plansplease/core";
import type { LocalApplication } from "@plansplease/local";
import { Effect } from "effect";
import {
  buildSkillInstallArgs,
  buildSkillRemoveArgs,
  captureCommand,
  inheritCommand,
  invocationFor,
  parseSkillPromptAnswer,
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
}>;

export type SkillCommandDeps = SkillExecutionDeps &
  Readonly<{
    readonly version: string;
    readonly skillsDir: string;
  }>;

const skillFailure = (command: string, cause: unknown, message: string) =>
  new SkillCommandError({ command, cause, message });

const preferenceFor = (
  choice: SkillPreference["choice"],
  version: string,
  at: string = new Date().toISOString()
): SkillPreference => ({ choice, version, at });

const shortOutput = (text: string): string => {
  const collapsed = text.trim().replace(/\s+/gu, " ");
  return collapsed.length > 300 ? `${collapsed.slice(0, 300)}...` : collapsed;
};

const executeSkillsCli = async (
  kind: "install" | "remove",
  deps: SkillCommandDeps,
  mode: "capture" | "inherit"
): Promise<void> => {
  const capture = deps.capture ?? captureCommand;
  const inherit = deps.inherit ?? inheritCommand;
  const args = kind === "install" ? buildSkillInstallArgs(deps.skillsDir) : buildSkillRemoveArgs();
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

const storePreference = async (
  application: LocalApplication,
  kind: "install" | "remove",
  deps: SkillCommandDeps
): Promise<SkillPreference> => {
  const preference = preferenceFor(kind === "install" ? "installed" : "declined", deps.version);
  try {
    await Effect.runPromise(application.updateSettings({ skill: preference }));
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

/**
 * Installs the bundled skills with the pinned Vercel Skills CLI and records
 * the choice. Throws SkillCommandError and stores nothing when the Skills
 * CLI cannot run or fails.
 */
export const installBundledSkill = async (
  application: LocalApplication,
  deps: SkillCommandDeps,
  mode: "capture" | "inherit" = "inherit"
): Promise<SkillPreference> => {
  try {
    await executeSkillsCli("install", deps, mode);
  } catch (cause) {
    throw skillFailure(
      "install",
      cause,
      `Could not install the plansplease agent skill: ${describe(cause)}. Check that npx is available and can reach the npm registry, then run plansplease skill install again.`
    );
  }
  return storePreference(application, "install", deps);
};

/** Removes the bundled skills and records the declined choice. */
export const removeBundledSkill = async (
  application: LocalApplication,
  deps: SkillCommandDeps,
  mode: "capture" | "inherit" = "inherit"
): Promise<SkillPreference> => {
  try {
    await executeSkillsCli("remove", deps, mode);
  } catch (cause) {
    throw skillFailure(
      "remove",
      cause,
      `Could not remove the plansplease agent skill: ${describe(cause)}. Run plansplease skill remove again.`
    );
  }
  return storePreference(application, "remove", deps);
};

export type SkillStatus = Readonly<{
  readonly installed: boolean;
  readonly installedVersion: string | null;
  readonly cliVersion: string;
  readonly upToDate: boolean;
  readonly preference: SkillPreference | null;
}>;

export const skillStatus = (
  preference: SkillPreference | undefined,
  cliVersion: string
): SkillStatus => {
  const installedVersion = preference?.choice === "installed" ? (preference.version ?? null) : null;
  return {
    installed: preference?.choice === "installed",
    installedVersion,
    cliVersion,
    upToDate: installedVersion !== null && installedVersion === cliVersion,
    preference: preference ?? null,
  };
};

const statusText = (status: SkillStatus): string => {
  if (status.installed) {
    const version =
      status.installedVersion === null ? "unknown version" : `version ${status.installedVersion}`;
    const currency = status.upToDate
      ? ""
      : ` The installed skill is for a different CLI version (${status.cliVersion}); run plansplease skill install to refresh it.`;
    return `plansplease agent skill installed (${version}, CLI ${status.cliVersion}).${currency}\n`;
  }
  if (status.preference?.choice === "declined") {
    return "plansplease agent skill not installed (declined). Run plansplease skill install to install it.\n";
  }
  return "plansplease agent skill not installed. Run plansplease skill install to install it.\n";
};

/**
 * Asks the first-run question once and acts on the answer. Never throws: a
 * failed install prints a one-line hint, stores nothing, and leaves the
 * caller's exit code untouched.
 */
export const runSkillPrompt = async (
  options: Readonly<{
    readonly application: LocalApplication;
    readonly deps: SkillCommandDeps;
    readonly ask: (question: string) => Promise<string>;
    readonly notify?: (message: string) => void;
  }>
): Promise<void> => {
  const notify = options.notify ?? writeStderr;
  let answer: string;
  try {
    answer = await options.ask(SKILL_PROMPT_QUESTION);
  } catch {
    return;
  }
  if (!parseSkillPromptAnswer(answer)) {
    try {
      await Effect.runPromise(
        options.application.updateSettings({
          skill: preferenceFor("declined", options.deps.version),
        })
      );
    } catch {
      // Storing the answer is best effort; never prompt over a failed write here.
    }
    return;
  }
  try {
    await installBundledSkill(options.application, options.deps, "inherit");
  } catch {
    notify(
      "Could not install the plansplease agent skill. Run `plansplease skill install` later.\n"
    );
  }
};

export const runSkillCommand = (
  application: LocalApplication,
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
        return application.readSettings().pipe(
          Effect.mapError((cause) =>
            skillFailure("status", cause, `Could not read plansplease settings: ${describe(cause)}`)
          ),
          Effect.flatMap((settings) => {
            const status = skillStatus(settings.skill, deps.version);
            return writeCommandResult(stdout, format, status, statusText).pipe(Effect.as(0));
          })
        );
      }
      const run =
        action === "install"
          ? installBundledSkill(application, deps, mode)
          : removeBundledSkill(application, deps, mode);
      return Effect.tryPromise({
        try: async () => {
          const preference = await run;
          const installed = action === "install";
          await Effect.runPromise(
            writeCommandResult(
              stdout,
              format,
              { installed, preference, version: deps.version },
              () =>
                installed
                  ? "plansplease agent skill installed.\n"
                  : "plansplease agent skill removed.\n"
            )
          );
          return 0;
        },
        catch: (cause) =>
          cause instanceof SkillCommandError ? cause : skillFailure(action, cause, describe(cause)),
      });
    })
  );
