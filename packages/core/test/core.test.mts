import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type AppDataPlatform,
  normalizeMacosSystemPath,
  resolveAppDataPaths,
} from "../dist/index.js";

const dependencies = (
  platform: AppDataPlatform,
  homeDir: string,
  env: Record<string, string> = {}
) => ({
  platform,
  homeDir,
  env,
});

const paths = (appDataDir: string, separator = "/") => ({
  appDataDir,
  databasePath: `${appDataDir}${separator}metadata.sqlite`,
  documentsDir: `${appDataDir}${separator}documents`,
  stagingDir: `${appDataDir}${separator}staging`,
});

test("preserves the original default app-data path when XDG_DATA_HOME is set", () => {
  assert.deepEqual(
    resolveAppDataPaths(
      dependencies("linux", "/home/alice", {
        XDG_DATA_HOME: "/mnt/data/alice-data",
      })
    ),
    paths("/mnt/data/alice-data/plansplease")
  );
});

test("uses the Linux XDG default when XDG_DATA_HOME is absent or empty", () => {
  for (const env of [{}, { XDG_DATA_HOME: "" }]) {
    assert.deepEqual(
      resolveAppDataPaths(dependencies("linux", "/home/alice", env)),
      paths("/home/alice/.local/share/plansplease")
    );
  }
});

test("ignores a relative XDG_DATA_HOME instead of resolving storage below the cwd", () => {
  assert.deepEqual(
    resolveAppDataPaths(dependencies("linux", "/home/alice", { XDG_DATA_HOME: "relative-data" })),
    paths("/home/alice/.local/share/plansplease")
  );
});

test("uses macOS Application Support and ignores Linux and Windows variables", () => {
  assert.deepEqual(
    resolveAppDataPaths(
      dependencies("darwin", "/Users/alice", {
        XDG_DATA_HOME: "/tmp/not-used",
        LOCALAPPDATA: "C:\\not-used",
      })
    ),
    paths("/Users/alice/Library/Application Support/plansplease")
  );
});

test("normalizes only the stable macOS system path aliases", () => {
  assert.equal(normalizeMacosSystemPath("/tmp/plansplease", "darwin"), "/private/tmp/plansplease");
  assert.equal(normalizeMacosSystemPath("/var/folders", "darwin"), "/private/var/folders");
  assert.equal(normalizeMacosSystemPath("/etc", "darwin"), "/private/etc");
  assert.equal(normalizeMacosSystemPath("/temporary", "darwin"), "/temporary");
  assert.equal(normalizeMacosSystemPath("/tmp/plansplease", "linux"), "/tmp/plansplease");
});

test("uses LOCALAPPDATA on Windows with Windows path semantics", () => {
  assert.deepEqual(
    resolveAppDataPaths(
      dependencies("win32", "C:\\Users\\alice", {
        LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
      })
    ),
    paths("C:\\Users\\alice\\AppData\\Local\\plansplease", "\\")
  );
});

test("uses the safe Windows local-data fallback when LOCALAPPDATA is absent or relative", () => {
  for (const env of [{}, { LOCALAPPDATA: "relative-data" }]) {
    assert.deepEqual(
      resolveAppDataPaths(dependencies("win32", "C:\\Users\\alice", env)),
      paths("C:\\Users\\alice\\AppData\\Local\\plansplease", "\\")
    );
  }
});

test("uses the POSIX data fallback for other Unix-like platforms", () => {
  assert.deepEqual(
    resolveAppDataPaths(dependencies("freebsd", "/home/alice", { XDG_DATA_HOME: "/srv/data" })),
    paths("/srv/data/plansplease")
  );
});

test("rejects a relative injected home directory", () => {
  assert.throws(
    () => resolveAppDataPaths(dependencies("linux", "alice")),
    /home directory must be an absolute path/
  );
});
