// Replaced by the CLI bundler for both installed entrypoints. Private library
// source builds use "source".
declare const __PLANSPLEASE_VERSION__: string;

export const RUNTIME_VERSION: string =
  typeof __PLANSPLEASE_VERSION__ === "undefined" ? "source" : __PLANSPLEASE_VERSION__;

/** Checks whether a daemon descriptor or status payload reports the expected version. */
export function matchesRuntimeVersion(version: string, descriptor: unknown): boolean {
  if (typeof descriptor !== "object" || descriptor === null || Array.isArray(descriptor)) {
    return false;
  }
  const reported = (descriptor as Record<string, unknown>)["packageVersion"];
  return typeof reported === "string" && reported.length > 0 && reported === version;
}

export const daemonVersionMatches = (descriptor: unknown): boolean =>
  matchesRuntimeVersion(RUNTIME_VERSION, descriptor);
