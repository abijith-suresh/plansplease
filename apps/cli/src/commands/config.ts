import {
  formatStorageSize,
  parseExpiryDays,
  parseStorageSize,
  type StorageSettings,
} from "@plansplease/core";
import type { LocalApplication, LocalSettings } from "@plansplease/local";
import { Effect } from "effect";
import { parseOptions } from "../arguments.js";
import { formatHelp } from "../help.js";
import {
  ConfigCommandError,
  describe,
  unexpectedArguments,
  writeCommandResult,
  writeOutput,
  type CliError,
  type OutputFormat,
  type StdoutWriter,
} from "../output.js";

const KEYS = {
  "storage-cap": "capBytes",
  "expiry-days": "expiryDays",
} as const satisfies Record<string, keyof StorageSettings>;
type Key = keyof typeof KEYS;

const isKey = (value: string | undefined): value is Key =>
  value !== undefined && Object.hasOwn(KEYS, value);

export const formatCap = (capBytes: number | null) =>
  capBytes === null ? "off" : formatStorageSize(capBytes);
export const formatExpiry = (expiryDays: number | null) =>
  expiryDays === null ? "off" : `${expiryDays} day${expiryDays === 1 ? "" : "s"}`;

const formatValue = (key: Key, settings: StorageSettings) =>
  key === "storage-cap" ? formatCap(settings.capBytes) : formatExpiry(settings.expiryDays);

const forJson = ({ capBytes, expiryDays, path }: LocalSettings) => ({
  capBytes,
  expiryDays,
  path,
});

const usageError = (operands: readonly string[], message: string) =>
  unexpectedArguments(operands, `${message}\n\n${formatHelp("config")}`);

const parseValue = (key: Key, value: string): Effect.Effect<number, ConfigCommandError> =>
  Effect.try({
    try: () => (key === "storage-cap" ? parseStorageSize(value) : parseExpiryDays(value)),
    catch: (cause) =>
      new ConfigCommandError({
        key,
        cause,
        message: `Invalid value for ${key}: ${describe(cause)}`,
      }),
  });

const changedMessage = (key: Key, settings: StorageSettings) => {
  if (key === "storage-cap") {
    return settings.capBytes === null
      ? "Size cap is off. Local snapshots can use any amount of space.\n"
      : `Size cap set to ${formatCap(settings.capBytes)}. Publishing fails when local snapshots would go past it.\n`;
  }
  return settings.expiryDays === null
    ? "Expiry is off. Snapshots stay until you delete them.\n"
    : `Snapshots not opened for ${formatExpiry(settings.expiryDays)} are now deleted automatically.\n`;
};

export const runConfigCommand = (
  application: LocalApplication,
  args: readonly string[],
  stdout: StdoutWriter
): Effect.Effect<number, CliError> =>
  parseOptions(args, { allowJson: true, helpTopic: "config" }).pipe(
    Effect.flatMap((parsed): Effect.Effect<number, CliError> => {
      if (parsed.help) return writeOutput(stdout, formatHelp("config")).pipe(Effect.as(0));
      const format: OutputFormat = parsed.json ? "json" : "text";
      const [action = "get", key, value, ...extra] = parsed.operands;
      const failure = (cause: unknown) =>
        new ConfigCommandError({
          ...(isKey(key) ? { key } : {}),
          cause,
          message: `Could not ${action === "get" ? "read" : "change"} settings: ${describe(cause)}`,
        });

      if (action === "get") {
        if (value !== undefined || (key !== undefined && !isKey(key))) {
          return Effect.fail(
            usageError(
              parsed.operands,
              key !== undefined && !isKey(key) ? `Unknown key: ${key}` : "Too many arguments."
            )
          );
        }
        return application.readSettings().pipe(
          Effect.mapError(failure),
          Effect.flatMap((settings) =>
            writeCommandResult(stdout, format, forJson(settings), (current) =>
              key === undefined
                ? `storage-cap  ${formatCap(current.capBytes)}\nexpiry-days  ${formatExpiry(current.expiryDays)}\n`
                : `${formatValue(key, current)}\n`
            )
          ),
          Effect.as(0)
        );
      }

      if (action !== "set" && action !== "unset") {
        return Effect.fail(usageError(parsed.operands, `Unknown config action: ${action}`));
      }
      if (!isKey(key)) {
        return Effect.fail(
          usageError(parsed.operands, key === undefined ? "Missing key." : `Unknown key: ${key}`)
        );
      }
      if (action === "set" ? value === undefined || extra.length > 0 : value !== undefined) {
        return Effect.fail(
          usageError(
            parsed.operands,
            action === "set" ? `Expected one value for ${key}.` : "Too many arguments."
          )
        );
      }
      const field = KEYS[key];
      const change = (next: number | null) =>
        application.updateSettings({ [field]: next }).pipe(
          Effect.mapError(failure),
          Effect.flatMap((settings) =>
            writeCommandResult(stdout, format, forJson(settings), (saved) =>
              changedMessage(key, saved)
            )
          ),
          Effect.as(0)
        );
      return action === "unset"
        ? change(null)
        : parseValue(key, value ?? "").pipe(Effect.flatMap(change));
    })
  );
