import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { resolveAppDataPaths } from "@plansplease/core";
import * as daemon from "../dist/index.js";
import {
  daemonEntryPath as entry,
  descriptorAt,
  freePort,
  isTaggedError,
  occupyPort,
  runEffect,
  withTempDirectory,
} from "./support/helpers.mts";

test("public configuration fixes 4777, while test injection is explicit and contained", () =>
  withTempDirectory("plansplease-daemon-config-", (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const publicConfig = daemon.resolveDaemonConfig(
      { appDataDir },
      { PLANSPLEASE_DAEMON_PORT: "4999", PLANSPLEASE_PORT: "4998" }
    );
    assert.equal(publicConfig.port, daemon.DAEMON_PORT);
    assert.equal(publicConfig.port, 4777);
    assert.equal(publicConfig.strictPort, false);
    assert.equal(publicConfig.testOnly, false);

    const testConfig = daemon.resolveDaemonConfigForTest({ appDataDir, port: 4997 });
    assert.equal(testConfig.port, 4997);
    assert.equal(testConfig.strictPort, true);
    assert.equal(testConfig.testOnly, true);
    assert.throws(
      () => daemon.resolveDaemonPaths({ appDataDir, runtimeDir: join(fixture, "outside") }),
      /contained below app-data/
    );
  }));

test("preserves default data and runtime paths when overrides are unset", () =>
  withTempDirectory("plansplease-daemon-default-paths-", (fixture) => {
    const home = join(fixture, "home");
    const env = {
      HOME: home,
      USERPROFILE: home,
      XDG_DATA_HOME: join(home, "xdg"),
      LOCALAPPDATA: join(home, "local"),
      PLANSPLEASE_PROFILE: "ignored-profile",
    };
    const expectedAppDataDir = resolveAppDataPaths({ env, homeDir: home }).appDataDir;
    const expectedRuntimeDir = join(expectedAppDataDir, "runtime");
    assert.equal(daemon.resolveAppDataDirectory(env), expectedAppDataDir);
    const config = daemon.resolveDaemonConfig({}, env);
    assert.equal(config.appDataDir, expectedAppDataDir);
    assert.equal(config.runtimeDir, expectedRuntimeDir);
    assert.equal(config.descriptorPath, join(expectedRuntimeDir, daemon.DAEMON_DESCRIPTOR_NAME));
    assert.equal(config.lockPath, join(expectedRuntimeDir, daemon.DAEMON_LOCK_NAME));
  }));

test("detached daemon environments contain plansplease settings and safe runtime plumbing", () => {
  const environment = daemon.resolveDaemonEnvironment(
    { appDataDir: "/tmp/plansplease-app-data", runtimeDir: "/tmp/plansplease-runtime", port: 4777 },
    "lifecycle-token",
    {
      NODE_ENV: "test",
      PLANSPLEASE_TEST_DAEMON_PUBLISH_PAUSE_MS: "250",
      NPM_TOKEN: "should-not-be-forwarded",
      NODE_OPTIONS: "--not-a-real-node-option",
      PATH: "/unrelated/path",
      HOME: "/home/test-user",
      USERPROFILE: "C:\\Users\\test-user",
      SystemRoot: "C:\\Windows",
    }
  );

  assert.deepEqual(environment, {
    PLANSPLEASE_APP_DATA_DIR: "/tmp/plansplease-app-data",
    PLANSPLEASE_RUNTIME_DIR: "/tmp/plansplease-runtime",
    PLANSPLEASE_DAEMON_STRICT_PORT: "false",
    PLANSPLEASE_DAEMON_LIFECYCLE_TOKEN: "lifecycle-token",
    PATH: "/unrelated/path",
    HOME: "/home/test-user",
    USERPROFILE: "C:\\Users\\test-user",
    SystemRoot: "C:\\Windows",
    NODE_ENV: "test",
    PLANSPLEASE_TEST_DAEMON_PORT: "4777",
    PLANSPLEASE_TEST_DAEMON_PUBLISH_PAUSE_MS: "250",
  });
});

