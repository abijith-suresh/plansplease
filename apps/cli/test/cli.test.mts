import assert from "node:assert/strict";
import {
  type ChildProcess,
  type ChildProcessByStdio,
  type SpawnOptions,
  spawn,
  spawnSync,
} from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Readable } from "node:stream";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { formatHelp, main, openUrl } from "../dist/index.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = resolve(packageRoot, "dist/index.js");
const packageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));

type OutputMessage = string | Uint8Array;
type ChildExit = { readonly code: number | null; readonly signal: NodeJS.Signals | null };
type DocumentMetadata = { readonly createdAt: number; readonly lastAccessedAt: number };
type SqliteRow = Readonly<{
  readonly createdAt?: unknown;
  readonly lastAccessedAt?: unknown;
}>;
type PipedChild = ChildProcessByStdio<null, Readable, Readable>;

const removeFixture = (path: string): Promise<void> =>
  rm(path, { force: true, recursive: true, maxRetries: 10, retryDelay: 50 });

const homeEnvironment = (home: string) => ({
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  LOCALAPPDATA: join(home, "AppData", "Local"),
  XDG_DATA_HOME: join(home, ".local", "share"),
  PLANSPLEASE_APP_DATA_DIR: join(home, "data"),
  PLANSPLEASE_RUNTIME_DIR: join(home, "data", "runtime"),
});

const testHome = mkdtempSync(join(tmpdir(), "plansplease-cli-test-"));
after(() => removeFixture(testHome));

const waitFor = async <T,>(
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
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for daemon lifecycle state.");
};

const waitForExit = (child: ChildProcess, timeout = 10_000): Promise<ChildExit> =>
  new Promise<ChildExit>((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for starter process exit."));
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

const execute = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: homeEnvironment(testHome),
  });

const readDocumentMetadata = (database: DatabaseSync, id: string): DocumentMetadata | undefined => {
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

const documentIdFromUrl = (url: string): string => {
  const id = url.split("/").at(-1);
  if (id === undefined) {
    throw new Error(`Expected a document id in ${url}.`);
  }
  return id;
};

test("--help and -h produce the same deterministic output", () => {
  const long = execute("--help");
  const short = execute("-h");

  assert.equal(long.status, 0);
  assert.equal(long.error, undefined);
  assert.equal(long.stderr, "");
  assert.equal(long.stdout, short.stdout);
  assert.match(long.stdout, /^Usage: plansplease \[global-options\] <command>/);
});

test("help exposes the root and command-specific documentation", () => {
  const root = execute("help");
  assert.equal(root.status, 0, root.stderr);
  assert.equal(root.stderr, "");
  assert.equal(root.stdout, formatHelp());

  const help = execute("help", "publish");
  const option = execute("publish", "--help");
  assert.equal(help.status, 0, help.stderr);
  assert.equal(option.status, 0, option.stderr);
  assert.equal(help.stdout, option.stdout);
  assert.match(help.stdout, /Usage: plansplease publish/);
});

test("command options reject unknown flags before doing work", () => {
  const commands = [
    ["publish", "--unknown"],
    ["login", "--unknown"],
    ["start", "--unknown"],
    ["ui", "--unknown"],
  ] as const;

  for (const args of commands) {
    const result = execute(...args);
    assert.equal(result.status, 1, `${args.join(" ")} should fail`);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Unknown option: --unknown\n/);
  }
});

test("removed profile selection reports unknown options and commands", () => {
  for (const [option, ...args] of [
    ["--profile", "x", "status"],
    ["--profile=x", "status"],
  ] as const) {
    const result = execute(option, ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith(`Unknown option: ${option}\n`));
  }

  const command = execute("profiles");
  assert.equal(command.status, 1);
  assert.equal(command.stdout, "");
  assert.match(command.stderr, /^Unknown command: profiles\n/);
});

test("browser opening uses the platform launcher", async () => {
  let command: string | undefined;
  let argumentsList: readonly string[] | undefined;
  let options: SpawnOptions | undefined;
  let unrefCalled = false;
  const child = new EventEmitter() as EventEmitter & { unref: () => void };
  child.unref = () => {
    unrefCalled = true;
  };
  const fakeSpawn = (
    spawnCommand: string,
    spawnArguments: readonly string[],
    spawnOptions: SpawnOptions
  ): ChildProcess => {
    command = spawnCommand;
    argumentsList = spawnArguments;
    options = spawnOptions;
    queueMicrotask(() => child.emit("spawn"));
    return child as unknown as ChildProcess;
  };

  await openUrl("http://localhost:4777/example", fakeSpawn as typeof spawn);

  const expected =
    process.platform === "win32"
      ? { command: "cmd.exe", arguments: ["/c", "start", "", "http://localhost:4777/example"] }
      : process.platform === "darwin"
        ? { command: "open", arguments: ["http://localhost:4777/example"] }
        : { command: "xdg-open", arguments: ["http://localhost:4777/example"] };
  assert.equal(command, expected.command);
  assert.deepEqual(argumentsList, expected.arguments);
  assert.ok(options);
  assert.equal(options.detached, true);
  assert.equal(options.stdio, "ignore");
  assert.equal(unrefCalled, true);
});

test("the public declaration does not reference private workspace packages", () => {
  const declaration = readFileSync(resolve(packageRoot, "dist/index.d.ts"), "utf8");
  assert.doesNotMatch(declaration, /@plansplease\//);
});

test("--version and -v follow the Changesets-managed package version", () => {
  const long = execute("--version");
  const short = execute("-v");

  assert.equal(long.status, 0);
  assert.equal(long.error, undefined);
  assert.equal(long.stderr, "");
  assert.equal(long.stdout, `plansplease ${packageJson.version}\n`);
  assert.equal(short.stdout, long.stdout);
});

test("programmatic help and version output await asynchronous writers", async () => {
  const outputs: string[] = [];
  const stdout = async (message: OutputMessage): Promise<void> => {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    outputs.push(typeof message === "string" ? message : Buffer.from(message).toString("utf8"));
  };

  assert.equal(await main(["--help"], stdout, () => undefined), 0);
  assert.equal(await main(["--version"], stdout, () => undefined), 0);
  assert.equal(outputs.length, 2);
  assert.equal(outputs[0], formatHelp());
  const versionOutput = outputs[1];
  assert.equal(versionOutput, `plansplease ${packageJson.version}\n`);
});

test("the CLI reports the previous data directory once on stderr", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "plansplease-old-data-test-"));
  t.after(() => removeFixture(home));
  const env = homeEnvironment(home);
  const previousData =
    process.platform === "win32"
      ? join(env.LOCALAPPDATA, "Planview")
      : process.platform === "darwin"
        ? join(home, "Library", "Application Support", "Planview")
        : join(env.XDG_DATA_HOME, "planview");
  mkdirSync(previousData, { recursive: true });
  const result = spawnSync(process.execPath, [cli, "--version"], {
    encoding: "utf8",
    env,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `plansplease ${packageJson.version}\n`);
  const notice = `The old default data directory ${JSON.stringify(previousData)} is no longer used and can be deleted.`;
  assert.equal(result.stderr, `${notice}\n`);
  assert.ok(existsSync(previousData));

  const error = spawnSync(process.execPath, [cli, "publish", "--json", "--unknown"], {
    encoding: "utf8",
    env,
  });
  assert.equal(error.status, 1);
  assert.deepEqual(JSON.parse(error.stderr), {
    error: {
      code: "UnknownOptionError",
      message: "Unknown option: --unknown",
      option: "--unknown",
    },
    notice,
  });
});

