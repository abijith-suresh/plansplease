import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runBuildOnce, withBuildSession } from "./build-once.mjs";
import { tempDirSync } from "./test-helpers.mjs";

test("build-once skips repeated runs in a session only when outputs exist", async (t) => {
  const root = tempDirSync(t, "plansplease-build-once-");
  const counterFile = join(root, "count.txt");
  const outputFile = join(root, "dist", "index.js");

  await withBuildSession(async (sessionDir) => {
    const env = { ...process.env, PLANSPLEASE_BUILD_SESSION: sessionDir };
    const increment = [
      "node",
      "-e",
      `const fs = require("node:fs"); const path = require("node:path");
       const count = fs.existsSync(${JSON.stringify(counterFile)}) ? Number(fs.readFileSync(${JSON.stringify(counterFile)}, "utf8")) : 0;
       fs.writeFileSync(${JSON.stringify(counterFile)}, String(count + 1));
       fs.mkdirSync(path.dirname(${JSON.stringify(outputFile)}), { recursive: true });
       fs.writeFileSync(${JSON.stringify(outputFile)}, "ok");`,
    ];

    assert.equal(
      await runBuildOnce(["demo", "--outputs", outputFile, "--", ...increment], { env }),
      0
    );
    assert.equal(
      await runBuildOnce(["demo", "--outputs", outputFile, "--", ...increment], { env }),
      0
    );
    assert.equal(existsSync(outputFile), true);
    assert.equal(
      Number((await import("node:fs")).readFileSync(counterFile, "utf8")),
      1,
      "second build in the same session should be skipped"
    );

    rmSync(outputFile);
    assert.equal(
      await runBuildOnce(["demo", "--outputs", outputFile, "--", ...increment], { env }),
      0
    );
    assert.equal(
      Number((await import("node:fs")).readFileSync(counterFile, "utf8")),
      2,
      "missing output should trigger rebuild even when marked"
    );
  }, {});
});

test("build-once runs custom-arg invocations without skipping or poisoning the default marker", async (t) => {
  const root = tempDirSync(t, "plansplease-build-once-args-");
  const defaultOut = join(root, "dist", "index.html");
  const customOut = join(root, "custom", "index.html");
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(defaultOut, "default");

  await withBuildSession(async (sessionDir) => {
    const env = { ...process.env, PLANSPLEASE_BUILD_SESSION: sessionDir };
    const script = `const fs = require("node:fs"); const path = require("node:path");
      const out = process.argv[1];
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, "built");`;
    assert.equal(
      await runBuildOnce(
        [
          "site",
          "--outputs",
          defaultOut,
          "--base-args",
          "3",
          "--",
          "node",
          "-e",
          script,
          customOut,
        ],
        { env }
      ),
      0
    );
    assert.equal(existsSync(customOut), true);
    assert.equal(existsSync(join(sessionDir, "site.done")), false);
  }, {});
});
