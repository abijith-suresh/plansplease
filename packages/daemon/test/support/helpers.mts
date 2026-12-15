import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BundleManifestEntry,
  createBundleHeader,
  type DocumentId,
  encodeBundleManifest,
} from "@plansplease/core";
import {
  createDocumentPublicationCoordinator,
  openDocumentFileStore,
  openStorage,
} from "@plansplease/storage";
import { Effect } from "effect";

export const daemonPackageRoot = new URL("../..", import.meta.url);
export const daemonEntryPath = fileURLToPath(new URL("./dist/entry.js", daemonPackageRoot));

export type DaemonDescriptor = Readonly<{
  readonly version: number;
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly secret: string;
  readonly startedAt: number;
  readonly packageVersion?: string;
}>;
export type BundleFile = Readonly<{
  readonly path: string;
  readonly contents: Uint8Array;
}>;
export type ChildExit = Readonly<{
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}>;
export type TaggedError = Readonly<{
  readonly _tag: unknown;
  readonly message: string;
  readonly configHost?: unknown;
  readonly configPort?: unknown;
  readonly descriptorHost?: unknown;
  readonly descriptorPort?: unknown;
  readonly [key: string]: unknown;
}>;

export const runEffect = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(effect);

export const isTaggedError = (error: unknown, tag: string): error is TaggedError => {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const record = error as TaggedError;
  return record._tag === tag && typeof record.message === "string";
};

export const waitFor = async <T,>(
  condition: () => T | false | undefined | PromiseLike<T | false | undefined>,
  timeout = 5_000
): Promise<T> => {
  // Monotonic deadline: a wall-clock step must not shorten (or lengthen) the wait.
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    try {
      const value = await condition();
      if (value !== undefined && value !== false) {
        return value;
      }
    } catch {
      // The fixture may not have been created yet.
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for daemon process state.");
};

export const waitForExit = (child: ChildProcess, timeout = 10_000): Promise<ChildExit> =>
  new Promise<ChildExit>((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for daemon process exit."));
    }, timeout);
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      resolve({ code, signal });
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("error", onError);
    };
    child.once("exit", onExit);
    child.once("error", onError);
  });

export const stopChild = async (child: ChildProcess | undefined): Promise<void> => {
  if (child === undefined) {
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // The process can exit between the state check and kill on Windows.
  }
  await waitForExit(child);
};

export const removeFixture = async (fixture: string): Promise<void> => {
  await rm(fixture, { force: true, recursive: true, maxRetries: 10, retryDelay: 50 });
};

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

export const freePort = async () => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
  return port;
};

export const occupyPort = async (port: number): Promise<Server | undefined> => {
  const server = createServer();
  const bound = await new Promise<boolean>((resolvePromise, rejectPromise) => {
    const onListening = () => {
      cleanup();
      resolvePromise(true);
    };
    const onError = (cause: NodeJS.ErrnoException) => {
      cleanup();
      if (cause.code === "EADDRINUSE") {
        resolvePromise(false);
        return;
      }
      rejectPromise(cause);
    };
    const cleanup = () => {
      server.off("listening", onListening);
      server.off("error", onError);
    };
    server.once("listening", onListening);
    server.once("error", onError);
    server.listen(port, "127.0.0.1");
  });
  return bound ? server : undefined;
};

export const startChild = (
  appDataDir: string,
  runtimeDir: string,
  port: number,
  environment: Record<string, string> = {}
): ChildProcess =>
  spawn(process.execPath, [daemonEntryPath], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      PLANSPLEASE_APP_DATA_DIR: appDataDir,
      PLANSPLEASE_RUNTIME_DIR: runtimeDir,
      PLANSPLEASE_TEST_DAEMON_PORT: String(port),
      ...environment,
    },
    stdio: "ignore",
  });

export const makeBundle = (files: readonly BundleFile[]): Buffer => {
  let offset = 0;
  const entries: BundleManifestEntry[] = files.map(({ path, contents }) => {
    const entry = { path, offset, size: contents.byteLength };
    offset += contents.byteLength;
    return entry;
  });
  const manifest = encodeBundleManifest(entries);
  return Buffer.concat([
    Buffer.from(createBundleHeader(manifest)),
    Buffer.from(manifest),
    ...files.map(({ contents }) => contents),
  ]);
};

export const seedPublishedDocument = async (
  appDataDir: string,
  fixture: string,
  documentId: DocumentId,
  contents: string | Uint8Array
): Promise<string> => {
  const sourcePath = join(fixture, `${documentId}.source.html`);
  const documentsDir = join(appDataDir, "documents");
  const stagingDir = join(appDataDir, "staging");
  mkdirSync(appDataDir, { recursive: true, mode: 0o700 });
  writeFileSync(sourcePath, contents);
  const metadataStore = Effect.runSync(openStorage(join(appDataDir, "metadata.sqlite")));
  const documentFileStore = Effect.runSync(openDocumentFileStore({ documentsDir, stagingDir }));
  try {
    const publication = createDocumentPublicationCoordinator({
      documentFileStore,
      metadataStore,
      generateId: () => documentId,
    });
    await runEffect(publication.publish(sourcePath));
  } finally {
    await documentFileStore.close();
    metadataStore.close();
  }
  return sourcePath;
};

export const seedPublishedBundle = async (
  appDataDir: string,
  fixture: string,
  documentId: DocumentId,
  files: readonly BundleFile[]
): Promise<string> => seedPublishedDocument(appDataDir, fixture, documentId, makeBundle(files));

export const openStalledDocument = async (port: number, documentId: string): Promise<Socket> => {
  const socket = createConnection({ host: "127.0.0.1", port });
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("connect", resolve);
  });
  await new Promise<void>((resolve, reject) => {
    let received = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.includes(Buffer.from("\r\n\r\n"))) {
        socket.off("error", reject);
        socket.pause();
        resolve();
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
    socket.write(
      `GET /${documentId} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`
    );
  });
  return socket;
};

export const within = async <T,>(promise: PromiseLike<T>, milliseconds: number): Promise<T> => {
  let timer!: NodeJS.Timeout;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`operation exceeded ${milliseconds}ms`)),
          milliseconds
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export const descriptorAt = (runtimeDir: string): DaemonDescriptor | undefined => {
  try {
    return JSON.parse(readFileSync(join(runtimeDir, "daemon.json"), "utf8")) as DaemonDescriptor;
  } catch {
    return undefined;
  }
};

export const waitForReady = async (port: number, secret: string) =>
  waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/__plansplease/ready`, {
      headers: { "x-plansplease-secret": secret },
    });
    if (response.status !== 200) {
      return undefined;
    }
    const payload = (await response.json()) as Readonly<{ readonly ready?: unknown }>;
    return payload.ready === true ? payload : undefined;
  });
