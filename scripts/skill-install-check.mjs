import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The publish workflow runs this in the job that packs the tarball. Use the skills
// CLI from the lockfile, so that nothing unchecked is downloaded there.
using temp = mkdtempDisposableSync(join(tmpdir(), "plansplease-skills-"));
const home = join(temp.path, "home");
const project = join(temp.path, "project");
mkdirSync(home);
mkdirSync(project);

execFileSync(
  process.execPath,
  [
    resolve("node_modules/skills/bin/cli.mjs"),
    "add",
    resolve("apps/cli/skills"),
    "-a",
    "codex",
    "-y",
    "--copy",
  ],
  {
    cwd: project,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PLANSPLEASE_HOME: join(temp.path, "store"),
      DISABLE_TELEMETRY: "1",
      DO_NOT_TRACK: "1",
    },
    stdio: "inherit",
  }
);
for (const file of [
  "plansplease/SKILL.md",
  "create-html/SKILL.md",
  "create-html/references/browser-native-patterns.md",
])
  assert(
    statSync(join(project, ".agents/skills", file), { throwIfNoEntry: false })?.isFile(),
    `Missing installed skill file ${file}`
  );
