import { spawnSync } from "node:child_process";
import { constants, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Keep concurrent worktrees from exhausting memory. The OS releases the lock on exit.
const { CI, PLANSPLEASE_NO_TEST_LOCK, PLANSPLEASE_TEST_LOCKED, npm_execpath } = process.env;
let lock;
if (!CI && !PLANSPLEASE_NO_TEST_LOCK && !PLANSPLEASE_TEST_LOCKED) {
  lock = new DatabaseSync(join(tmpdir(), `plansplease-check-${userInfo().username}.sqlite`));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    if (error.errcode !== 5) throw error;
    process.stderr.write("Waiting for another plansplease check to finish…\n");
    lock.exec("PRAGMA busy_timeout=3600000; BEGIN EXCLUSIVE");
  }
  process.env.PLANSPLEASE_TEST_LOCKED = "1";
}

const [command, ...args] = process.argv.slice(2);
if (command === "npm") args.unshift(npm_execpath);
const { error, status, signal } = spawnSync(process.execPath, args, { stdio: "inherit" });
lock?.close();
if (error) throw error;
process.exitCode = status ?? 128 + constants.signals[signal];
