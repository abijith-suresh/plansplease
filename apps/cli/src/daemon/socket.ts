import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { lstatSync, realpathSync } from "node:fs";
import { chmod, rm, rmdir } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { dirname } from "node:path";
import { type DaemonRecord, LIMITS, PlanspleaseError, type Request } from "../protocol.ts";
import { socketPath } from "../shared/endpoint.ts";
import { privateDirectory, replace, retryWindows } from "../shared/files.ts";
import { readFrame } from "../shared/frame.ts";
import { build, type Runtime } from "../shared/runtime.ts";
import { type Dispatch, failure } from "./operations.ts";

async function accept(socket: Socket, token: Buffer, dispatch: Dispatch) {
  socket.setTimeout(2000, () => socket.destroy());
  try {
    const req = await readFrame<Request>(socket, LIMITS.requestBytes);
    if (
      typeof req?.token !== "string" ||
      Buffer.byteLength(req.token) !== token.length ||
      !timingSafeEqual(Buffer.from(req.token), token)
    )
      throw new PlanspleaseError("Unauthorized");
    socket.setTimeout(0);
    const text = JSON.stringify(await dispatch(req.operation, req.input));
    if (Buffer.byteLength(text) > LIMITS.replyBytes)
      throw new PlanspleaseError("InputInvalid", "The result is too large. Use --limit.");
    // A reader that stalls must not keep a stopped daemon alive.
    socket.setTimeout(2000);
    socket.end(`${text}\n`);
  } catch (error) {
    if (!socket.destroyed) socket.end(`${JSON.stringify(failure(error))}\n`);
  }
}

export async function listen(paths: Runtime, dispatch: Dispatch) {
  const instance = randomUUID();
  const dir = realpathSync.native(paths.dir);
  const endpoint = socketPath(dir, instance);
  const directory = dirname(endpoint);
  const windows = process.platform === "win32";
  if (!windows) {
    if (directory !== dir) privateDirectory(directory);
    const leftover = lstatSync(endpoint, { throwIfNoEntry: false });
    if (leftover) {
      if (!leftover.isSocket()) throw new PlanspleaseError("DaemonUnavailable");
      await rm(endpoint);
    }
  }
  const record: DaemonRecord = {
    instance,
    build,
    pid: process.pid,
    token: randomBytes(32).toString("hex"),
  };
  const token = Buffer.from(record.token);
  const server = createServer((socket) => void accept(socket, token, dispatch));
  server.maxConnections = 64;
  server.listen(endpoint);
  await once(server, "listening");
  if (!windows) await chmod(endpoint, 0o600);
  await replace(paths.record, JSON.stringify(record));
  return async () => {
    await retryWindows(() => rm(paths.record, { force: true }));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!windows && directory !== dir) await rmdir(directory).catch(() => {});
  };
}
