import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { buildNodeTestArgs } from "./node-test.mjs";

const script = fileURLToPath(new URL("./check-lock.mjs", import.meta.url));

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "plansplease-lock-test-"));
  const user = process.getuid?.() ?? userInfo().username.replace(/[^a-zA-Z0-9._-]/g, "_");
  const lockDir = join(temp, `plansplease-check-lock-${user}`);
  const env = {
    ...process.env,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    LOCK_PID: join(lockDir, "pid"),
    MARKER: join(temp, "marker"),
    RELEASE: join(temp, "release"),
  };
  for (const key of ["CI", "PLANSPLEASE_NO_TEST_LOCK", "PLANSPLEASE_CHECK_LOCK_HELD"]) {
    delete env[key];
  }
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  return { lockDir, env };
}

function spawnLocked(t, env, args) {
  const child = spawn(process.execPath, [script, ...args], {
    env,
    timeout: 10_000,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stderr }));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await exited;
  });
  return { child, exited, stderr: () => stderr };
}

async function waitUntil(predicate, message) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await setTimeout(25);
  }
  assert.fail(message);
}

const checkOwner = `
  const { readFileSync } = require("node:fs");
  if (Number(readFileSync(process.env.LOCK_PID, "utf8")) !== process.ppid) process.exit(2);
  if (process.env.PLANSPLEASE_CHECK_LOCK_HELD !== "1") process.exit(3);
`;

test("records the lock owner and cleans up after success or failure", async (t) => {
  const { lockDir, env } = fixture(t);
  for (const code of [0, 7]) {
    const result = await spawnLocked(t, env, ["node", "-e", `${checkOwner} process.exit(${code});`])
      .exited;
    assert.deepEqual(result, { code, stderr: "" });
    assert.equal(existsSync(lockDir), false);
  }
});

test("waits once for the owner and lets nested invocations through", async (t) => {
  const { lockDir, env } = fixture(t);
  const holder = spawnLocked(t, env, [
    "node",
    "-e",
    `
      const { existsSync, writeFileSync } = require("node:fs");
      writeFileSync(process.env.MARKER, "held");
      const timer = setInterval(() => {
        if (existsSync(process.env.RELEASE)) clearInterval(timer);
      }, 25);
    `,
  ]);
  await waitUntil(() => existsSync(env.MARKER), "Holder did not start");
  const waiter = spawnLocked(t, env, [
    "node",
    script,
    "node",
    "-e",
    'require("node:fs").appendFileSync(process.env.MARKER, ",next")',
  ]);
  await waitUntil(
    () => waiter.stderr().includes("Waiting for local check lock"),
    "Waiter did not report contention"
  );
  await setTimeout(1100);
  assert.equal(readFileSync(env.MARKER, "utf8"), "held");
  writeFileSync(env.RELEASE, "");
  assert.equal((await holder.exited).code, 0);
  const result = await waiter.exited;
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr.trim().split("\n").length, 1);
  assert.match(result.stderr, /Waiting for local check lock held by pid \d+/);
  assert.equal(readFileSync(env.MARKER, "utf8"), "held,next");
  assert.equal(existsSync(lockDir), false);
});

test("takes over a lock whose owner has exited", async (t) => {
  const { lockDir, env } = fixture(t);
  const dead = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((resolve, reject) => {
    dead.once("error", reject);
    dead.once("exit", resolve);
  });
  mkdirSync(lockDir);
  writeFileSync(env.LOCK_PID, String(dead.pid));
  const result = await spawnLocked(t, env, ["node", "-e", checkOwner]).exited;
  assert.deepEqual(result, { code: 0, stderr: "" });
  assert.equal(existsSync(lockDir), false);
});

test("CI and the opt-out bypass a held lock", async (t) => {
  const { lockDir, env } = fixture(t);
  mkdirSync(lockDir);
  writeFileSync(env.LOCK_PID, String(process.pid));
  for (const bypass of [{ CI: "true" }, { PLANSPLEASE_NO_TEST_LOCK: "1" }]) {
    const result = await spawnLocked(t, { ...env, ...bypass }, [
      "node",
      "-e",
      "if (process.env.PLANSPLEASE_CHECK_LOCK_HELD) process.exit(2);",
    ]).exited;
    assert.deepEqual(result, { code: 0, stderr: "" });
    assert.equal(readFileSync(env.LOCK_PID, "utf8"), String(process.pid));
  }
});

test("SIGINT and SIGTERM interrupt a waiter and reach the running child", {
  skip: process.platform === "win32",
}, async (t) => {
  const { lockDir, env } = fixture(t);
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ]) {
    const holder = spawnLocked(t, env, [
      "node",
      "-e",
      `
        const { writeFileSync } = require("node:fs");
        process.on(${JSON.stringify(signal)}, () => {
          writeFileSync(process.env.MARKER, "caught");
          process.exit(0);
        });
        writeFileSync(process.env.MARKER, "ready");
        setInterval(() => {}, 1000);
      `,
    ]);
    await waitUntil(() => existsSync(env.MARKER), "Locked child did not start");
    const waiter = spawnLocked(t, env, ["node", "-e", "process.exit(1)"]);
    await waitUntil(
      () => waiter.stderr().includes("Waiting for local check lock"),
      "Waiter did not report contention"
    );
    waiter.child.kill(signal);
    assert.equal((await waiter.exited).code, code);
    assert.equal(Number(readFileSync(env.LOCK_PID, "utf8")), holder.child.pid);

    holder.child.kill(signal);
    assert.equal((await holder.exited).code, code);
    assert.equal(readFileSync(env.MARKER, "utf8"), "caught");
    assert.equal(existsSync(lockDir), false);
    rmSync(env.MARKER);
  }
});

test("caps local test concurrency at four and preserves CI defaults and explicit limits", () => {
  const args = ["--experimental-strip-types", "test/**/*.test.mts"];
  assert.deepEqual(buildNodeTestArgs(args, {}, 16), ["--test", "--test-concurrency=4", ...args]);
  assert.deepEqual(buildNodeTestArgs(args, {}, 2), ["--test", "--test-concurrency=2", ...args]);
  assert.deepEqual(buildNodeTestArgs(args, { CI: "true" }, 16), ["--test", ...args]);
  assert.deepEqual(buildNodeTestArgs(["--test-concurrency=1", ...args], {}, 16), [
    "--test",
    "--test-concurrency=1",
    ...args,
  ]);
});
