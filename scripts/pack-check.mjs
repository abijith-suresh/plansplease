import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";

const {
  values: { tarball },
} = parseArgs({ options: { tarball: { type: "string" } } });
if (tarball !== undefined) assert(isAbsolute(tarball), "Expected an absolute tarball path");
using temp = mkdtempDisposableSync(join(tmpdir(), "plansplease-pack-"));
const cwd = temp.path;
const prefix = join(cwd, "global préfix");
const windows = process.platform === "win32";
const env = {
  ...process.env,
  PLANSPLEASE_HOME: join(cwd, "home"),
  npm_config_cache: join(cwd, "cache"),
};
const npm =
  process.env.npm_execpath ??
  join(
    dirname(process.execPath),
    windows ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js"
  );
process.stdout.write(`Checking the package with ${process.env.npm_config_user_agent}\n`);
const source = tarball
  ? ["--dry-run", "--ignore-scripts", tarball]
  : ["--workspace", "apps/cli", "--pack-destination", cwd];
// npm 11 reports an array, npm 12 an object keyed by package name.
const [pack] = Object.values(
  JSON.parse(execFileSync(process.execPath, [npm, "pack", "--json", ...source], { env }))
);
const expected = [
  "LICENSE",
  "README.md",
  "package.json",
  "skills/create-html/SKILL.md",
  "skills/create-html/assets/document.html",
  "skills/create-html/references/browser-native-patterns.md",
  "skills/plansplease/SKILL.md",
  "dist/THIRD-PARTY-LICENSES.txt",
  "dist/cli.js",
  "dist/daemon.js",
  "dist/log.js",
  "dist/manager.js",
  "dist/ui/index.html",
  "dist/ui/assets/index.css",
  "dist/ui/assets/index.js",
  ...readdirSync("packages/design/fonts")
    .filter((file) => file.endsWith(".woff2"))
    .map((file) => `dist/ui/assets/${file}`),
];
const files = pack.files.map(({ path }) => path.replace(/-[\w-]{8}(?=\.(js|css|woff2)$)/, ""));
assert.deepEqual(files.sort(), expected.sort());

execFileSync(
  process.execPath,
  [
    npm,
    "install",
    "--global",
    "--prefix",
    prefix,
    "--ignore-scripts",
    "--offline",
    tarball ?? join(cwd, pack.filename),
  ],
  { cwd, env }
);
const pkg = join(prefix, windows ? "" : "lib", "node_modules/@abijith-suresh/plansplease");
const read = (file) => readFileSync(join(pkg, file), "utf8");
const manifest = JSON.parse(read("package.json"));
assert.equal(manifest.name, "@abijith-suresh/plansplease");
assert.equal(manifest.version, JSON.parse(readFileSync("apps/cli/package.json", "utf8")).version);
assert(!manifest.private && manifest.publishConfig.access === "public");
assert.equal(manifest.engines.node, ">=24.19.0");
assert.equal(manifest.bin.plansplease, "./dist/cli.js");
assert.match(read("dist/cli.js"), /^#!\/usr\/bin\/env node\n/);
for (const key of [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "bundleDependencies",
  "bundledDependencies",
])
  assert.deepEqual(Object.keys(manifest[key] ?? {}), [], key);
for (const hook of ["preinstall", "install", "postinstall", "prepare"])
  assert(!manifest.scripts[hook], hook);
assert.match(read("LICENSE"), /MIT License/);
const notices = read("dist/THIRD-PARTY-LICENSES.txt");
for (const name of ["solid-js", "@solidjs/web", "@solidjs/signals", "JetBrains Mono", "Onest"])
  assert(notices.includes(name), `Missing notice for ${name}`);

function run(...args) {
  const options = { cwd, env, encoding: "utf8", timeout: 30000 };
  return (
    windows
      ? execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(prefix, "plansplease.ps1"),
            ...args,
          ],
          options
        )
      : execFileSync(join(prefix, "bin/plansplease"), args, options)
  ).trim();
}
const json = (...args) => JSON.parse(run(...args, "--json"));
writeFileSync(join(cwd, "page.html"), "page");
mkdirSync(join(cwd, "site"));
writeFileSync(join(cwd, "site/index.html"), "folder");
writeFileSync(join(cwd, "site/style.css"), "body {}");
try {
  assert.equal(run("--version"), `plansplease ${manifest.version}`);
  assert.match(run("--help"), /plansplease publish/);
  const page = json("publish", "page.html");
  const site = json("publish", "site");
  assert.equal(await (await fetch(page.url)).text(), "page");
  assert.equal(await (await fetch(site.url)).text(), "folder");
  assert.equal(await (await fetch(`${site.url}style.css`)).text(), "body {}");
  assert.deepEqual(json("list").snapshots, [site, page]);
  assert.equal(run("get", page.id), "page");
  assert.equal(json("delete", page.id).id, page.id);
  assert.equal(json("status").snapshots, 1);
} finally {
  run("stop");
}
assert.deepEqual(json("status"), { running: false, home: env.PLANSPLEASE_HOME });

execFileSync(process.execPath, ["--test", "--test-concurrency=4", "apps/cli/test/*.test.mts"], {
  env: { ...env, PLANSPLEASE_TEST_CLI: join(pkg, "dist/cli.js") },
  stdio: "inherit",
});
