import assert from "node:assert/strict";
import { type ChildProcess, type SpawnOptions, type spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { formatHelp, main, openUrl } from "../dist/index.js";
import {
  cliEntryPath as cli,
  cliPackageRoot as packageRoot,
  createLocalFixture,
  homeEnvironment,
  type OutputMessage,
  removeFixture,
} from "./support/helpers.mts";

const packageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
const testHome = mkdtempSync(join(tmpdir(), "plansplease-cli-test-"));
after(() => removeFixture(testHome));

const execute = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: homeEnvironment(testHome),
  });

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
    ["list", "--unknown"],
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
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));
    outputs.push(typeof message === "string" ? message : Buffer.from(message).toString("utf8"));
  };

  assert.equal(await main(["--help"], stdout, () => undefined), 0);
  assert.equal(await main(["--version"], stdout, () => undefined), 0);
  assert.equal(outputs.length, 2);
  assert.equal(outputs[0], formatHelp());
  const versionOutput = outputs[1];
  assert.equal(versionOutput, `plansplease ${packageJson.version}\n`);
});

test("the CLI reports the previous data directory once on stderr", (t) => {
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

test("removed cloud commands fail as unknown commands without network or daemon work", async () => {
  const { runtimeDir, environment, cleanup } = await createLocalFixture("removed-cloud");
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.writeHead(500).end();
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const env = { ...environment, PLANSPLEASE_CLOUD_URL: origin };
    for (const args of [
      ["upload", "page.html"],
      ["upload", "--json", "page.html"],
      ["login", "--cloud-url", origin],
      ["logout"],
    ]) {
      const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env });
      assert.equal(result.status, 1, args.join(" "));
      assert.equal(result.stdout, "");
      if (args.includes("--json")) {
        assert.equal(JSON.parse(result.stderr).error.code, "UnknownCommandError");
      } else {
        assert.ok(result.stderr.startsWith(`Unknown command: ${args[0]}\n`), result.stderr);
      }
      assert.equal(spawnSync(process.execPath, [cli, "help", args[0] ?? ""], { env }).status, 1);
    }
    assert.deepEqual(requests, []);
    assert.equal(existsSync(join(runtimeDir, "daemon.json")), false);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
    await cleanup();
  }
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
