import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { LocalApplication } from "@plansplease/local";
import { Effect } from "effect";
import { InvalidOptionValueError, parseOptions } from "../arguments.js";
import {
  assessUpdateCheck,
  channelTag,
  COMMAND_TIMEOUTS,
  compareVersions,
  evaluateUpdateTarget,
  globalPackagePath,
  inferChannel,
  invocationFor,
  isGlobalInstall,
  isPlaceholderVersion,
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
import {
  canonicalSkillsDir,
  canonicalSkillsPresent,
  readSkillPreference,
  resolveAppDataDir,
} from "./skill.js";

export type UpdateCommandDeps = Readonly<{
  readonly version: string;
  readonly packageRoot: string;
  readonly stderr?: (message: string) => void;
  readonly capture?: CommandCapture;
  readonly inherit?: CommandInherit;
  readonly platform?: NodeJS.Platform;
  readonly appDataDir?: string;
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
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
  /** The file whose existence makes this candidate runnable. */
  readonly existsPath: string;
}>;

const lastToken = (output: string): string =>
  output
    .trim()
    .split(/\s+/u)
    .filter((token) => token !== "")
    .at(-1) ?? "";

/** The last non-empty line, trimmed at the ends only — paths may contain spaces. */
const lastLine = (output: string): string =>
  output
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .at(-1)
    ?.trim() ?? "";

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
  const root = lastLine(text);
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
    if (platform === "win32") {
      // A .cmd shim cannot be spawned directly and must never go through
      // shell:true (DEP0190 quoting mangling); run it via cmd.exe instead.
      add({
        command: process.env["ComSpec"] ?? "cmd.exe",
        argsPrefix: ["/d", "/s", "/c", path],
        shell: false,
        existsPath: path,
      });
    } else {
      add({ command: path, argsPrefix: [], shell: false, existsPath: path });
    }
  };

  // The new install's entry point first: spawn this Node binary with the
  // global root's dist/index.js. The installed shims are tried next.
  const entryPath = join(globalPackagePath(globalRoot), "dist", "index.js");
  add({
    command: process.execPath,
    argsPrefix: [entryPath],
    shell: false,
    existsPath: entryPath,
  });

  try {
    const { code, text } = await captureText(deps, "npm", ["prefix", "-g"]);
    const prefix = lastLine(text);
    if (code === 0 && prefix !== "") {
      addShim(
        platform === "win32" ? join(prefix, "plansplease.cmd") : join(prefix, "bin", "plansplease")
      );
    }
  } catch {
    // The derived shim below is a fallback.
  }

  if (platform === "win32") {
    addShim(join(dirname(globalRoot), "plansplease.cmd"));
  } else {
    const prefix = globalRoot.endsWith(join("lib", "node_modules"))
      ? dirname(dirname(globalRoot))
      : dirname(globalRoot);
    addShim(join(prefix, "bin", "plansplease"));
  }

  return candidates;
};

const candidateExists = (candidate: BinaryInvocation): boolean => existsSync(candidate.existsPath);

