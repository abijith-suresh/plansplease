import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LocalApplication } from "@plansplease/local";
import { Effect } from "effect";
import { InvalidOptionValueError, parseOptions } from "../arguments.js";
import {
  channelTag,
  compareVersions,
  evaluateUpdateTarget,
  globalPackagePath,
  inferChannel,
  invocationFor,
  isGlobalInstall,
  isUpdateChannel,
  isValidVersion,
  parseVersionOutput,
  PACKAGE_NAME,
  captureCommand,
  inheritCommand,
  type CommandCapture,
  type CommandInherit,
  type UpdateChannel,
} from "../cli-self.js";
import { formatHelp } from "../help.js";
import {
  UpdateCommandError,
  describe,
  unexpectedArguments,
  writeOutput,
  writeStderr,
  type CliError,
  type StdoutWriter,
} from "../output.js";

export type UpdateCommandDeps = Readonly<{
  readonly version: string;
  readonly packageRoot: string;
  readonly stderr?: (message: string) => void;
  readonly capture?: CommandCapture;
  readonly inherit?: CommandInherit;
  readonly platform?: NodeJS.Platform;
}>;

type UpdateResult = Readonly<{
  readonly ok: boolean;
  readonly channel: UpdateChannel;
  readonly from: string;
  readonly to: string | null;
  readonly updated: boolean;
  readonly skillRefreshed: boolean;
  readonly code?: string;
}>;

type BinaryInvocation = Readonly<{
  readonly command: string;
  readonly argsPrefix: readonly string[];
  readonly shell: boolean;
}>;

const lastToken = (output: string): string =>
  output
    .trim()
    .split(/\s+/u)
    .filter((token) => token !== "")
    .at(-1) ?? "";

const shortOutput = (text: string): string => {
  const collapsed = text.trim().replace(/\s+/gu, " ");
  return collapsed.length > 300 ? `${collapsed.slice(0, 300)}...` : collapsed;
};

const captureText = async (
  deps: UpdateCommandDeps,
  name: string,
  args: readonly string[]
): Promise<{ readonly code: number | null; readonly text: string }> => {
  const capture = deps.capture ?? captureCommand;
  const result = await capture(invocationFor(deps.platform ?? process.platform, name, args));
  return { code: result.code, text: result.stdout };
};

const lookupTargetVersion = async (
  deps: UpdateCommandDeps,
  channel: UpdateChannel
): Promise<string> => {
  const tag = channelTag(channel);
  const capture = deps.capture ?? captureCommand;
  const result = await capture(
    invocationFor(deps.platform ?? process.platform, "npm", [
      "view",
      `${PACKAGE_NAME}@${tag}`,
      "version",
    ])
  );
  if (result.code !== 0) {
    const detail = shortOutput(result.stderr);
    throw new Error(
      `npm view ${PACKAGE_NAME}@${tag} version failed${detail === "" ? "" : `: ${detail}`}`
    );
  }
  const version = lastToken(result.stdout);
  if (!isValidVersion(version)) {
    throw new Error(
      `npm view ${PACKAGE_NAME}@${tag} version returned ${JSON.stringify(version || result.stdout.trim())}, which is not a version.`
    );
  }
  return version;
};

const lookupGlobalRoot = async (deps: UpdateCommandDeps): Promise<string> => {
  const { code, text } = await captureText(deps, "npm", ["root", "-g"]);
  const root = lastToken(text);
  if (code !== 0 || root === "") {
    throw new Error("npm root -g did not return a directory");
  }
  return root;
};

