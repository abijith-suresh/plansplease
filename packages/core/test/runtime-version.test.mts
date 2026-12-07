import assert from "node:assert/strict";
import { test } from "node:test";
import {
  daemonVersionMatches,
  matchesRuntimeVersion,
  RUNTIME_VERSION,
} from "../dist/runtime-version.js";

test("daemon reuse requires an exact non-empty matching packageVersion", () => {
  assert.equal(matchesRuntimeVersion("0.1.7", { packageVersion: "0.1.7" }), true);
  assert.equal(
    matchesRuntimeVersion("0.1.8-dev.20261207.42", {
      packageVersion: "0.1.8-dev.20261207.42",
    }),
    true
  );
  assert.equal(matchesRuntimeVersion("source", { packageVersion: "source" }), true);

  for (const mismatch of [
    null,
    undefined,
    [],
    "0.1.7",
    {},
    { packageVersion: undefined },
    { packageVersion: null },
    { packageVersion: 123 },
    { packageVersion: "" },
    { packageVersion: "0.1.6" },
    { packageVersion: "0.1.8-dev.20261207.41" },
    { packageVersion: "source" },
  ]) {
    assert.equal(matchesRuntimeVersion("0.1.7", mismatch), false);
  }

  assert.equal(matchesRuntimeVersion("", { packageVersion: "" }), false);
});

test("daemonVersionMatches compares against RUNTIME_VERSION", () => {
  assert.equal(RUNTIME_VERSION, "source");
  assert.equal(daemonVersionMatches({ packageVersion: RUNTIME_VERSION }), true);
  assert.equal(daemonVersionMatches({}), false);
  assert.equal(daemonVersionMatches({ packageVersion: "0.1.7" }), false);
});