test("unknown options fail with a useful error", () => {
  const result = execute("--unknown");

  assert.equal(result.status, 1);
  assert.equal(result.error, undefined);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^Unknown option: --unknown\n/);
  assert.match(result.stderr, /Usage: plansplease \[global-options\] <command>/);
});

test("removed share command reports an unknown command", () => {
  const result = execute("share");

  assert.equal(result.status, 1);
  assert.equal(result.error, undefined);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^Unknown command: share\n/);

  const helpResult = execute("help", "share");
  assert.equal(helpResult.status, 1);
  assert.equal(helpResult.stdout, "");
  assert.match(helpResult.stderr, /^Unknown help topic: share\n/);
});

test("removed pin and unpin commands report an unknown command", () => {
  for (const command of ["pin", "unpin"]) {
    const result = execute(command);
    assert.equal(result.status, 1);
    assert.equal(result.error, undefined);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, new RegExp(`^Unknown command: ${command}\\n`));

    const helpResult = execute("help", command);
    assert.equal(helpResult.status, 1);
    assert.equal(helpResult.stdout, "");
    assert.match(helpResult.stderr, new RegExp(`^Unknown help topic: ${command}\\n`));
  }
});

test("JSON errors stay machine-readable on stderr", () => {
  const result = execute("publish", "--json", "--unknown");

  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(JSON.parse(result.stderr), {
    error: {
      code: "UnknownOptionError",
      message: "Unknown option: --unknown",
      option: "--unknown",
    },
  });
});

test("recognized options reject trailing arguments", () => {
  const result = execute("--help", "unexpected");

  assert.equal(result.status, 1);
  assert.equal(result.error, undefined);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^Unexpected argument: unexpected\n/);
});

test("publish explains that it needs a source path", async () => {
  const stderr: string[] = [];
  assert.equal(
    await main(
      ["publish", "--open"],
      () => undefined,
      (message) => stderr.push(message)
    ),
    1
  );
  assert.match(stderr[0] ?? "", /^Missing source file or folder:/);
});

test("cloud commands explain their required input without starting network work", () => {
  const upload = execute("upload");
  assert.equal(upload.status, 1);
  assert.equal(upload.stdout, "");
  assert.match(upload.stderr, /^Missing HTML file:/);

  const login = execute("login", "--cloud-url");
  assert.equal(login.status, 1);
  assert.equal(login.stdout, "");
  assert.match(login.stderr, /^Option --cloud-url requires a URL/);

  const uploadHelp = execute("help", "upload");
  assert.equal(uploadHelp.status, 0, uploadHelp.stderr);
  assert.match(uploadHelp.stdout, /Upload an HTML file or artifact folder/);
});

test("importing the entrypoint does not execute the command", () => {
  const moduleUrl = pathToFileURL(cli).href;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `await import(${JSON.stringify(moduleUrl)});`],
    { encoding: "utf8" }
  );

  assert.equal(result.status, 0);
  assert.equal(result.error, undefined);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("a starter crash after daemon lock adoption does not strand lifecycle commands", async () => {
  const { runtimeDir, environment, executeInFixture, cleanup } = await createLocalFixture(
    "daemon-adoption",
    { PLANSPLEASE_TEST_DAEMON_ADOPTION_PAUSE_MS: "2000" }
  );
  const starter = spawn(process.execPath, [cli, "start"], {
    env: environment,
    stdio: "ignore",
  });
  const lockPath = join(runtimeDir, "lifecycle.lock");

  try {
    const adopted = await waitFor(() => {
      const lock = JSON.parse(readFileSync(lockPath, "utf8"));
      return lock.pid !== starter.pid ? lock : undefined;
    });
    assert.notEqual(adopted.pid, starter.pid);

    starter.kill();
    await waitForExit(starter);
    await waitFor(() => JSON.parse(readFileSync(join(runtimeDir, "daemon.json"), "utf8")));
    await waitFor(() => (existsSync(lockPath) ? undefined : true));

    const restarted = executeInFixture("restart");
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.match(restarted.stdout, /restarted/);

    const stopped = executeInFixture("stop");
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.match(stopped.stdout, /stopped/);
  } finally {
    if (starter.exitCode === null && starter.signalCode === null) {
      starter.kill();
      await waitForExit(starter).catch(() => undefined);
    }
    await cleanup();
  }
});

const freePort = (): Promise<number> =>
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

const createLocalFixture = async (name: string, overrides: NodeJS.ProcessEnv = {}) => {
  const port = await freePort();
  const runtimeRoot = mkdtempSync(join(tmpdir(), `plansplease-${name}-test-`));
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
    spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: environment });
  const cleanup = async () => {
    executeInFixture("stop");
    await removeFixture(runtimeRoot);
  };
  return { runtimeRoot, appDataDir, runtimeDir, port, environment, executeInFixture, cleanup };
};

test("data and runtime overrides isolate two CLI fixtures", async (t) => {
  const first = await createLocalFixture("first-isolated-cli");
  t.after(first.cleanup);
  const second = await createLocalFixture("second-isolated-cli");
  t.after(second.cleanup);

  const source = join(first.runtimeRoot, "first.html");
  writeFileSync(source, "<p>First fixture</p>");
  const published = first.executeInFixture("publish", "--json", source);
  assert.equal(published.status, 0, published.stderr);
  const { id } = JSON.parse(published.stdout);
  assert.deepEqual(JSON.parse(second.executeInFixture("status", "--json").stdout), {
    state: "stopped",
  });

  const secondList = second.executeInFixture("list", "--json");
  assert.equal(secondList.status, 0, secondList.stderr);
  assert.deepEqual(JSON.parse(secondList.stdout), { snapshots: [] });
  assert.equal(first.executeInFixture("get", id).stdout, "<p>First fixture</p>");
  assert.equal(second.executeInFixture("stop").status, 0);
  assert.equal(first.executeInFixture("get", id).stdout, "<p>First fixture</p>");
});