const newBinaryCandidates = async (
  deps: UpdateCommandDeps,
  globalRoot: string
): Promise<readonly BinaryInvocation[]> => {
  const platform = deps.platform ?? process.platform;
  const candidates: BinaryInvocation[] = [];
  const seen = new Set<string>();
  const add = (invocation: BinaryInvocation) => {
    const key = `${invocation.command}\0${invocation.argsPrefix.join("\0")}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(invocation);
    }
  };
  const addShim = (path: string) => {
    add({
      command: path,
      argsPrefix: [],
      shell: platform === "win32" && path.endsWith(".cmd"),
    });
  };

  try {
    const { code, text } = await captureText(deps, "npm", ["prefix", "-g"]);
    const prefix = lastToken(text);
    if (code === 0 && prefix !== "") {
      addShim(
        platform === "win32" ? join(prefix, "plansplease.cmd") : join(prefix, "bin", "plansplease")
      );
    }
  } catch {
    // The derived shim and package entry below are fallbacks.
  }

  if (platform === "win32") {
    addShim(join(dirname(globalRoot), "plansplease.cmd"));
  } else {
    const prefix = globalRoot.endsWith(join("lib", "node_modules"))
      ? dirname(dirname(globalRoot))
      : dirname(globalRoot);
    addShim(join(prefix, "bin", "plansplease"));
  }

  add({
    command: process.execPath,
    argsPrefix: [join(globalPackagePath(globalRoot), "dist", "index.js")],
    shell: false,
  });
  return candidates;
};

const verifyNewBinary = async (
  deps: UpdateCommandDeps,
  globalRoot: string,
  target: string
): Promise<BinaryInvocation> => {
  const capture = deps.capture ?? captureCommand;
  const seen: string[] = [];
  for (const candidate of await newBinaryCandidates(deps, globalRoot)) {
    const entry = candidate.argsPrefix[0];
    if (
      candidate.command !== process.execPath &&
      entry === undefined &&
      !existsSync(candidate.command)
    ) {
      continue;
    }
    if (entry !== undefined && !existsSync(entry)) {
      continue;
    }
    let version: string | undefined;
    try {
      const result = await capture({
        command: candidate.command,
        args: [...candidate.argsPrefix, "--version"],
        shell: candidate.shell,
      });
      if (result.code === 0) {
        version = parseVersionOutput(`${result.stdout}\n${result.stderr}`);
      }
    } catch {
      version = undefined;
    }
    if (version === target) {
      return candidate;
    }
    if (version !== undefined) {
      seen.push(version);
    }
  }
  throw new Error(
    seen.length > 0
      ? `npm installed ${PACKAGE_NAME}, but the new binary reports ${seen.join(", ")} instead of ${target}.`
      : `npm installed ${PACKAGE_NAME}, but the new plansplease binary could not be run to verify version ${target}.`
  );
};

const executeUpdate = async (
  application: LocalApplication,
  stdout: StdoutWriter,
  deps: UpdateCommandDeps,
  options: Readonly<{
    readonly channel: UpdateChannel;
    readonly explicitChannel: boolean;
    readonly check: boolean;
    readonly json: boolean;
  }>
): Promise<number> => {
  const stderr = deps.stderr ?? writeStderr;
  const { channel, explicitChannel, check, json } = options;
  const from = deps.version;
  let to: string | null = null;

  const writeResult = async (result: UpdateResult, text: string): Promise<number> => {
    if (json) {
      await stdout(`${JSON.stringify(result)}\n`);
    } else if (result.ok) {
      await stdout(text);
    } else {
      stderr(text.endsWith("\n") ? text : `${text}\n`);
    }
    return result.ok ? 0 : 1;
  };

  const fail = (code: string, message: string): Promise<number> =>
    writeResult(
      { ok: false, channel, from, to, updated: false, skillRefreshed: false, code },
      message
    );

  try {
    to = await lookupTargetVersion(deps, channel);
  } catch (cause) {
    return fail("update-failed", `Could not check for a plansplease update: ${describe(cause)}`);
  }

  const decision = evaluateUpdateTarget({ from, to, explicitChannel, check });
  if (decision.action === "refuse") {
    return fail(decision.code, decision.message);
  }
  if (decision.action === "up-to-date") {
    return writeResult(
      { ok: true, channel, from, to, updated: false, skillRefreshed: false },
      `plansplease ${from} is up to date (${channel}).\n`
    );
  }
  if (check) {
    const newer = compareVersions(to, from) > 0;
    return writeResult(
      { ok: true, channel, from, to, updated: false, skillRefreshed: false },
      newer
        ? `Update available: plansplease ${from} → ${to} (${channel}). Run plansplease update${explicitChannel ? ` --channel ${channel}` : ""}.\n`
        : `The ${channel} channel reports plansplease ${to}, which is older than the installed ${from}. Run plansplease update --channel ${channel} to downgrade.\n`
    );
  }

  const exactInstallCommand = `npm install -g ${PACKAGE_NAME}@${to}`;
  let globalRoot: string;
  try {
    globalRoot = await lookupGlobalRoot(deps);
  } catch (cause) {
    return fail(
      "unsupported-install",
      `plansplease does not look like a global npm installation (${describe(cause)}). Run ${exactInstallCommand} yourself to update.`
    );
  }
  if (!isGlobalInstall({ packageRoot: deps.packageRoot, globalRoot })) {
    return fail(
      "unsupported-install",
      `plansplease is not running from a global npm installation, so it cannot update itself. Run ${exactInstallCommand} yourself to update.`
    );
  }

  try {
    const status = await Effect.runPromise(application.inspect());
    if (status.state === "running") {
      await Effect.runPromise(application.stop());
      stderr("Stopped the running plansplease daemon before updating.\n");
    }
  } catch (cause) {
    return fail(
      "update-failed",
      `Could not stop the running plansplease daemon before updating: ${describe(cause)}`
    );
  }

  const inherit = deps.inherit ?? inheritCommand;
  let installCode: number | null;
  try {
    installCode = await inherit(
      invocationFor(deps.platform ?? process.platform, "npm", [
        "install",
        "-g",
        `${PACKAGE_NAME}@${to}`,
      ])
    );
  } catch (cause) {
    return fail("install-failed", `Could not run ${exactInstallCommand}: ${describe(cause)}`);
  }
  if (installCode !== 0) {
    return fail(
      "install-failed",
      `${exactInstallCommand} failed${installCode === null ? "" : ` with code ${installCode}`}. plansplease was not updated; run the command again to retry.`
    );
  }

  let verified: BinaryInvocation;
  try {
    verified = await verifyNewBinary(deps, globalRoot, to);
  } catch (cause) {
    return fail(
      "verify-failed",
      `plansplease was installed, but verifying the new binary failed: ${describe(cause)}`
    );
  }

  let skillRefreshed = false;
  let skillInstalled = false;
  try {
    const settings = await Effect.runPromise(application.readSettings());
    skillInstalled = settings.skill?.choice === "installed";
  } catch {
    skillInstalled = false;
  }
  if (skillInstalled) {
    try {
      const args = [...verified.argsPrefix, "skill", "install"];
      const code = json
        ? (
            await (deps.capture ?? captureCommand)({
              command: verified.command,
              args,
              shell: verified.shell,
            })
          ).code
        : await inherit({ command: verified.command, args, shell: verified.shell });
      if (code === 0) {
        skillRefreshed = true;
      } else {
        stderr(
          `Updated plansplease to ${to}, but the agent skill could not be refreshed. Run plansplease skill install.\n`
        );
      }
    } catch {
      stderr(
        `Updated plansplease to ${to}, but the agent skill could not be refreshed. Run plansplease skill install.\n`
      );
    }
  }

  return writeResult(
    { ok: true, channel, from, to, updated: true, skillRefreshed },
    `plansplease updated ${from} → ${to} (${channel}).\n`
  );
};

export const runUpdateCommand = (
  application: LocalApplication,
  args: readonly string[],
  stdout: StdoutWriter,
  deps: UpdateCommandDeps
): Effect.Effect<number, CliError> =>
  parseOptions(args, {
    allowJson: true,
    allowCheck: true,
    valueOptions: ["--channel"],
    helpTopic: "update",
  }).pipe(
    Effect.flatMap((parsed): Effect.Effect<number, CliError> => {
      if (parsed.help) {
        return writeOutput(stdout, formatHelp("update")).pipe(Effect.as(0));
      }
      if (parsed.operands.length > 0) {
        return Effect.fail(
          unexpectedArguments(
            parsed.operands,
            `Unexpected arguments: ${parsed.operands.join(" ")}\n\n${formatHelp("update")}`
          )
        );
      }
      const channelValue = parsed.named?.["--channel"];
      if (channelValue !== undefined && !isUpdateChannel(channelValue)) {
        return Effect.fail(
          new InvalidOptionValueError({
            option: "--channel",
            value: channelValue,
            message: `Invalid --channel: ${channelValue}. Use dev or stable.\n\n${formatHelp("update")}`,
          })
        );
      }
      const explicitChannel = channelValue !== undefined;
      const channel = channelValue ?? inferChannel(deps.version);
      return Effect.tryPromise({
        try: () =>
          executeUpdate(application, stdout, deps, {
            channel,
            explicitChannel,
            check: parsed.check,
            json: parsed.json,
          }),
        catch: (cause) =>
          cause instanceof UpdateCommandError
            ? cause
            : new UpdateCommandError({ cause, message: describe(cause) }),
      });
    })
  );