test("a production fallback configuration does not inherit test-only port plumbing", () => {
  const environment = daemon.resolveDaemonEnvironment(
    {
      appDataDir: "/tmp/plansplease-app-data",
      runtimeDir: "/tmp/plansplease-runtime",
      port: daemon.DAEMON_PORT,
      strictPort: false,
      testOnly: false,
    },
    "lifecycle-token",
    { NODE_ENV: "production" }
  );

  assert.equal(environment["NODE_ENV"], undefined);
  assert.equal(environment["PLANSPLEASE_TEST_DAEMON_PORT"], undefined);
  assert.equal(environment["PLANSPLEASE_DAEMON_STRICT_PORT"], "false");
});

test("binds the next available port and publishes that port in every daemon response", () =>
  withTempDirectory("plansplease-daemon-port-fallback-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const preferredPort = await freePort();
    const owner = createServer((socket) => socket.end());
    await new Promise<void>((resolvePromise, rejectPromise) => {
      owner.once("error", rejectPromise);
      owner.listen(preferredPort, "127.0.0.1", () => resolvePromise());
    });
    const config = daemon.resolveDaemonConfigForTest({
      appDataDir,
      runtimeDir,
      port: preferredPort,
      strictPort: false,
    });

    try {
      const started = await runEffect(
        daemon.startDetachedDaemon(config, { daemonScriptPath: entry })
      );
      assert.equal(started.reused, false);
      assert.ok(started.descriptor.port > preferredPort);
      const onDisk = descriptorAt(runtimeDir);
      assert.ok(onDisk);
      assert.equal(onDisk.port, started.descriptor.port);
      assert.equal("profile" in onDisk, false);

      const response = await fetch(
        `http://${started.descriptor.host}:${started.descriptor.port}${daemon.DAEMON_STATUS_PATH}`,
        { headers: { "x-plansplease-secret": started.descriptor.secret } }
      );
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        state: "running",
        packageVersion: started.descriptor.packageVersion,
        pid: started.descriptor.pid,
        host: started.descriptor.host,
        port: started.descriptor.port,
        startedAt: started.descriptor.startedAt,
      });

      const inspected = await runEffect(daemon.inspectDaemon(config));
      assert.equal(inspected.state, "running");
      if (inspected.state === "running") {
        assert.equal(inspected.status.port, started.descriptor.port);
      }
    } finally {
      await runEffect(daemon.stopDaemon(config)).catch(() => undefined);
      await new Promise<void>((resolvePromise, rejectPromise) =>
        owner.close((cause) => (cause === undefined ? resolvePromise() : rejectPromise(cause)))
      );
    }
  }));

test("reports an exhausted production fallback range as a typed port error", () =>
  withTempDirectory("plansplease-daemon-port-exhausted-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const occupied: Server[] = [];

    try {
      for (let offset = 0; offset <= daemon.DAEMON_PORT_FALLBACK_ATTEMPTS; offset += 1) {
        const server = await occupyPort(daemon.DAEMON_PORT + offset);
        if (server !== undefined) {
          occupied.push(server);
        }
      }

      const config = daemon.resolveDaemonConfig({ appDataDir, runtimeDir });
      await assert.rejects(
        runEffect(daemon.startDetachedDaemon(config, { daemonScriptPath: entry })),
        (error) =>
          isTaggedError(error, "DaemonPortInUseError") &&
          error["port"] === daemon.DAEMON_PORT &&
          /No available port was found/.test(error.message)
      );
    } finally {
      await Promise.all(
        occupied.map(
          (server) =>
            new Promise<void>((resolvePromise, rejectPromise) =>
              server.close((cause) =>
                cause === undefined ? resolvePromise() : rejectPromise(cause)
              )
            )
        )
      );
    }
  }));

