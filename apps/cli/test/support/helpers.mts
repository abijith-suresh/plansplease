import { type ChildProcess, type ChildProcessByStdio, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";

export const cliPackageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const cliEntryPath = resolve(cliPackageRoot, "dist/index.js");

export type OutputMessage = string | Uint8Array;
export type ChildExit = { readonly code: number | null; readonly signal: NodeJS.Signals | null };
export type DocumentMetadata = { readonly createdAt: number; readonly lastAccessedAt: number };
type SqliteRow = Readonly<{
  readonly createdAt?: unknown;
  readonly lastAccessedAt?: unknown;
}>;
export type PipedChild = ChildProcessByStdio<null, Readable, Readable>;

export const runEffect = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(effect);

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

export const homeEnvironment = (home: string) => ({
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  LOCALAPPDATA: join(home, "AppData", "Local"),
  XDG_DATA_HOME: join(home, ".local", "share"),
  PLANSPLEASE_APP_DATA_DIR: join(home, "data"),
  PLANSPLEASE_RUNTIME_DIR: join(home, "data", "runtime"),
});

export const waitFor = async <T,>(
  condition: () => T | false | undefined | PromiseLike<T | false | undefined>,
  timeout = 10_000
): Promise<T> => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const value = await condition();
      if (value !== undefined && value !== false) {
        return value;
      }
    } catch {
      // The fixture may not have been created yet.
    }
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error("Timed out waiting for daemon lifecycle state.");
};

export const waitForExit = (child: ChildProcess, timeout = 10_000): Promise<ChildExit> =>
  new Promise<ChildExit>((resolvePromise, rejectPromise) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolvePromise({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      rejectPromise(new Error("Timed out waiting for starter process exit."));
    }, timeout);
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      resolvePromise({ code, signal });
    };
    const onError = (error: Error) => {
      cleanup();
      rejectPromise(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("error", onError);
    };
    child.once("exit", onExit);
    child.once("error", onError);
  });

export const waitForTestEvent = async (event: Promise<void>, description: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      event,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Did not observe ${description}.`)), 5_000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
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

export const createLocalFixture = async (name: string, overrides: NodeJS.ProcessEnv = {}) => {
  const port = await freePort();
  const runtimeRoot = await mkdtemp(join(tmpdir(), `plansplease-${name}-test-`));
  const appDataDir = join(runtimeRoot, "data");
  const runtimeDir = join(appDataDir, "runtime");
  const environment: NodeJS.ProcessEnv = {
    ...homeEnvironment(runtimeRoot),
    NODE_ENV: "test",
    PLANSPLEASE_APP_DATA_DIR: appDataDir,
    PLANSPLEASE_RUNTIME_DIR: runtimeDir,
    PLANSPLEASE_TEST_DAEMON_PORT: String(port),
    ...overrides,
  };
  const executeInFixture = (...args: string[]) =>
    spawnSync(process.execPath, [cliEntryPath, ...args], { encoding: "utf8", env: environment });
  const cleanup = async () => {
    executeInFixture("stop");
    await removeFixture(runtimeRoot);
  };
  return { runtimeRoot, appDataDir, runtimeDir, port, environment, executeInFixture, cleanup };
};

export const readDocumentMetadata = (
  database: DatabaseSync,
  id: string
): DocumentMetadata | undefined => {
  const row = database
    .prepare("SELECT createdAt, lastAccessedAt FROM documents WHERE id = :id")
    .get({ ":id": id }) as SqliteRow | undefined;
  if (row === undefined) {
    return undefined;
  }
  const createdAt = row.createdAt;
  const lastAccessedAt = row.lastAccessedAt;
  return typeof createdAt === "number" && typeof lastAccessedAt === "number"
    ? { createdAt, lastAccessedAt }
    : undefined;
};

export const documentIdFromUrl = (url: string): string => {
  const id = url.split("/").at(-1);
  if (id === undefined) {
    throw new Error(`Expected a document id in ${url}.`);
  }
  return id;
};
