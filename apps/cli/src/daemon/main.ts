import { lstatSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { PlanspleaseError } from "../protocol.ts";
import { checkFile, privateDirectory } from "../shared/files.ts";
import { alive, runtime } from "../shared/runtime.ts";
import { report } from "./log.ts";
import { operations } from "./operations.ts";
import { previews } from "./previews.ts";
import { listen } from "./socket.ts";
import { openStore, type Store } from "./store.ts";

function close(server?: Server) {
  if (!server) return;
  return new Promise<void>((resolve) => {
    server.close(() => resolve());
    // A stalled browser must not prevent a restart.
    setTimeout(() => server.closeAllConnections(), 250).unref();
  });
}

process.umask(0o077);
process.once("uncaughtException", (error) => {
  report(error);
  process.exit(1);
});

/**
 * The command that wanted this daemon may have reached another one and finished. Starting after
 * that would undo a later stop, or bring back a deleted home folder.
 */
function exitUnlessWanted() {
  const { PLANSPLEASE_CLIENT } = process.env;
  const client = Number(PLANSPLEASE_CLIENT);
  // On Windows the daemon's parent is PowerShell, not the command.
  if (process.platform === "win32" ? !alive(client) : process.ppid !== client) process.exit();
}

exitUnlessWanted();
const paths = runtime();
const path = join(paths.home, "plansplease.db");
let store: Store;
try {
  privateDirectory(paths.dir);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info) checkFile(info);
  store = openStore(path);
} catch (error) {
  // SQLITE_BUSY means another daemon won. Its record will appear shortly.
  if ((error as { errcode?: number }).errcode === 5) process.exit(0);
  report(error);
  process.exit(error instanceof PlanspleaseError && error.code === "StoreUnsupported" ? 2 : 3);
}

exitUnlessWanted();
try {
  const tidy = () => {
    if (!store.attached()) process.exit();
    // A full disk must not take the saved pages offline.
    try {
      store.expire();
    } catch (error) {
      report(error);
    }
  };
  tidy();
  const timer = setInterval(tidy, 60000);
  const { server, origin } = await previews(store);
  const app = operations(store, origin, paths.home);
  const closeSocket = await listen(paths, app.dispatch);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, app.stop);
  await app.stopped;
  clearInterval(timer);
  await Promise.all([closeSocket(), close(server), close(await app.managerServer())]);
  store.close();
} catch (error) {
  report(error);
  process.exit(1);
}
