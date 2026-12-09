import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Effect } from "effect";
import { Effect as EffectRuntime } from "effect";

export const runEffect = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  EffectRuntime.runPromise(effect);

export const removeFixture = (path: string): Promise<void> =>
  rm(path, { force: true, recursive: true, maxRetries: 10, retryDelay: 50 });

export const withTempDirectory = async <T,>(
  prefix: string,
  callback: (directory: string) => T | PromiseLike<T>
): Promise<T> => {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await callback(directory);
  } finally {
    await removeFixture(directory);
  }
};

export const freePort = (): Promise<number> =>
  new Promise<number>((resolvePort, rejectPort) => {
    const server = createServer();
    server.once("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        rejectPort(new Error("Could not allocate a test port."));
        return;
      }
      server.close((error) =>
        error === undefined ? resolvePort(address.port) : rejectPort(error)
      );
    });
  });
