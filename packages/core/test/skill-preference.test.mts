import assert from "node:assert/strict";
import { test } from "node:test";
import { InvalidSkillPreferenceError, validateSkillPreference } from "../dist/index.js";

test("a skill preference accepts choice, version, at and agents", () => {
  const preference = {
    choice: "installed" as const,
    version: "0.2.0",
    at: "2026-12-15T00:00:00.000Z",
    agents: ["codex", "claude-code"],
  };
  assert.deepEqual(validateSkillPreference(preference), preference);
  assert.deepEqual(validateSkillPreference({ choice: "declined" }), { choice: "declined" });
  assert.deepEqual(validateSkillPreference({ choice: "installed", agents: [] }), {
    choice: "installed",
    agents: [],
  });
});

test("a malformed skill preference is refused", () => {
  for (const value of [
    null,
    "installed",
    {},
    { choice: "maybe" },
    { choice: "installed", version: 3 },
    { choice: "installed", version: " " },
    { choice: "installed", at: "not a date" },
    { choice: "installed", agents: "codex" },
    { choice: "installed", agents: ["codex", ""] },
    { choice: "installed", agents: [42] },
    { choice: "installed", extra: true },
  ]) {
    assert.throws(
      () => validateSkillPreference(value),
      InvalidSkillPreferenceError,
      JSON.stringify(value)
    );
  }
});
