import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./changeset-presence.mjs", import.meta.url));
const packageName = "@abijith-suresh/plansplease";
const changeset = (bump, name = packageName) => `---\n"${name}": ${bump}\n---\n\nA CLI change.\n`;

function repository(t, baseline = {}) {
  const root = mkdtempSync(join(tmpdir(), "plansplease-changeset-presence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const write = (path, content) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const commit = () => {
    git("add", "--all");
    git("commit", "--quiet", "--no-gpg-sign", "-m", "fixture");
    return git("rev-parse", "HEAD");
  };

  git("init", "--quiet");
  git("config", "user.name", "Changeset Test");
  git("config", "user.email", "changeset-test@example.com");
  write("apps/cli/package.json", JSON.stringify({ name: packageName }));
  for (const [path, content] of Object.entries(baseline)) {
    write(path, content);
  }
  const base = commit();

  return {
    write,
    remove: (path) => rmSync(join(root, path)),
    check: () => {
      const head = commit();
      return spawnSync(process.execPath, [script], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, BASE_SHA: base, HEAD_SHA: head },
      });
    },
  };
}

for (const bump of ["patch", "minor", "major"]) {
  test(`accepts a ${bump} Changeset for releasable code`, (t) => {
    const repo = repository(t);
    repo.write("apps/cli/src/index.ts", "export {};\n");
    repo.write(".changeset/release.md", changeset(bump));
    const result = repo.check();
    assert.equal(result.status, 0, result.stderr);
  });
}

test("requires a Changeset for the CLI and each bundled workspace", (t) => {
  const repo = repository(t, { ".changeset/already-pending.md": changeset("patch") });
  const paths = [
    "apps/cli/ui/main.tsx",
    "packages/core/src/example.ts",
    "packages/daemon/src/example.ts",
    "packages/local/src/éxample.ts",
    "packages/storage/src/example.ts",
  ];
  for (const path of paths) {
    repo.write(path, "export {};\n");
  }
  const result = repo.check();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /npx changeset/);
  for (const path of paths) {
    assert.ok(result.stderr.includes(path), result.stderr);
  }
});

test("requires a Changeset when releasable code is deleted or moved out", (t) => {
  const repo = repository(t, {
    "apps/cli/src/old.ts": "export {};\n",
    "packages/local/src/old.ts": "export const local = true;\n",
    ".changeset/deleted.md": changeset("patch"),
  });
  repo.remove("apps/cli/src/old.ts");
  repo.remove("packages/local/src/old.ts");
  repo.write("apps/docs/src/local.ts", "export const local = true;\n");
  repo.remove(".changeset/deleted.md");

  const result = repo.check();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /apps\/cli\/src\/old\.ts/);
  assert.match(result.stderr, /packages\/local\/src\/old\.ts/);
  assert.match(result.stderr, /npx changeset/);
  assert.doesNotMatch(result.stderr, /deleted\.md/);
});

test("exempts site, docs, Markdown and test-only changes", (t) => {
  const repo = repository(t);
  for (const path of [
    "apps/site/src/pages/index.astro",
    "apps/docs/src/content/docs/development.mdx",
    "apps/cli/README.md",
    "packages/core/src/example.md",
    "apps/cli/test/cli.test.mjs",
    "packages/local/test/example.test.mts",
    "packages/local/tsconfig.test.json",
    ".changeset/README.md",
  ]) {
    repo.write(path, "Fixture.\n");
  }
  const result = repo.check();
  assert.equal(result.status, 0, result.stderr);
});

test("requires a valid Changeset for the public CLI package", (t) => {
  const repo = repository(t);
  repo.write("apps/cli/package.json", JSON.stringify({ name: packageName, version: "1.0.0" }));
  repo.write(".changeset/malformed.md", '---\n"invalid": [patch\n---\n');
  repo.write(".changeset/private.md", changeset("patch", "@plansplease/local"));
  repo.write(".changeset/no-bump.md", changeset("none"));
  repo.write(".changeset/.hidden.md", changeset("patch"));
  repo.write(".changeset/README.md", changeset("patch"));
  const result = repo.check();

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /malformed\.md/);
  assert.match(result.stderr, /@abijith-suresh\/plansplease/);
  assert.match(result.stderr, /npx changeset/);
});
