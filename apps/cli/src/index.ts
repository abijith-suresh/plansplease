import { resolveAppDataPaths } from "@plansplease/core";
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalApplication, type LocalApplication } from "@plansplease/local";
import { Effect } from "effect";
import packageJson from "../package.json" with { type: "json" };
import {
  isCommand,
  isHelpOption,
  isVersionOption,
  parseOptions,
  unknownOption,
} from "./arguments.js";
import {
  runManagerCommand,
  runInventoryCommand,
  runDaemonCommandFromArgs,
  runDocumentCommand,
} from "./commands/local.js";
import { runConfigCommand } from "./commands/config.js";
import { runSkillCommand, runSkillPrompt } from "./commands/skill.js";
import { runUpdateCommand } from "./commands/update.js";
import { shouldPromptForSkill } from "./cli-self.js";
import { createInterface } from "node:readline/promises";
import { formatHelp, type HelpTopic } from "./help.js";
import {
  OutputCommandError,
  UnknownCommandError,
  describe,
  formatError,
  outputFormatFromArgs,
  unexpectedArguments,
  writeOutput,
  writeStderr,
  writeStdout,
  type CliError,
  type StdoutWriter,
} from "./output.js";

export { formatHelp } from "./help.js";
export { InvalidOptionValueError, UnknownOptionError } from "./arguments.js";

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const packageVersion = packageJson.version;
if (packageJson.name !== "@abijith-suresh/plansplease" || !SEMVER_PATTERN.test(packageVersion)) {
  throw new Error(
    `Invalid plansplease package metadata version: ${JSON.stringify(packageVersion)}`
  );
}

const VERSION = packageVersion;

/** The installed package root, derived from this bundled entrypoint. */
const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
/** The bundled skills directory inside the installed package. */
const SKILLS_DIR = join(PACKAGE_ROOT, "skills");

const formatVersion = () => `plansplease ${VERSION}\n`;

const daemonScriptPath = () => fileURLToPath(new URL("./daemon.js", import.meta.url));

const createApplication = (): LocalApplication =>
  createLocalApplication({
    daemonScriptPath: daemonScriptPath(),
  });

const browserCommand = () =>
  process.platform === "win32"
    ? { command: "cmd.exe", arguments: ["/c", "start", ""] }
    : process.platform === "darwin"
      ? { command: "open", arguments: [] }
      : { command: "xdg-open", arguments: [] };

