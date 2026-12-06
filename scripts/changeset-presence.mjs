import { execFileSync } from "node:child_process";
import parseChangesetFile from "@changesets/parse";

const packageName = "@abijith-suresh/plansplease";
const releaseTypes = ["patch", "minor", "major"];
const releasableWorkspaces = [
  "apps/cli/",
  "packages/core/",
  "packages/daemon/",
  "packages/local/",
  "packages/storage/",
];
const changesetPathPattern = /^\.changeset\/(?!\.)[^/]+\.md$/;

function isReleasablePath(path) {
  const workspace = releasableWorkspaces.find((prefix) => path.startsWith(prefix));
  if (!workspace || /\.md$/i.test(path)) {
    return false;
  }

  const relativePath = path.slice(workspace.length);
  return (
    !relativePath.startsWith("test/") &&
    !relativePath.startsWith("dist/") &&
    relativePath !== "tsconfig.test.json" &&
    relativePath !== "tsconfig.typecheck.json"
  );
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

function run() {
  const base = process.env.BASE_SHA ?? process.env.GITHUB_BASE_SHA;
  const head = process.env.HEAD_SHA ?? process.env.GITHUB_HEAD_SHA ?? "HEAD";
  const range = base === undefined ? ["HEAD^", head] : [`${base}...${head}`];
  // Treat moves as a deletion and an addition so the original path counts.
  const diff = git("diff", "--name-status", "-z", "--no-renames", ...range, "--").split("\0");
  const releasableFiles = [];
  const changesetFiles = [];

  for (let index = 0; index < diff.length - 1; index += 2) {
    const status = diff[index];
    const path = diff[index + 1];
    if (isReleasablePath(path)) {
      releasableFiles.push(path);
    }
    if (
      (status === "A" || status === "M") &&
      changesetPathPattern.test(path) &&
      !/^\.changeset\/readme\.md$/i.test(path)
    ) {
      changesetFiles.push(path);
    }
  }

  if (releasableFiles.length === 0) {
    process.stdout.write("No releasable CLI paths changed.\n");
    return;
  }

  const invalidChangesets = [];
  for (const path of changesetFiles) {
    const content = git("show", `${head}:${path}`);
    try {
      const { releases } = parseChangesetFile(content);
      if (
        releases.length === 1 &&
        releases[0].name === packageName &&
        releaseTypes.includes(releases[0].type)
      ) {
        process.stdout.write(
          `${path} supplies a ${releases[0].type} Changeset for ${packageName}.\n`
        );
        return;
      }
      invalidChangesets.push(`  ${path} must contain one release for ${packageName}.`);
    } catch (error) {
      invalidChangesets.push(`  Could not parse ${path} (${error.message})`);
    }
  }

  process.stderr.write(
    [
      "Releasable CLI paths changed without a valid Changeset.",
      ...releasableFiles.map((path) => `  ${path}`),
      ...invalidChangesets,
      `Run \`npx changeset\` and select ${packageName} with a patch, minor, or major bump.`,
      "",
    ].join("\n")
  );
  process.exitCode = 1;
}

try {
  run();
} catch (error) {
  process.stderr.write(`Changeset presence check failed (${error.message})\n`);
  process.exitCode = 1;
}
