import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultSnapshotName,
  InvalidSnapshotNameError,
  isSnapshotName,
  normalizeSnapshotName,
  SNAPSHOT_NAME_MAX_LENGTH,
} from "../dist/index.js";

test("files are named from their stem with separators spaced and the first letter capitalized", () => {
  for (const [path, expected] of [
    ["/work/typescript-v6-vs-v7-comparison.html", "Typescript v6 vs v7 comparison"],
    ["/work/release_notes.HTM", "Release notes"],
    ["/work/API--design__review.html", "API design review"],
    ["C:\\reports\\q3-report.htm", "Q3 report"],
    ["/work/report.v2.html", "Report.v2"],
    ["/work/émigré-notes.html", "Émigré notes"],
    ["/work/plain", "Plain"],
  ] as const) {
    assert.equal(defaultSnapshotName(path, "file"), expected, path);
  }
});

test("folders are named from the folder, not their index.html entry", () => {
  assert.equal(defaultSnapshotName("/work/design-system-audit", "folder"), "Design system audit");
  assert.equal(defaultSnapshotName("/work/site.html/", "folder"), "Site.html");
  assert.equal(defaultSnapshotName("/", "folder"), undefined);
});

test("a stem made only of separators falls back to the file name", () => {
  assert.equal(defaultSnapshotName("/work/---.html", "file"), ".html");
});

test("long derived names are cut at the shared limit without breaking characters", () => {
  const name = defaultSnapshotName(
    `/work/${"😀".repeat(SNAPSHOT_NAME_MAX_LENGTH + 5)}.html`,
    "file"
  );
  assert.equal(Array.from(name ?? "").length, SNAPSHOT_NAME_MAX_LENGTH);
  assert.equal(isSnapshotName(name), true);
});

test("explicit names are trimmed, whitespace collapses and invalid names are rejected", () => {
  assert.equal(normalizeSnapshotName("  Quarterly \t review\n "), "Quarterly review");
  assert.equal(normalizeSnapshotName("👩‍💻 Notes"), "👩‍💻 Notes");
  assert.equal(normalizeSnapshotName("x".repeat(SNAPSHOT_NAME_MAX_LENGTH)).length, 200);
  for (const value of ["", "   ", "bell\u0007", "rtl\u202Eoverride", "x".repeat(201), 42]) {
    assert.throws(() => normalizeSnapshotName(value), InvalidSnapshotNameError);
  }
  assert.equal(isSnapshotName("Quarterly review"), true);
  assert.equal(isSnapshotName(" padded"), false);
  assert.equal(isSnapshotName(null), false);
});