test("metadata commands emit one JSON object when requested", async () => {
  const { runtimeRoot, port, executeInFixture, cleanup } = await createLocalFixture("json-cli");

  try {
    const stopped = executeInFixture("status", "--json");
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.deepEqual(JSON.parse(stopped.stdout), { state: "stopped" });

    const started = executeInFixture("start", "--json");
    assert.equal(started.status, 0, started.stderr);
    const startedDocument = JSON.parse(started.stdout);
    assert.equal(startedDocument.state, "running");
    assert.equal(startedDocument.host, "127.0.0.1");
    assert.equal(startedDocument.port, port);
    assert.equal(startedDocument.reused, false);

    const sourcePath = join(runtimeRoot, "json.html");
    writeFileSync(sourcePath, "<main>json</main>");
    const published = executeInFixture("publish", "--json", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const publication = JSON.parse(published.stdout);
    assert.match(publication.id, /^[A-Za-z0-9_-]{21}$/);
    assert.equal(publication.url, `http://localhost:${port}/${publication.id}`);

    const running = executeInFixture("status", "--json");
    assert.equal(running.status, 0, running.stderr);
    const runningDocument = JSON.parse(running.stdout);
    assert.deepEqual(runningDocument, {
      state: "running",
      packageVersion: packageJson.version,
      host: "127.0.0.1",
      port,
      pid: runningDocument.pid,
      startedAt: runningDocument.startedAt,
    });

    const restarted = executeInFixture("restart", "--json");
    assert.equal(restarted.status, 0, restarted.stderr);
    const restartedDocument = JSON.parse(restarted.stdout);
    assert.equal(restartedDocument.state, "running");
    assert.equal(restartedDocument.host, "127.0.0.1");
    assert.equal(restartedDocument.port, port);

    const cleaned = executeInFixture("clean", "--json");
    assert.equal(cleaned.status, 0, cleaned.stderr);
    const cleanup = JSON.parse(cleaned.stdout);
    assert.equal(Array.isArray(cleanup.failures), true);
    assert.equal("processedItems" in cleanup || "resumable" in cleanup, false);
    assert.equal(
      cleanup.failures.some((failure: Record<string, unknown>) => "cause" in failure),
      false
    );

    const finalStop = executeInFixture("stop", "--json");
    assert.equal(finalStop.status, 0, finalStop.stderr);
    assert.deepEqual(JSON.parse(finalStop.stdout), { state: "stopped" });
  } finally {
    await cleanup();
  }
});

test("publish validates before startup and preserves the source file", async (t) => {
  const { runtimeRoot, runtimeDir, executeInFixture, cleanup } =
    await createLocalFixture("publish-validation");
  t.after(cleanup);
  const invalidPath = join(runtimeRoot, "source.txt");
  writeFileSync(invalidPath, "not html");
  const invalid = executeInFixture("publish", invalidPath);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /only \.html and \.htm files are supported/);
  assert.equal(existsSync(runtimeDir), false);

  const oversizedPath = join(runtimeRoot, "oversized.html");
  writeFileSync(oversizedPath, Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
  const oversized = executeInFixture("publish", oversizedPath);
  assert.equal(oversized.status, 1);
  assert.equal(oversized.stdout, "");
  assert.match(oversized.stderr, /must not exceed 10485760 bytes/);
  assert.equal(existsSync(runtimeDir), false);
});

test("publish removes a prepared page bundle when daemon startup fails", async () => {
  const runtimeRoot = mkdtempSync(join(tmpdir(), "plansplease-publish-cleanup-test-"));
  const temporaryFiles = join(runtimeRoot, "tmp");
  const site = join(runtimeRoot, "site");
  mkdirSync(temporaryFiles);
  mkdirSync(site);
  writeFileSync(join(site, "index.html"), "<h1>blocked</h1>");

  const blocker = createServer();
  await new Promise<void>((resolvePromise, rejectPromise) => {
    blocker.once("error", rejectPromise);
    blocker.listen(0, "127.0.0.1", resolvePromise);
  });
  const address = blocker.address();
  assert.ok(address !== null && typeof address !== "string");
  const environment = {
    ...homeEnvironment(runtimeRoot),
    NODE_ENV: "test",
    PLANSPLEASE_TEST_DAEMON_PORT: String(address.port),
    TMPDIR: temporaryFiles,
    TEMP: temporaryFiles,
    TMP: temporaryFiles,
  };

  try {
    const result = spawnSync(process.execPath, [cli, "publish", site], {
      encoding: "utf8",
      env: environment,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Could not publish/);
    assert.deepEqual(readdirSync(temporaryFiles), []);
  } finally {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      blocker.close((cause) => (cause === undefined ? resolvePromise() : rejectPromise(cause)));
    });
    await removeFixture(runtimeRoot);
  }
});

test("publish budgets a slow maximum-size publication before returning its committed URL", async () => {
  const { runtimeRoot, port, environment, cleanup } = await createLocalFixture("publish-timeout", {
    PLANSPLEASE_TEST_DAEMON_PUBLISH_PAUSE_MS: "1500",
  });
  const sourcePath = join(runtimeRoot, "slow.html");
  writeFileSync(sourcePath, Buffer.alloc(10 * 1024 * 1024, 0x61));

  try {
    const published = spawnSync(process.execPath, [cli, "publish", sourcePath], {
      encoding: "utf8",
      env: environment,
      timeout: 30_000,
    });
    assert.equal(published.status, 0, published.stderr);
    assert.equal(published.stderr, "");
    assert.match(published.stdout, new RegExp(`^http://localhost:${port}/[A-Za-z0-9_-]{21}\\n$`));
    const retrieved = await fetch(published.stdout.trim().replace("localhost", "127.0.0.1"));
    assert.equal(retrieved.status, 200);
    assert.equal((await retrieved.arrayBuffer()).byteLength, 10 * 1024 * 1024);
  } finally {
    await cleanup();
  }
});