const runCandidateVersion = async (
  deps: UpdateCommandDeps,
  candidate: BinaryInvocation
): Promise<string | undefined> => {
  const capture = deps.capture ?? captureCommand;
  try {
    const result = await capture({
      command: candidate.command,
      args: [...candidate.argsPrefix, "--version"],
      shell: candidate.shell,
      timeoutMs: COMMAND_TIMEOUTS.versionVerifyMs,
    });
    return result.code === 0 ? parseVersionOutput(`${result.stdout}\n${result.stderr}`) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Verifies the update by running the new install's entry point via this
 * Node binary (`<global root>/@abijith-suresh/plansplease/dist/index.js`),
 * then the installed shim users actually invoke (resolved from the npm
 * global bin directory; a `.cmd` shim runs through cmd.exe, never a shell).
 */
const verifyNewBinary = async (
  deps: UpdateCommandDeps,
  globalRoot: string,
  target: string
): Promise<BinaryInvocation> => {
  const seen: string[] = [];
  for (const candidate of await newBinaryCandidates(deps, globalRoot)) {
    if (!candidateExists(candidate)) {
      continue;
    }
    const version = await runCandidateVersion(deps, candidate);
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

/** Whether any candidate binary still answers `--version` with a version. */
const binaryAnswers = async (deps: UpdateCommandDeps, globalRoot: string): Promise<boolean> => {
  for (const candidate of await newBinaryCandidates(deps, globalRoot)) {
    if (!candidateExists(candidate)) {
      continue;
    }
    if ((await runCandidateVersion(deps, candidate)) !== undefined) {
      return true;
    }
  }
  return false;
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
      if (!result.ok) {
        // The JSON object stays machine-readable on stdout; the human
        // message (including any recovery command) goes to stderr.
        stderr(text.endsWith("\n") ? text : `${text}\n`);
      }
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
    return fail(
      "update-check-failed",
      `Could not check for a plansplease update: ${describe(cause)}`
    );
  }

  if (check) {
    // A check is read-only and works for any install method: it reports the
    // versions and notes when a real update would be refused.
    const assessment = assessUpdateCheck({ from, to, explicitChannel });
    let installMethod = "unsupported";
    try {
      const globalRoot = await lookupGlobalRoot(deps);
      if (isGlobalInstall({ packageRoot: deps.packageRoot, globalRoot })) {
        installMethod = "global-npm";
      }
    } catch {
      installMethod = "unsupported";
    }
    const reasons: string[] = [];
    if (assessment.refusalCode !== undefined && assessment.note !== undefined) {
      reasons.push(assessment.note);
    }
    if (installMethod === "unsupported" && assessment.updateAvailable) {
      reasons.push(
        "An update would be refused because this is not a global npm installation (unsupported-install)."
      );
    }
    const note = reasons.length > 0 ? reasons.join(" ") : undefined;
    const report = {
      from,
      to,
      channel,
      updateAvailable: assessment.updateAvailable,
      installMethod,
      ...(note === undefined ? {} : { note }),
    };
    const mainText = isPlaceholderVersion(to)
      ? `plansplease ${from} (${channel}). The ${channel} channel reports ${to}, which looks like a placeholder.`
      : compareVersions(to, from) === 0
        ? `plansplease ${from} is up to date (${channel}); npm reports ${to}.`
        : compareVersions(to, from) < 0 && !explicitChannel
          ? `The ${channel} channel reports ${to}, which is older than the installed ${from}.`
          : compareVersions(to, from) < 0
            ? `Downgrade available: plansplease ${from} → ${to} (${channel}).`
            : `Update available: plansplease ${from} → ${to} (${channel}).`;
    const text = `${mainText} Install method: ${installMethod}.${note === undefined ? "" : ` ${note}`}\n`;
    if (json) {
      await stdout(`${JSON.stringify(report)}\n`);
    } else {
      await stdout(text);
    }
    return 0;
  }

  const decision = evaluateUpdateTarget({ from, to, explicitChannel, check: false });
  if (decision.action === "refuse") {
    return fail(decision.code, decision.message);
  }
  if (decision.action === "up-to-date") {
    return writeResult(
      { ok: true, channel, from, to, updated: false, skillRefreshed: false },
      `plansplease ${from} is up to date (${channel}).\n`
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

  // Decide on a skill refresh from disk and the stored preference before
  // anything is replaced: refresh when the choice is installed or when
  // canonical skill copies are present.
  let refreshSkill = false;
  try {
    const preference = await readSkillPreference(
      deps.appDataDir ?? resolveAppDataDir(deps.env ?? process.env)
    );
    refreshSkill =
      preference?.choice === "installed" ||
      canonicalSkillsPresent(canonicalSkillsDir(deps.homeDir ?? homedir()));
  } catch {
    refreshSkill = false;
  }

  let wasRunning = false;
  try {
    const status = await Effect.runPromise(application.inspect());
    wasRunning = status.state === "running";
    if (wasRunning) {
      await Effect.runPromise(application.stop());
      stderr("Stopped the running plansplease daemon before updating.\n");
    }
  } catch (cause) {
    return fail(
      "stop-failed",
      `Could not stop the running plansplease daemon before updating: ${describe(cause)} Stop it with Ctrl+C there, then run update again.`
    );
  }

  const recoverAfterFailure = async (code: string, lead: string): Promise<number> => {
    const oldAnswers = await binaryAnswers(deps, globalRoot);
    let relaunched = false;
    if (oldAnswers && wasRunning) {
      try {
        await Effect.runPromise(application.start());
        relaunched = true;
      } catch {
        relaunched = false;
      }
    }
    const parts = [lead];
    if (oldAnswers) {
      parts.push(
        wasRunning
          ? relaunched
            ? "The previous plansplease still answers --version and the daemon was restarted."
            : "The previous plansplease still answers --version, but the daemon could not be restarted; run plansplease start."
          : "The previous plansplease still answers --version."
      );
    } else {
      parts.push("The previous plansplease no longer answers --version.");
    }
    parts.push(`Run \`${exactInstallCommand}\` to finish the update.`);
    return fail(code, parts.join(" "));
  };

  const installInvocation = invocationFor(deps.platform ?? process.platform, "npm", [
    "install",
    "-g",
    `${PACKAGE_NAME}@${to}`,
  ]);
  try {
    if (json) {
      // Captured so npm's own output cannot corrupt the one JSON object on
      // stdout; truncated stderr is surfaced when the install fails.
      const capture = deps.capture ?? captureCommand;
      const result = await capture(installInvocation);
      if (result.code !== 0) {
        const detail = shortOutput(result.stderr);
        return recoverAfterFailure(
          "install-failed",
          `${exactInstallCommand} failed${result.code === null ? "" : ` with code ${result.code}`}${detail === "" ? "" : `: ${detail}`}. plansplease was not updated.`
        );
      }
    } else {
      const inherit = deps.inherit ?? inheritCommand;
      const installCode = await inherit(installInvocation);
      if (installCode !== 0) {
        return recoverAfterFailure(
          "install-failed",
          `${exactInstallCommand} failed${installCode === null ? "" : ` with code ${installCode}`}. plansplease was not updated.`
        );
      }
    }
  } catch (cause) {
    return recoverAfterFailure(
      "install-failed",
      `Could not run ${exactInstallCommand}: ${describe(cause)}`
    );
  }

  let verified: BinaryInvocation;
  try {
    verified = await verifyNewBinary(deps, globalRoot, to);
  } catch (cause) {
    return recoverAfterFailure(
      "verify-failed",
      `plansplease was installed, but verifying the new binary failed: ${describe(cause)}`
    );
  }

  let skillRefreshed = false;
  if (refreshSkill) {
    try {
      const capture = deps.capture ?? captureCommand;
      const result = await capture({
        command: verified.command,
        args: [...verified.argsPrefix, "skill", "install"],
        shell: verified.shell,
        timeoutMs: COMMAND_TIMEOUTS.skillsCliMs,
      });
      if (result.code === 0) {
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
