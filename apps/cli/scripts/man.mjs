// Generates dist/plansplease.1 from the CLI's own help text, so the manual
// never drifts from `plansplease help`. Run after tsc has emitted dist/help.js.
import { readFileSync, writeFileSync } from "node:fs";
import { COMMANDS, formatHelp } from "../dist/help.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const escapeLine = (line) => {
  const text = line.replace(/\\/g, "\\e").replace(/-/g, "\\-");
  return /^[.']/.test(text) ? `\\&${text}` : text;
};

const preformatted = (text) => [".nf", ...text.trimEnd().split("\n").map(escapeLine), ".fi"];

const renderManPage = () =>
  [
    `.TH PLANSPLEASE 1 "" "plansplease ${version}" "User Commands"`,
    ".SH NAME",
    "plansplease \\- preview HTML files and folders at immutable local URLs",
    ".SH SYNOPSIS",
    ...preformatted(formatHelp()),
    ".SH COMMANDS",
    ...COMMANDS.flatMap((command) => [`.SS ${command}`, ...preformatted(formatHelp(command))]),
    ".SH OUTPUT",
    "Results go to standard output and errors to standard error.",
    "With \\-\\-json, a command writes one JSON object followed by a newline,",
    "and a failure writes an error object to standard error.",
    ".SH FILES",
    "Snapshots, daemon state (under runtime) and settings.json live in the data directory:",
    "$XDG_DATA_HOME/plansplease or ~/.local/share/plansplease on Linux,",
    "~/Library/Application Support/plansplease on macOS, and",
    "%LOCALAPPDATA%\\eplansplease on Windows.",
    ".SH EXIT STATUS",
    "0 when the command succeeds; 1 when it fails or its arguments are invalid.",
    "",
  ].join("\n");

writeFileSync(new URL("../dist/plansplease.1", import.meta.url), renderManPage());
