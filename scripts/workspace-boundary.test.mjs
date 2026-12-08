import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { auditWorkspaceBoundaries } from "./workspace-boundary.mjs";

const workspaces = [
  ["packages/core", "@plansplease/core"],
  ["packages/design", "@plansplease/design"],
  ["packages/storage", "@plansplease/storage"],
  ["packages/daemon", "@plansplease/daemon"],
  ["packages/local", "@plansplease/local"],
  ["apps/cli", "@abijith-suresh/plansplease"],
  ["apps/app", "@plansplease/app"],
  ["apps/cloud", "@plansplease/cloud"],
  ["apps/site", "@plansplease/site"],
  ["apps/docs", "@plansplease/docs"],
];
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "plansplease-boundaries-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, contents) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof contents === "string" ? contents : JSON.stringify(contents));
  };
  write("package.json", { workspaces: ["apps/*", "packages/*"] });
  for (const [path, name] of workspaces) write(`${path}/package.json`, { name });
  return { root, write };
}
const edges = (root) =>
  auditWorkspaceBoundaries(root).map(({ file, target }) => ({ file, target }));

test("repository manifests and authored imports follow workspace dependency direction", () => {
  assert.deepEqual(auditWorkspaceBoundaries(fileURLToPath(new URL("..", import.meta.url))), []);
});

test("manifest checks allow declared directions and reject reverse dependencies", (t) => {
  const { root, write } = fixture(t);
  write("packages/storage/package.json", {
    name: "@plansplease/storage",
    dependencies: { "@plansplease/core": "0.1.0" },
  });
  write("packages/core/package.json", {
    name: "@plansplease/core",
    devDependencies: { "@plansplease/daemon": "0.1.0" },
  });
  assert.deepEqual(edges(root), [
    { file: "packages/core/package.json", target: "@plansplease/daemon" },
  ]);
});

test("source checks inspect imports, exports, type imports, and literal module calls", (t) => {
  const { root, write } = fixture(t);
  write(
    "packages/core/src/imports.ts",
    `
    import "@plansplease/daemon";
    export * from "@plansplease/storage";
    type Document = import("@plansplease/app").Document;
    const load = () => import("@plansplease/local");
    const legacy = require("@abijith-suresh/plansplease");
  `
  );
  assert.deepEqual(
    auditWorkspaceBoundaries(root).map(({ specifier }) => specifier),
    [
      "@abijith-suresh/plansplease",
      "@plansplease/app",
      "@plansplease/daemon",
      "@plansplease/local",
      "@plansplease/storage",
    ]
  );
});

test("relative and TypeScript path imports resolve to their workspace", (t) => {
  const { root, write } = fixture(t);
  write("packages/daemon/src/index.ts", "export const daemon = true;");
  write("apps/app/tsconfig.json", {
    compilerOptions: { paths: { "@internal/*": ["../../packages/daemon/src/*"] } },
  });
  write(
    "apps/app/src/index.ts",
    'import "@internal/index"; import "../../../packages/daemon/src/index.ts";'
  );
  assert.deepEqual(edges(root), [
    { file: "apps/app/src/index.ts", target: "@plansplease/daemon" },
    { file: "apps/app/src/index.ts", target: "@plansplease/daemon" },
  ]);
});

test("Astro frontmatter, scripts, and expressions use the same import check", (t) => {
  const { root, write } = fixture(t);
  write(
    "apps/site/src/page.astro",
    `---
import "@plansplease/app";
---
<script>import "@plansplease/daemon";</script>
<div>{import("@plansplease/storage")}</div>
<p>import "@plansplease/local";</p>
<script type="application/json">{"example":"@plansplease/core"}</script>`
  );
  assert.deepEqual(
    auditWorkspaceBoundaries(root).map(({ specifier }) => specifier),
    ["@plansplease/app", "@plansplease/daemon", "@plansplease/storage"]
  );
});

test("comments, strings, tests, and generated outputs do not create source dependencies", (t) => {
  const { root, write } = fixture(t);
  for (const path of [
    "test/example.ts",
    "dist/index.js",
    "src/_generated/api.ts",
    "src/example.test.ts",
  ]) {
    write(`packages/core/${path}`, 'import "@plansplease/daemon";');
  }
  write(
    "packages/core/src/index.ts",
    `// import "@plansplease/daemon";
    const example = 'import "@plansplease/daemon";';`
  );
  assert.deepEqual(edges(root), []);
});
