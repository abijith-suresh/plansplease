import { isAbsolute } from "node:path";
import {
  LIMITS,
  type OperationName,
  PlanspleaseError,
  type Reply,
  type Settings,
} from "../protocol.ts";
import { version } from "../shared/runtime.ts";
import { report } from "./log.ts";
import type { startManager } from "./manager.ts";
import { source } from "./source.ts";
import type { Store } from "./store.ts";

export type Dispatch = (operation: OperationName, input: unknown) => Promise<Reply<unknown>>;
export function failure(error: unknown) {
  if (!(error instanceof PlanspleaseError)) report(error);
  const { code, message } =
    error instanceof PlanspleaseError
      ? error
      : new PlanspleaseError(
          (error as NodeJS.ErrnoException)?.code === "ERR_SQLITE_ERROR"
            ? "StoreUnavailable"
            : "InternalError"
        );
  return { ok: false as const, error: { code, message } };
}

function invalid(): never {
  throw new PlanspleaseError("InputInvalid");
}

export function operations(store: Store, origin: string, home: string) {
  let manager: ReturnType<typeof startManager> | undefined;
  let stopping = false;
  const stopped = Promise.withResolvers<void>();

  async function stop() {
    stopping = true;
    await manager?.catch(() => {});
    stopped.resolve();
  }

  async function invoke(operation: OperationName, input: unknown) {
    if (stopping) throw new PlanspleaseError("DaemonStopping");
    if (!store.attached()) {
      // The client retries and starts a daemon for the files that are there now.
      setTimeout(() => process.exit(), 50);
      throw new PlanspleaseError("DaemonStopping");
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
    const fields = Object.keys(input);
    const only = (...names: string[]) => {
      if (fields.some((key) => !names.includes(key))) invalid();
    };
    switch (operation) {
      case "publish": {
        only("path", "name");
        if (!("path" in input) || typeof input.path !== "string" || !isAbsolute(input.path))
          invalid();
        const name = "name" in input ? input.name : undefined;
        if (name !== undefined && typeof name !== "string") invalid();
        return store.publish(source(input.path, store.identity, name), origin);
      }
      case "get":
      case "delete": {
        if (!("id" in input) || typeof input.id !== "string" || !/^[\w-]{21}$/.test(input.id))
          invalid();
        if (operation === "delete") {
          only("id");
          return store.delete(input.id);
        }
        only("id", "path");
        const path = "path" in input ? input.path : undefined;
        if (path !== undefined && typeof path !== "string") invalid();
        const { body } = store.file(input.id, path);
        return {
          base64: Buffer.from(body.buffer, body.byteOffset, body.length).toString("base64"),
        };
      }
      case "settings set": {
        only("capBytes", "expiryDays");
        for (const [key, value] of Object.entries(input)) {
          if (
            value !== null &&
            (!Number.isSafeInteger(value) ||
              value < 1 ||
              (key === "expiryDays" && value > LIMITS.expiryDays))
          )
            invalid();
        }
        return store.update(input as Partial<Settings>);
      }
      case "list": {
        only("limit");
        const limit = "limit" in input ? input.limit : undefined;
        if (limit !== undefined && !(Number.isSafeInteger(limit) && Number(limit) > 0)) invalid();
        return store.list(origin, limit as number | undefined);
      }
      case "settings get":
        only();
        return store.settings();
      case "status":
        only();
        return {
          running: true,
          pid: process.pid,
          version,
          home,
          origin,
          ...store.usage(),
          ...store.settings(),
        };
      case "stop":
        only();
        await stop();
        return { stopped: true };
      case "ui":
        only();
        manager ??= import("./manager.ts")
          .then((m) => m.startManager(dispatch))
          .catch((error) => {
            manager = undefined;
            throw error;
          });
        return (await manager).link();
      default:
        invalid();
    }
  }
  const dispatch: Dispatch = async (operation, input) => {
    try {
      return { ok: true, data: await invoke(operation, input) };
    } catch (error) {
      return failure(error);
    }
  };
  return {
    dispatch,
    stop,
    stopped: stopped.promise,
    managerServer: async () => (await manager)?.server,
  };
}