test("publish starts or reuses the daemon, serves raw immutable HTML, and records access after retrieval", async () => {
  const { runtimeRoot, appDataDir, port, executeInFixture, cleanup } =
    await createLocalFixture("publish");
  const sourcePath = join(runtimeRoot, "source.html");
  const original = "<!doctype html><html><body><h1>snapshot one</h1></body></html>";
  writeFileSync(sourcePath, original);
  let database: DatabaseSync | undefined;

  try {
    const first = executeInFixture("publish", sourcePath);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stderr, "");
    assert.match(first.stdout, new RegExp(`^http://localhost:${port}/[A-Za-z0-9_-]{21}\\n$`));
    assert.equal(readFileSync(sourcePath, "utf8"), original);
    const firstUrl = first.stdout.trim();
    const firstBrowserUrl = firstUrl.replace("localhost", "127.0.0.1");

    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const before = readDocumentMetadata(database, documentIdFromUrl(firstUrl));
    assert.ok(before);
    database.close();
    database = undefined;

    writeFileSync(sourcePath, "<!doctype html><html><body>changed source</body></html>");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const retrieved = await fetch(firstBrowserUrl);
    assert.equal(retrieved.status, 200);
    assert.equal(retrieved.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(await retrieved.text(), original);
    const after = await waitFor(() => {
      database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
      try {
        const result = readDocumentMetadata(database, documentIdFromUrl(firstUrl));
        return result !== undefined && result.lastAccessedAt > before.lastAccessedAt
          ? result
          : undefined;
      } finally {
        database.close();
        database = undefined;
      }
    });
    assert.equal(after.createdAt, before.createdAt);

    const missing = await fetch(`http://127.0.0.1:${port}/_____________________`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(await missing.text(), /<h1>Not found<\/h1>/);
    const method = await fetch(firstBrowserUrl, { method: "POST" });
    assert.equal(method.status, 405);
    assert.match(method.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(await method.text(), /<h1>Method not allowed<\/h1>/);

    const unauthorized = await fetch(`http://127.0.0.1:${port}/__plansplease/publish`, {
      method: "POST",
      body: JSON.stringify({ sourcePath }),
    });
    assert.equal(unauthorized.status, 401);

    const second = executeInFixture("publish", sourcePath);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stderr, "");
    assert.match(second.stdout, new RegExp(`^http://localhost:${port}/[A-Za-z0-9_-]{21}\\n$`));
    assert.notEqual(second.stdout, first.stdout);
    const secondRetrieved = await fetch(second.stdout.trim().replace("localhost", "127.0.0.1"));
    assert.equal(
      await secondRetrieved.text(),
      "<!doctype html><html><body>changed source</body></html>"
    );
    const firstAgain = await fetch(firstBrowserUrl);
    assert.equal(await firstAgain.text(), original);
  } finally {
    database?.close();
    await cleanup();
  }
});

test("publish accepts a page folder and serves its root and assets", async () => {
  const { runtimeRoot, port, executeInFixture, cleanup } = await createLocalFixture("page-folder");
  const site = join(runtimeRoot, "site");
  mkdirSync(join(site, "assets"), { recursive: true });
  writeFileSync(join(site, "index.html"), "<h1>folder home</h1>");
  writeFileSync(join(site, "assets", "app.css"), "body { color: blue; }");

  try {
    const published = executeInFixture("publish", site);
    assert.equal(published.status, 0, published.stderr);
    assert.equal(published.stderr, "");
    const url = published.stdout.trim();
    const id = documentIdFromUrl(url);
    assert.match(id, /^[A-Za-z0-9_-]{21}$/);

    const page = await fetch(url.replace("localhost", "127.0.0.1"));
    assert.equal(page.status, 200);
    assert.equal(await page.text(), "<h1>folder home</h1>");
    const stylesheet = await fetch(`http://127.0.0.1:${port}/${id}/assets/app.css`);
    assert.equal(stylesheet.status, 200);
    assert.equal(stylesheet.headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal(await stylesheet.text(), "body { color: blue; }");
    assert.equal(readFileSync(join(site, "index.html"), "utf8"), "<h1>folder home</h1>");
  } finally {
    await cleanup();
  }
});

test("publish names snapshots after the file or folder and --name overrides both", async () => {
  const { runtimeRoot, executeInFixture, cleanup } = await createLocalFixture("snapshot-names");
  const site = join(runtimeRoot, "design_system-audit");
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "index.html"), "<h1>audit</h1>");
  const file = join(runtimeRoot, "typescript-v6-vs-v7-comparison.html");
  writeFileSync(file, "<h1>comparison</h1>");

  try {
    const names = new Map<string, string | null>();
    for (const [args, expected] of [
      [[file], "Typescript v6 vs v7 comparison"],
      [[site], "Design system audit"],
      [["--name", "  Quarterly   review ", file], "Quarterly review"],
      [[`--name=Audit for ${"Ω"}`, site], "Audit for Ω"],
    ] as const) {
      const published = executeInFixture("publish", "--json", ...args);
      assert.equal(published.status, 0, published.stderr);
      const result = JSON.parse(published.stdout);
      assert.equal(result.name, expected);
      names.set(result.id, expected);
    }
    const listed = JSON.parse(executeInFixture("list", "--json").stdout);
    assert.deepEqual(
      new Map(listed.snapshots.map((row: { id: string; name: string }) => [row.id, row.name])),
      names
    );

    for (const name of ["", "   ", "x".repeat(201)]) {
      const rejected = executeInFixture("publish", "--json", `--name=${name}`, file);
      assert.equal(rejected.status, 1);
      assert.equal(rejected.stdout, "");
      assert.match(JSON.parse(rejected.stderr).error.message, /--name/);
    }
    const repeated = executeInFixture("publish", "--name", "a", "--name", "b", file);
    assert.equal(repeated.status, 1);
    assert.match(repeated.stderr, /cannot be repeated/);
    assert.equal(JSON.parse(executeInFixture("list", "--json").stdout).snapshots.length, 4);
  } finally {
    await cleanup();
  }
});