test("startDetachedDaemon refuses missing or mismatched packageVersion and reuses matching version", () =>
  withTempDirectory("plansplease-daemon-version-check-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    mkdirSync(appDataDir, { recursive: true, mode: 0o700 });
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const secret = "private-descriptor-secret-that-is-long-enough";
    let reportedStatusVersion: string | undefined;
    let port = 0;

    const server = createHttpServer((req, res) => {
      if (
        req.url === daemon.DAEMON_STATUS_PATH &&
        req.headers[daemon.DAEMON_SECRET_HEADER] === secret
      ) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(
          JSON.stringify({
            state: "running",
            ...(reportedStatusVersion === undefined
              ? {}
              : { packageVersion: reportedStatusVersion }),
            pid: process.pid,
            host: "127.0.0.1",
            port,
            startedAt: 1,
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address !== null && typeof address !== "string");
    port = address.port;

    try {
      const writeDescriptor = (packageVersion?: string) => {
        writeFileSync(
          join(runtimeDir, daemon.DAEMON_DESCRIPTOR_NAME),
          JSON.stringify({
            version: daemon.DAEMON_DESCRIPTOR_VERSION,
            ...(packageVersion === undefined ? {} : { packageVersion }),
            pid: process.pid,
            host: "127.0.0.1",
            port,
            secret,
            startedAt: 1,
          }),
          { encoding: "utf8", mode: 0o600 }
        );
      };

      const config = daemon.resolveDaemonConfigForTest({ appDataDir, runtimeDir, port });
      writeDescriptor();
      reportedStatusVersion = undefined;
      await assert.rejects(
        runEffect(daemon.startDetachedDaemon(config, { daemonScriptPath: entry })),
        (error) =>
          isTaggedError(error, "DaemonRequestError") &&
          error.message.includes("unknown version") &&
          error.message.includes("plansplease stop")
      );

      // Missing status version must fail even when descriptor has the runtime version.
      writeDescriptor("source");
      reportedStatusVersion = undefined;
      await assert.rejects(
        runEffect(daemon.startDetachedDaemon(config, { daemonScriptPath: entry })),
        (error) =>
          isTaggedError(error, "DaemonRequestError") &&
          error.message.includes("unknown version") &&
          error.message.includes("plansplease stop")
      );

      writeDescriptor("0.1.6");
      reportedStatusVersion = "0.1.6";
      await assert.rejects(
        runEffect(daemon.startDetachedDaemon(config, { daemonScriptPath: entry })),
        (error) =>
          isTaggedError(error, "DaemonRequestError") &&
          error.message.includes("0.1.6") &&
          error.message.includes("Run plansplease stop before starting")
      );

      // Matching version in both descriptor and status is reused.
      writeDescriptor("source");
      reportedStatusVersion = "source";
      const reused = await runEffect(
        daemon.startDetachedDaemon(config, { daemonScriptPath: entry })
      );
      assert.equal(reused.reused, true);
      assert.equal(reused.descriptor.packageVersion, "source");

      // A pre-upgrade descriptor containing profile: "default" remains compatible
      // and reports the plain stop guidance on version mismatch.
      writeFileSync(
        join(runtimeDir, daemon.DAEMON_DESCRIPTOR_NAME),
        JSON.stringify({
          version: daemon.DAEMON_DESCRIPTOR_VERSION,
          packageVersion: "0.1.6",
          pid: process.pid,
          profile: "default",
          host: "127.0.0.1",
          port,
          secret,
          startedAt: 1,
        }),
        { encoding: "utf8", mode: 0o600 }
      );
      reportedStatusVersion = "0.1.6";
      const inspected = await runEffect(daemon.inspectDaemon(config));
      assert.equal(inspected.state, "running");
      await assert.rejects(
        runEffect(daemon.startDetachedDaemon(config, { daemonScriptPath: entry })),
        (error) =>
          isTaggedError(error, "DaemonRequestError") &&
          error.message.includes("Run plansplease stop before starting") &&
          !/profile/i.test(error.message)
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));
