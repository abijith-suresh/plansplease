import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const publicPackageName = "@abijith-suresh/plansplease";

const copyRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "plansplease-version-packages-"));
  const ignoredDirectories = new Set([".git", "node_modules", "dist"]);

  cpSync(repositoryRoot, root, {
    recursive: true,
    filter: (source) => {
      const path = relative(repositoryRoot, source);
      return (
        !path.split(sep).some((part) => ignoredDirectories.has(part)) && !path.endsWith(".tgz")
      );
    },
  });
  symlinkSync(
    resolve(repositoryRoot, "node_modules"),
    join(root, "node_modules"),
    process.platform === "win32" ? "junction" : "dir"
  );

  const changesetDirectory = join(root, ".changeset");
  for (const file of readdirSync(changesetDirectory)) {
    if (file.endsWith(".md") && file !== "README.md") {
      rmSync(join(changesetDirectory, file));
    }
  }
  writeFileSync(
    join(changesetDirectory, "release.md"),
    `---\n"${publicPackageName}": major\n---\n\nVersion the scoped public package.\n`
  );

  return root;
};

const withRepositoryCopy = (callback) => {
  const root = copyRepository();
  try {
    return callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const expectedMajorVersion = (version) => {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([^+]+))?(?:\+.+)?$/.exec(version);
  assert.ok(match, `expected semver version, received ${version}`);
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  const prerelease = match[4];
  const nextMajor = prerelease !== undefined && minor === 0 && patch === 0 ? major : major + 1;
  return `${nextMajor}.0.0`;
};

const runMajorVersionCheck = (root, overrideVersion) => {
  const packagePath = join(root, "apps", "cli", "package.json");
  const rootPackagePath = join(root, "package.json");
  const lifecycleMarker = join(root, "lifecycle-ran");
  const packageBefore = JSON.parse(readFileSync(packagePath, "utf8"));
  if (overrideVersion !== undefined) {
    packageBefore.version = overrideVersion;
    writeFileSync(packagePath, `${JSON.stringify(packageBefore, null, 2)}\n`);
  }
  const rootPackage = JSON.parse(readFileSync(rootPackagePath, "utf8"));

  writeFileSync(
    join(root, "scripts", "lifecycle-marker.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(lifecycleMarker)}, "ran");\n`
  );
  rootPackage.scripts.preinstall = "node scripts/lifecycle-marker.mjs";
  writeFileSync(rootPackagePath, `${JSON.stringify(rootPackage, null, 2)}\n`);

  const result = spawnSync(npm, ["run", "version-packages"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
  });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(existsSync(lifecycleMarker), false, "the preinstall lifecycle must not run");

  const packageAfter = JSON.parse(readFileSync(packagePath, "utf8"));
  const lockfile = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const lockPackage = lockfile.packages["apps/cli"];

  assert.equal(packageAfter.name, publicPackageName);
  assert.equal(packageAfter.version, expectedMajorVersion(packageBefore.version));
  assert.equal(lockPackage.name, packageAfter.name);
  assert.equal(lockPackage.version, packageAfter.version);
  assert.deepEqual(lockfile.packages[`node_modules/${publicPackageName}`], {
    resolved: "apps/cli",
    link: true,
  });
  assert.equal(
    lockfile.packages["node_modules/plansplease"],
    undefined,
    "the lockfile must not introduce an unscoped public package"
  );
};

test("version-packages applies a major bump and refreshes the lockfile without lifecycle scripts", () => {
  withRepositoryCopy((root) => runMajorVersionCheck(root));
});

test("version-packages graduates a stamped dev prerelease on a major bump", () => {
  withRepositoryCopy((root) => runMajorVersionCheck(root, "1.0.0-dev.20261208.1"));
});