export const openUrl = (url: string, spawnProcess: typeof spawn = spawn) =>
  new Promise<void>((resolvePromise, rejectPromise) => {
    const browser = browserCommand();
    let settled = false;
    const child = spawnProcess(browser.command, [...browser.arguments, url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    const cleanup = () => {
      child.off("error", onError);
      child.off("spawn", onSpawn);
    };
    const onError = (cause: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      rejectPromise(cause);
    };
    const onSpawn = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      child.unref();
      resolvePromise();
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
  });

const writeHelp = (stdout: StdoutWriter, topic?: HelpTopic) =>
  writeOutput(stdout, formatHelp(topic)).pipe(Effect.as(0));

const runHelpCommand = (
  args: readonly string[],
  stdout: StdoutWriter
): Effect.Effect<number, CliError> =>
  parseOptions(args, { helpTopic: "help" }).pipe(
    Effect.flatMap(({ help, operands }): Effect.Effect<number, CliError> => {
      if (operands.length === 0) {
        return writeHelp(stdout, help ? "help" : undefined);
      }

      const topic = operands.length === 1 && isCommand(operands[0]) ? operands[0] : undefined;
      if (topic === undefined) {
        const requestedTopic = operands.join(" ");
        return Effect.fail(
          new UnknownCommandError({
            command: requestedTopic,
            message: `Unknown help topic: ${requestedTopic}\n\n${formatHelp("help")}`,
          })
        );
      }
      return writeHelp(stdout, topic);
    })
  );

const command = (
  args: readonly string[],
  stdout: StdoutWriter,
  stderr: typeof writeStderr = writeStderr
): Effect.Effect<number, CliError> => {
  const [argument, ...trailing] = args;

  if (argument === undefined) {
    return writeHelp(stdout);
  }

  if (isHelpOption(argument) || isVersionOption(argument)) {
    if (trailing.length > 0) {
      const label = trailing.length === 1 ? "Unexpected argument" : "Unexpected arguments";
      return Effect.fail(
        unexpectedArguments(trailing, `${label}: ${trailing.join(" ")}\n\n${formatHelp()}`)
      );
    }

    return isVersionOption(argument)
      ? writeOutput(stdout, formatVersion()).pipe(Effect.as(0))
      : writeHelp(stdout);
  }

  if (argument === "build-info") {
    if (trailing.length === 1 && isHelpOption(trailing[0] ?? ""))
      return writeHelp(stdout, "build-info");
    if (trailing.length && !(trailing.length === 1 && trailing[0] === "--json"))
      return Effect.fail(
        unexpectedArguments(trailing, "build-info accepts only --json or --help.")
      );
    return writeOutput(stdout, `${JSON.stringify({ version: VERSION })}\n`).pipe(Effect.as(0));
  }

  if (!isCommand(argument)) {
    if (argument.startsWith("-")) {
      return Effect.fail(unknownOption(argument));
    }
    return Effect.fail(
      new UnknownCommandError({
        command: argument,
        message: `Unknown command: ${argument}\n\n${formatHelp()}`,
      })
    );
  }

  if (argument === "help") {
    return runHelpCommand(trailing, stdout);
  }

  const application = createApplication();

  if (argument === "ui") return runManagerCommand(application, trailing, stdout, openUrl);

  if (argument === "config") return runConfigCommand(application, trailing, stdout);

  if (argument === "skill")
    return runSkillCommand(application, trailing, stdout, {
      version: VERSION,
      skillsDir: SKILLS_DIR,
    });

  if (argument === "update")
    return runUpdateCommand(application, trailing, stdout, {
      version: VERSION,
      packageRoot: PACKAGE_ROOT,
      stderr,
    });

  if (argument === "publish" || argument === "get") {
    return runDocumentCommand(argument, application, trailing, stdout, openUrl);
  }

  if (argument === "list" || argument === "usage" || argument === "delete") {
    return runInventoryCommand(argument, application, trailing, stdout);
  }

  return runDaemonCommandFromArgs(argument, application, trailing, stdout);
};

/**
 * The one-time first-run skill prompt. It runs only for an interactive
 * terminal with no stored choice, and never throws: a failed install stores
 * nothing and leaves the command's exit code unchanged.
 */
const runFirstRunSkillPrompt = async (
  args: readonly string[],
  exitCode: number,
  stderr: typeof writeStderr
): Promise<void> => {
  try {
    if (
      !shouldPromptForSkill({
        args,
        env: process.env,
        stdinIsTTY: process.stdin.isTTY === true,
        stdoutIsTTY: process.stdout.isTTY === true,
        hasStoredPreference: false,
        exitCode,
      })
    ) {
      return;
    }
    const application = createApplication();
    let hasStoredPreference = false;
    try {
      const settings = await Effect.runPromise(application.readSettings());
      hasStoredPreference = settings.skill !== undefined;
    } catch {
      return;
    }
    if (hasStoredPreference) {
      return;
    }
    const readline = createInterface({ input: process.stdin, output: process.stderr });
    try {
      await runSkillPrompt({
        application,
        deps: { version: VERSION, skillsDir: SKILLS_DIR },
        ask: (question) => readline.question(question),
        notify: (message) => stderr(message),
      });
    } finally {
      readline.close();
    }
  } catch {
    // The prompt is best effort and must never change the command's result.
  }
};

const runCommand = (
  args: readonly string[],
  stdout: StdoutWriter,
  stderr: typeof writeStderr,
  notice?: string
): Effect.Effect<number, CliError> =>
  command(args, stdout, stderr).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        if (notice !== undefined) stderr(`${notice}\n`);
      })
    ),
    Effect.tap((exitCode) =>
      Effect.tryPromise({
        try: () => runFirstRunSkillPrompt(args, exitCode, stderr),
        catch: (cause) =>
          new OutputCommandError({
            cause,
            message: `Could not run the skill prompt: ${describe(cause)}`,
          }),
      })
    ),
    Effect.tapError((error) =>
      Effect.try({
        try: () => stderr(formatError(error, outputFormatFromArgs(args), notice)),
        catch: (cause) =>
          new OutputCommandError({
            cause,
            message: `Could not write command error: ${describe(cause)}`,
          }),
      })
    )
  );

export const run = (args: readonly string[], stdout = writeStdout, stderr = writeStderr) =>
  runCommand(args, stdout, stderr);

const boundary = (program: Effect.Effect<number, CliError>) =>
  program.pipe(
    Effect.catchTag(
      [
        "UnknownOptionError",
        "InvalidOptionValueError",
        "UnknownCommandError",
        "UnexpectedArgumentsError",
        "DaemonCommandError",
        "PublishCommandError",
        "OpenBrowserCommandError",
        "GetCommandError",
        "ConfigCommandError",
        "SkillCommandError",
        "UpdateCommandError",
        "OutputCommandError",
      ],
      () => Effect.succeed(1)
    )
  );

export const main = (args = process.argv.slice(2), stdout = writeStdout, stderr = writeStderr) => {
  const program = boundary(run(args, stdout, stderr));
  return Effect.runPromise(program);
};

const isMain = (() => {
  const entrypoint = process.argv[1];
  if (entrypoint === undefined) {
    return false;
  }

  try {
    return realpathSync(resolve(entrypoint)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  let oldDataDir: string | undefined;
  try {
    oldDataDir = join(
      dirname(resolveAppDataPaths().appDataDir),
      process.platform === "win32" || process.platform === "darwin" ? "Planview" : "planview"
    );
  } catch {
    // An unavailable home path does not prevent commands such as --version.
  }
  const notice =
    oldDataDir && existsSync(oldDataDir)
      ? `The old default data directory ${JSON.stringify(oldDataDir)} is no longer used and can be deleted.`
      : undefined;
  const result = Effect.runPromise(
    boundary(runCommand(process.argv.slice(2), writeStdout, writeStderr, notice))
  );
  if (result instanceof Promise) {
    result.then((code) => {
      process.exitCode = code;
    });
  } else {
    process.exitCode = result;
  }
}
