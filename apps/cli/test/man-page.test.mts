import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { COMMANDS, formatHelp } from "../dist/help.js";
import { cliPackageRoot } from "./support/helpers.mts";

const packageJson = JSON.parse(readFileSync(resolve(cliPackageRoot, "package.json"), "utf8"));
const manual = readFileSync(resolve(cliPackageRoot, packageJson.man), "utf8");

// Undo the roff escapes the generator applies to preformatted help lines.
const fromRoff = (line: string) =>
  line.replace(/^\\&/, "").replace(/\\-/g, "-").replace(/\\e/g, "\\");

const sections = () => {
  const blocks: string[] = [];
  let current: string[] | undefined;
  for (const line of manual.split("\n")) {
    if (line === ".nf") current = [];
    else if (line === ".fi" && current) {
      blocks.push(`${current.join("\n")}\n`);
      current = undefined;
    } else current?.push(fromRoff(line));
  }
  return blocks;
};

test("the packaged manual reproduces the root help and every command's help", () => {
  assert.match(manual, new RegExp(`plansplease ${packageJson.version.replace(/\./g, "\\.")}`));
  assert.deepEqual(sections(), [formatHelp(), ...COMMANDS.map((command) => formatHelp(command))]);
  for (const command of COMMANDS) assert.ok(manual.includes(`\n.SS ${command}\n`), command);
});

test("help text never starts a manual line with a control character", () => {
  const macros = new Set([".TH", ".SH", ".SS", ".nf", ".fi"]);
  for (const line of manual.split("\n")) {
    if (line.startsWith(".") || line.startsWith("'")) {
      assert.ok(macros.has(line.split(" ")[0] ?? ""), `unexpected control line: ${line}`);
    }
  }
});