test("get streams exact bytes across daemon restart and only records successful access", async () => {
  const { runtimeRoot, appDataDir, environment, executeInFixture, cleanup } =
    await createLocalFixture("get");
  const executeRawInFixture = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: null,
      env: environment,
      maxBuffer: 4 * 1024 * 1024,
    });
  const sourcePath = join(runtimeRoot, "large.html");
  const original = Buffer.concat([
    Buffer.from("<!doctype html><html><body>\0"),
    Buffer.alloc(2 * 1024 * 1024, 0x61),
    Buffer.from("</body></html>\n"),
  ]);
  writeFileSync(sourcePath, original);
  let database: DatabaseSync | undefined;

  try {
    const published = executeInFixture("publish", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const url = published.stdout.trim();
    const id = url.slice(url.lastIndexOf("/") + 1);
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const before = readDocumentMetadata(database, id);
    assert.ok(before);
    database.close();
    database = undefined;

    const retrieved = executeRawInFixture("get", id);
    assert.equal(retrieved.status, 0, retrieved.stderr?.toString());
    assert.equal(retrieved.stderr.length, 0);
    assert.deepEqual(retrieved.stdout, original);

    const after = await waitFor(() => {
      database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
      try {
        const row = readDocumentMetadata(database, id);
        return row !== undefined && row.lastAccessedAt > before.lastAccessedAt ? row : undefined;
      } finally {
        database.close();
        database = undefined;
      }
    });
    assert.equal(after.createdAt, before.createdAt);

    const restarted = executeInFixture("restart");
    assert.equal(restarted.status, 0, restarted.stderr);
    const retrievedByUrl = executeRawInFixture("get", url);
    assert.equal(retrievedByUrl.status, 0, retrievedByUrl.stderr?.toString());
    assert.deepEqual(retrievedByUrl.stdout, original);

    const missing = executeRawInFixture("get", "z".repeat(21));
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout.length, 0);
    assert.match(missing.stderr.toString(), /was not found/);
  } finally {
    database?.close();
    await cleanup();
  }
});

