import { lstatSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { PlanspleaseError } from "../protocol.ts";
import { checkFile, privateDirectory } from "../shared/files.ts";
import { runtime } from "../shared/runtime.ts";
import { report } from "./log.ts";
import { operations } from "./operations.ts";
import { previews } from "./previews.ts";
import { listen } from "./socket.ts";
import { hour, openStore, type Store } from "./store.ts";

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

try {
  const expire = () => {
    // A full disk must not take the saved pages offline.
    try {
      store.expire();
    } catch (error) {
      report(error);
    }
  };
  expire();
  const timer = setInterval(expire, hour);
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
