/**
 * The user's stored answer to installing the bundled agent skill. This is
 * only validated and described here; the CLI owns when it is written. The
 * preference lives in its own `preferences.json`, never in `settings.json`,
 * so older CLIs with a strict settings decoder keep working.
 */

export type SkillPreferenceChoice = "installed" | "declined";

export type SkillPreference = Readonly<{
  readonly choice: SkillPreferenceChoice;
  /** CLI version the skill was installed (or declined) at, when recorded. */
  readonly version?: string;
  /** ISO timestamp of the recorded choice, when recorded. */
  readonly at?: string;
  /** Skills CLI agent IDs the user picked for the install, when recorded. */
  readonly agents?: readonly string[];
}>;

export class InvalidSkillPreferenceError extends Error {
  readonly _tag = "InvalidSkillPreferenceError" as const;

  constructor(message: string) {
    super(message);
    this.name = "InvalidSkillPreferenceError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const SKILL_PREFERENCE_KEYS = ["choice", "version", "at", "agents"] as const;

const validateAgents = (value: unknown): readonly string[] => {
  if (
    !Array.isArray(value) ||
    value.some((agent) => typeof agent !== "string" || agent.trim() === "")
  ) {
    throw new InvalidSkillPreferenceError(
      "The skill preference agents must be an array of non-empty strings."
    );
  }
  return Object.freeze([...value]);
};

const validateOptionalText = (value: unknown, field: "version" | "at"): string => {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new InvalidSkillPreferenceError(
      `The skill preference ${field} must be a non-empty string.`
    );
  }
  if (field === "at" && !Number.isFinite(Date.parse(value))) {
    throw new InvalidSkillPreferenceError("The skill preference at must be an ISO timestamp.");
  }
  return value;
};

/**
 * Validates a decoded skill preference. `choice` is required; `version` and
 * `at` are optional but must be well-formed when present, and unknown keys
 * are refused so a typo never looks like a stored choice.
 */
export const validateSkillPreference = (value: unknown): SkillPreference => {
  if (!isRecord(value)) {
    throw new InvalidSkillPreferenceError("The skill preference must be a JSON object.");
  }
  const unknown = Object.keys(value).filter(
    (key) => !(SKILL_PREFERENCE_KEYS as readonly string[]).includes(key)
  );
  if (unknown.length > 0) {
    throw new InvalidSkillPreferenceError(
      `Unknown skill preference key${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. Expected only choice, version, at and agents.`
    );
  }
  const choice = value["choice"];
  if (choice !== "installed" && choice !== "declined") {
    throw new InvalidSkillPreferenceError(
      'The skill preference choice must be "installed" or "declined".'
    );
  }
  return Object.freeze({
    choice,
    ...(value["version"] === undefined
      ? {}
      : { version: validateOptionalText(value["version"], "version") }),
    ...(value["at"] === undefined ? {} : { at: validateOptionalText(value["at"], "at") }),
    ...(value["agents"] === undefined ? {} : { agents: validateAgents(value["agents"]) }),
  });
};