test("get honors stdout backpressure and records access after the slow consumer finishes", async () => {
  const { runtimeRoot, appDataDir, environment, executeInFixture, cleanup } =
    await createLocalFixture("get-backpressure");
  const sourcePath = join(runtimeRoot, "backpressure.html");
  const original = Buffer.concat([
    Buffer.from("<!doctype html><body>"),
    Buffer.alloc(2 * 1024 * 1024, 0x62),
    Buffer.from("</body>"),
  ]);
  writeFileSync(sourcePath, original);
  let child: PipedChild | undefined;

  try {
    const published = executeInFixture("publish", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const id = documentIdFromUrl(published.stdout.trim());

    const beforeDatabase = new DatabaseSync(join(appDataDir, "metadata.sqlite"), {
      timeout: 5000,
    });
    const before = readDocumentMetadata(beforeDatabase, id);
    beforeDatabase.close();
    assert.ok(before);

    const transfer = spawn(process.execPath, [cli, "get", id], {
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = transfer;
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    transfer.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    const consume = (async () => {
      for await (const chunk of transfer.stdout) {
        output.push(chunk);
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
    })();
    const result = await Promise.all([consume, waitForExit(transfer)]).then((values) => values[1]);

    assert.equal(result.code, 0, Buffer.concat(errors).toString("utf8"));
    assert.deepEqual(Buffer.concat(output), original);
    const afterDatabase = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const after = readDocumentMetadata(afterDatabase, id);
    afterDatabase.close();
    assert.ok(after);
    assert.ok(after.lastAccessedAt > before.lastAccessedAt);
  } finally {
    if (child?.exitCode === null && child?.signalCode === null) {
      child.kill("SIGTERM");
      await waitForExit(child).catch(() => undefined);
    }
    await cleanup();
  }
});

test("get aborts the daemon transfer on a closed stdout consumer without recording access", async () => {
  const { runtimeRoot, appDataDir, environment, executeInFixture, cleanup } =
    await createLocalFixture("get-epipe");
  const sourcePath = join(runtimeRoot, "epipe.html");
  writeFileSync(
    sourcePath,
    Buffer.concat([
      Buffer.from("<!doctype html><body>"),
      Buffer.alloc(9 * 1024 * 1024, 0x63),
      Buffer.from("</body></html>"),
    ])
  );
  let child: PipedChild | undefined;
  let database: DatabaseSync | undefined;

  try {
    const published = executeInFixture("publish", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const id = documentIdFromUrl(published.stdout.trim());
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const before = readDocumentMetadata(database, id);
    assert.ok(before);
    database.close();
    database = undefined;

    const transfer = spawn(process.execPath, [cli, "get", id], {
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = transfer;
    transfer.stdout.pause();
    const errors: Buffer[] = [];
    transfer.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    transfer.stdout.destroy();
    const result = await waitForExit(transfer);

    assert.equal(result.code, 1, Buffer.concat(errors).toString("utf8"));
    assert.match(Buffer.concat(errors).toString("utf8"), /Could not retrieve/);
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    const after = readDocumentMetadata(database, id);
    assert.ok(after);
    assert.equal(after.lastAccessedAt, before.lastAccessedAt);
  } finally {
    database?.close();
    if (child?.exitCode === null && child?.signalCode === null) {
      child.kill("SIGTERM");
      await waitForExit(child).catch(() => undefined);
    }
    await cleanup();
  }
});

test("clean uses the authenticated daemon policy and startup reconciliation", async () => {
  const { runtimeRoot, appDataDir, runtimeDir, port, executeInFixture, cleanup } =
    await createLocalFixture("clean-cli");
  const sourcePath = join(runtimeRoot, "cleanup.html");
  writeFileSync(sourcePath, "cleanup me");
  let database: DatabaseSync | undefined;

  try {
    const published = executeInFixture("publish", sourcePath);
    assert.equal(published.status, 0, published.stderr);
    const documentId = documentIdFromUrl(published.stdout.trim());
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    database
      .prepare("UPDATE documents SET createdAt = 1, lastAccessedAt = 1 WHERE id = :id")
      .run({ ":id": documentId });
    database.close();
    database = undefined;

    // Nothing expires by default, however long ago it was opened.
    const untouched = executeInFixture("clean");
    assert.equal(untouched.status, 0, untouched.stderr);
    assert.match(untouched.stdout, /found no expired or inconsistent snapshots/);
    const enabled = executeInFixture("config", "set", "expiry-days", "30");
    assert.equal(enabled.status, 0, enabled.stderr);

    assert.equal(executeInFixture("stop").status, 0);
    const restartedForStartupCleanup = executeInFixture("start");
    assert.equal(restartedForStartupCleanup.status, 0, restartedForStartupCleanup.stderr);
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    assert.equal(
      database.prepare("SELECT id FROM documents WHERE id = :id").get({ ":id": documentId }),
      undefined
    );
    database.close();
    database = undefined;

    const secondPublished = executeInFixture("publish", sourcePath);
    assert.equal(secondPublished.status, 0, secondPublished.stderr);
    const secondDocumentId = documentIdFromUrl(secondPublished.stdout.trim());
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    database
      .prepare("UPDATE documents SET createdAt = 1, lastAccessedAt = 1 WHERE id = :id")
      .run({ ":id": secondDocumentId });
    database.close();
    database = undefined;

    const descriptor = JSON.parse(readFileSync(join(runtimeDir, "daemon.json"), "utf8"));
    const unauthorized = await fetch(`http://127.0.0.1:${port}/__plansplease/clean`, {
      method: "POST",
    });
    assert.equal(unauthorized.status, 401);

    const cleaned = executeInFixture("clean");
    assert.equal(cleaned.status, 0, cleaned.stderr);
    assert.equal(cleaned.stderr, "");
    assert.match(cleaned.stdout, /plansplease cleanup removed 1 expired snapshot/);
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    assert.equal(
      database.prepare("SELECT id FROM documents WHERE id = :id").get({ ":id": secondDocumentId }),
      undefined
    );
    database.close();
    database = undefined;

    const orphanId = "z".repeat(21);
    writeFileSync(join(appDataDir, "documents", `${orphanId}.html`), "orphan");
    const stale = new Date(Date.now() - 35_001);
    utimesSync(join(appDataDir, "documents", `${orphanId}.html`), stale, stale);
    const restarted = executeInFixture("restart");
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.equal(existsSync(join(appDataDir, "documents", `${orphanId}.html`)), false);
    assert.equal(descriptor.host, "127.0.0.1");
  } finally {
    database?.close();
    await cleanup();
  }
});

test("inventory CLI validates input before starting and deletes by id", async () => {
  const { runtimeRoot, runtimeDir, port, executeInFixture, cleanup } =
    await createLocalFixture("inventory-cli");
  try {
    for (const args of [
      ["list", "--limit", "101"],
      ["list", "--limit", "0"],
      ["list", "--after", "bad"],
      ["list", "--limit", "1", "--limit", "2"],
      ["delete"],
      ["delete", "a".repeat(21), "--generation", "invalid"],
      ["delete", "--generation", "x", "a".repeat(21)],
      ["usage", "extra"],
      ["usage", "--open"],
    ]) {
      const result = executeInFixture(...args, "--json");
      assert.equal(result.status, 1, JSON.stringify(args));
      assert.equal(result.stdout, "");
      assert.ok(JSON.parse(result.stderr).error);
      assert.equal(existsSync(join(runtimeDir, "daemon.json")), false);
    }
    const unknownOption = executeInFixture("delete", "--generation", "x", "a".repeat(21));
    assert.equal(unknownOption.status, 1);
    assert.match(unknownOption.stderr, /Unknown option: --generation/);

    const sourcePath = join(runtimeRoot, "inventory.html");
    const original = Buffer.from("\ufeff<main>é snapshot</main>\r\n");
    writeFileSync(sourcePath, original);
    const published = executeInFixture("publish", sourcePath, "--json");
    assert.equal(published.status, 0, published.stderr);
    const { id, name } = JSON.parse(published.stdout);
    assert.equal(name, "Inventory");
    const listed = executeInFixture("list", "--limit=1", "--json");
    assert.equal(listed.status, 0, listed.stderr);
    const { snapshots } = JSON.parse(listed.stdout);
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].id, id);
    assert.equal(snapshots[0].name, "Inventory");
    assert.match(executeInFixture("list").stdout, new RegExp(`^${id} .* name="Inventory"\n$`));
    assert.equal(snapshots[0].size, original.byteLength);
    assert.equal(Object.hasOwn(snapshots[0], "generation"), false);
    const secondRead = executeInFixture("get", id);
    assert.equal(secondRead.status, 0, secondRead.stderr);
    assert.equal(secondRead.stdout, original.toString("utf8"));
    const usage = executeInFixture("usage", "--json");
    assert.equal(usage.status, 0, usage.stderr);
    assert.equal(JSON.parse(usage.stdout).bytes, original.byteLength);
    for (const path of ["snapshots", "usage", "delete"]) {
      const response = await fetch(`http://127.0.0.1:${port}/__plansplease/${path}`, {
        method: path === "delete" ? "POST" : "GET",
      });
      assert.equal(response.status, 401);
    }
    const { secret } = JSON.parse(readFileSync(join(runtimeDir, "daemon.json"), "utf8"));
    for (const query of ["limit=101", "limit=0", "after=bad", "limit=1&limit=2", "unexpected=1"]) {
      const response = await fetch(`http://127.0.0.1:${port}/__plansplease/snapshots?${query}`, {
        headers: { "x-plansplease-secret": secret },
      });
      assert.equal(response.status, 400);
    }
    for (const body of [
      "not JSON",
      JSON.stringify({}),
      JSON.stringify({ id, generation: "x" }),
      JSON.stringify({ id, extra: true }),
      "x".repeat(17 * 1024),
    ]) {
      const response = await fetch(`http://127.0.0.1:${port}/__plansplease/delete`, {
        method: "POST",
        headers: { "x-plansplease-secret": secret, "content-type": "application/json" },
        body,
      });
      assert.equal(response.status, 400);
    }
    for (const name of ["", "  ", 42, "line\u2028separator"]) {
      const response = await fetch(`http://127.0.0.1:${port}/__plansplease/publish`, {
        method: "POST",
        headers: { "x-plansplease-secret": secret, "content-type": "application/json" },
        body: JSON.stringify({ sourcePath, name }),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(JSON.parse(executeInFixture("list", "--json").stdout).snapshots.length, 1);
    assert.equal(executeInFixture("get", id).status, 0);
    const deleted = executeInFixture("delete", id, "--json");
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal(JSON.parse(deleted.stdout).status, "deleted");
    assert.equal(executeInFixture("get", id).status, 1);
    const missing = executeInFixture("delete", id, "--json");
    assert.equal(missing.status, 0, missing.stderr);
    assert.equal(JSON.parse(missing.stdout).status, "not_found");
    assert.deepEqual(JSON.parse(executeInFixture("list", "--json").stdout), { snapshots: [] });
    assert.equal(JSON.parse(executeInFixture("usage", "--json").stdout).bytes, 0);
  } finally {
    await cleanup();
  }
});

test("a fresh install has no cap; a configured cap refuses after expiry, and unset restores the default", async () => {
  const { runtimeRoot, appDataDir, executeInFixture, cleanup } =
    await createLocalFixture("plain-cap-cli");
  const firstSource = join(runtimeRoot, "first.html");
  const secondSource = join(runtimeRoot, "second.html");
  writeFileSync(firstSource, "first");
  writeFileSync(secondSource, "second");
  let database: DatabaseSync | undefined;
  const setStored = (id: string, columns: string, values: Record<string, number>) => {
    database = new DatabaseSync(join(appDataDir, "metadata.sqlite"), { timeout: 5000 });
    database
      .prepare(`UPDATE documents SET ${columns} WHERE id = :id`)
      .run({ ...values, ":id": id });
    database.close();
    database = undefined;
  };
  try {
    const first = executeInFixture("publish", firstSource, "--json");
    assert.equal(first.status, 0, first.stderr);
    const firstId = JSON.parse(first.stdout).id;
    // Account the first snapshot as a full GiB with a sparse file.
    const gib = 1024 ** 3;
    truncateSync(join(appDataDir, "documents", `${firstId}.html`), gib);
    setStored(firstId, "size = :size", { ":size": gib });

    // No cap by default: publishing goes past 1 GiB.
    const beyond = executeInFixture("publish", secondSource, "--json");
    assert.equal(beyond.status, 0, beyond.stderr);
    const beyondId = JSON.parse(beyond.stdout).id;
    const unlimited = JSON.parse(executeInFixture("usage", "--json").stdout);
    assert.deepEqual(unlimited, {
      bytes: gib + Buffer.byteLength("second"),
      documentCount: 2,
      capBytes: null,
      expiryDays: null,
    });
    assert.equal(executeInFixture("delete", beyondId).status, 0);

    // Turning the cap on applies to the running daemon.
    const capped = executeInFixture("config", "set", "storage-cap", "1GiB");
    assert.equal(capped.status, 0, capped.stderr);
    assert.match(capped.stdout, /Size cap set to 1 GiB/);
    const refused = executeInFixture("publish", secondSource);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /1 GiB of 1 GiB is used/);
    assert.match(refused.stderr, /plansplease delete <id>/);
    assert.match(refused.stderr, /plansplease config set storage-cap/);
    const usageText = executeInFixture("usage");
    assert.equal(usageText.status, 0, usageText.stderr);
    assert.match(
      usageText.stdout,
      /^1 snapshot, 1 GiB\.\nSize cap: 1 GiB \(0 bytes free\)\.\nExpiry: off\.\n$/
    );

    // With expiry on, publication removes expired snapshots before the cap check.
    setStored(firstId, "createdAt = 1, lastAccessedAt = 1", {});
    assert.equal(executeInFixture("publish", secondSource).status, 1, "expiry is still off");
    assert.equal(executeInFixture("config", "set", "expiry-days", "30").status, 0);
    const publishedAfterExpiry = executeInFixture("publish", secondSource, "--json");
    assert.equal(publishedAfterExpiry.status, 0, publishedAfterExpiry.stderr);
    assert.equal(executeInFixture("get", firstId).status, 1);
    assert.equal(
      JSON.parse(executeInFixture("usage", "--json").stdout).bytes,
      Buffer.byteLength("second")
    );

    // A tiny cap refuses at once; unsetting both limits restores the default.
    assert.equal(executeInFixture("config", "set", "storage-cap", "8").status, 0);
    assert.equal(executeInFixture("publish", firstSource).status, 1);
    assert.equal(executeInFixture("config", "unset", "storage-cap").status, 0);
    assert.equal(executeInFixture("config", "unset", "expiry-days").status, 0);
    assert.equal(executeInFixture("publish", firstSource).status, 0);
    const restored = JSON.parse(executeInFixture("config", "--json").stdout);
    assert.equal(restored.capBytes, null);
    assert.equal(restored.expiryDays, null);
    const rows = JSON.parse(executeInFixture("list", "--json").stdout).snapshots;
    assert.ok(rows.every((row: { expiresAt: unknown }) => row.expiresAt === null));
  } finally {
    database?.close();
    await cleanup();
  }
});

test("config reads and writes the settings file without starting the daemon", async () => {
  const { appDataDir, runtimeDir, executeInFixture, cleanup } = await createLocalFixture("config");
  try {
    const shown = executeInFixture("config");
    assert.equal(shown.status, 0, shown.stderr);
    assert.equal(shown.stdout, "storage-cap  off\nexpiry-days  off\n");
    assert.deepEqual(JSON.parse(executeInFixture("config", "get", "--json").stdout), {
      capBytes: null,
      expiryDays: null,
      path: join(appDataDir, "settings.json"),
    });
    assert.equal(executeInFixture("config", "set", "storage-cap", "500MiB").status, 0);
    assert.equal(executeInFixture("config", "set", "expiry-days", "14").status, 0);
    assert.equal(executeInFixture("config", "get", "storage-cap").stdout, "500 MiB\n");
    assert.equal(executeInFixture("config", "get", "expiry-days").stdout, "14 days\n");
    assert.deepEqual(JSON.parse(readFileSync(join(appDataDir, "settings.json"), "utf8")), {
      capBytes: 500 * 1024 ** 2,
      expiryDays: 14,
    });
    for (const args of [
      ["config", "set", "storage-cap", "2GB"],
      ["config", "set", "storage-cap", "0"],
      ["config", "set", "expiry-days", "0"],
      ["config", "set", "expiry-days", "forever"],
      ["config", "set", "color", "blue"],
      ["config", "set", "storage-cap"],
      ["config", "unset", "storage-cap", "extra"],
      ["config", "get", "nope"],
      ["config", "reset"],
    ]) {
      const result = executeInFixture(...args, "--json");
      assert.equal(result.status, 1, args.join(" "));
      assert.equal(result.stdout, "");
      assert.ok(JSON.parse(result.stderr).error.message.length > 0);
    }
    // A refused value leaves the file as it was.
    assert.equal(executeInFixture("config", "get", "storage-cap").stdout, "500 MiB\n");

    writeFileSync(join(appDataDir, "settings.json"), '{"capBytes": 1, "typo": true}');
    const invalid = executeInFixture("config");
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Unknown setting: typo/);
    assert.match(invalid.stderr, /delete it to turn both limits off/);
    assert.equal(existsSync(join(runtimeDir, "daemon.json")), false);
  } finally {
    await cleanup();
  }
});

test("ui help and malformed options leave both listeners stopped", async () => {
  const { runtimeDir, executeInFixture, cleanup } = await createLocalFixture("manager-discovery");
  try {
    const help = executeInFixture("ui", "--help");
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /separate loopback manager listener/);
    assert.equal(existsSync(join(runtimeDir, "daemon.json")), false);
    for (const args of [
      ["ui", "extra"],
      ["ui", "--force"],
      ["ui", "--limit", "1"],
    ]) {
      const result = executeInFixture(...args, "--json");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(existsSync(join(runtimeDir, "daemon.json")), false);
    }
  } finally {
    await cleanup();
  }
});

test("build-info is bounded offline version metadata without resolving data paths", () => {
  for (const args of [["build-info", "--json"], ["build-info"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      env: { ...homeEnvironment(testHome), PLANSPLEASE_APP_DATA_DIR: "invalid-relative-home" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      version: packageJson.version,
    });
    assert.equal(result.stdout.length < 4096, true);
  }
  assert.equal(spawnSync(process.execPath, [cli, "build-info", "--unexpected"]).status, 1);
});

test("commands that need the local store fail cleanly with a reset message on schema version mismatch", async () => {
  const { runtimeRoot, appDataDir, executeInFixture, cleanup } =
    await createLocalFixture("schema-reset-cli");
  const sourcePath = join(runtimeRoot, "page.html");
  writeFileSync(sourcePath, "<h1>hello</h1>");
  const databasePath = join(appDataDir, "metadata.sqlite");

  try {
    mkdirSync(appDataDir, { recursive: true });
    // 4 upgrades in place, so cover an older reset and a newer one.
    for (const version of [3, 6]) {
      const database = new DatabaseSync(databasePath);
      try {
        database.exec(`PRAGMA user_version = ${version}`);
      } finally {
        database.close();
      }

      for (const args of [["start"], ["publish", sourcePath], ["list"]]) {
        const result = executeInFixture(...args);
        assert.equal(result.status, 1, `${args.join(" ")} (v${version}) should fail`);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, new RegExp(`found ${version}\\)`));
        assert.ok(result.stderr.includes(`Delete ${appDataDir} to reset local data.`));
        assert.doesNotMatch(result.stderr, /\n\s+at\s/);
        assert.doesNotMatch(result.stderr, /Daemon stderr:/);
      }

      const jsonResult = executeInFixture("start", "--json");
      assert.equal(jsonResult.status, 1);
      assert.equal(jsonResult.stdout, "");
      const parsed = JSON.parse(jsonResult.stderr);
      assert.equal(parsed.error.code, "DaemonCommandError");
      assert.ok(parsed.error.message.includes(`Delete ${appDataDir} to reset local data.`));
    }

    await removeFixture(appDataDir);
    const recovered = executeInFixture("start");
    assert.equal(recovered.status, 0, recovered.stderr);
  } finally {
    await cleanup();
  }
});

test("daemon reuse refuses a daemon of a different version and reuses a matching version", async () => {
  const { runtimeRoot, environment, executeInFixture, cleanup } =
    await createLocalFixture("version-reuse-cli");
  const workspaceNodeModules = resolve(packageRoot, "../../node_modules");
  const buildBundle = async (name: string, version: string) => {
    const dir = join(runtimeRoot, name);
    mkdirSync(join(dir, "dist"), { recursive: true });
    symlinkSync(workspaceNodeModules, join(dir, "node_modules"), "junction");
    const define = {
      __PLANSPLEASE_VERSION__: JSON.stringify(version),
    };
    const plugin = {
      name: "override-package-json",
      setup(pluginBuild: {
        onLoad: (
          options: { filter: RegExp },
          callback: () => { contents: string; loader: "json" }
        ) => void;
      }) {
        pluginBuild.onLoad({ filter: /apps[/\\]cli[/\\]package\.json$/ }, () => ({
          contents: JSON.stringify({ ...packageJson, version }),
          loader: "json",
        }));
      },
    };
    const entries: ReadonlyArray<readonly [string, string]> = [
      [resolve(packageRoot, "src/index.ts"), join(dir, "dist/index.js")],
      [resolve(packageRoot, "../../packages/daemon/src/entry.ts"), join(dir, "dist/daemon.js")],
    ];
    for (const [entryPoint, outfile] of entries) {
      await esbuild({
        entryPoints: [entryPoint],
        outfile,
        bundle: true,
        define,
        plugins: [plugin],
        format: "esm",
        platform: "node",
        target: "node24",
        external: ["effect"],
        sourcemap: false,
      });
    }
    return {
      version,
      cliPath: join(dir, "dist/index.js"),
      run: (...args: string[]) =>
        spawnSync(process.execPath, [join(dir, "dist/index.js"), ...args], {
          encoding: "utf8",
          env: environment,
        }),
    };
  };

  try {
    const buildA = await buildBundle("build-a", "0.1.8-dev.20261207.1");
    const buildB = await buildBundle("build-b", "0.1.8-dev.20261207.2");

    for (const args of [["build-info", "--json"], ["build-info"]]) {
      const info = buildA.run(...args);
      assert.equal(info.status, 0, info.stderr);
      assert.deepEqual(JSON.parse(info.stdout), {
        version: buildA.version,
      });
    }

    // Running daemon from the workspace CLI version must be refused by buildA without stopping it.
    const workspaceStart = executeInFixture("start", "--json");
    assert.equal(workspaceStart.status, 0, workspaceStart.stderr);
    const workspacePid = JSON.parse(workspaceStart.stdout).pid;

    const refusedWorkspace = buildA.run("start", "--json");
    assert.equal(refusedWorkspace.status, 1);
    assert.match(refusedWorkspace.stderr, /stop/i);
    assert.ok(refusedWorkspace.stderr.includes(packageJson.version));
    assert.ok(refusedWorkspace.stderr.includes(buildA.version));
    assert.equal(JSON.parse(executeInFixture("status", "--json").stdout).pid, workspacePid);

    assert.equal(executeInFixture("stop", "--json").status, 0);

    const startedA = buildA.run("start", "--json");
    assert.equal(startedA.status, 0, startedA.stderr);
    const startedAPayload = JSON.parse(startedA.stdout);
    assert.equal(startedAPayload.reused, false);
    assert.equal(startedAPayload.packageVersion, buildA.version);
    assert.equal("build" in startedAPayload, false);

    const reusedA = buildA.run("start", "--json");
    assert.equal(reusedA.status, 0, reusedA.stderr);
    const reusedAPayload = JSON.parse(reusedA.stdout);
    assert.equal(reusedAPayload.reused, true);
    assert.equal(reusedAPayload.pid, startedAPayload.pid);
    assert.equal(reusedAPayload.packageVersion, buildA.version);

    // A different version must also be refused while leaving buildA running.
    const refusedB = buildB.run("start", "--json");
    assert.equal(refusedB.status, 1);
    assert.match(refusedB.stderr, /stop/i);
    assert.ok(refusedB.stderr.includes(buildA.version));
    assert.ok(refusedB.stderr.includes(buildB.version));
    assert.equal(JSON.parse(buildA.run("status", "--json").stdout).pid, startedAPayload.pid);

    assert.equal(buildA.run("stop", "--json").status, 0);
  } finally {
    await cleanup();
  }
});
