import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as daemon from "../dist/index.js";
import {
  daemonEntryPath as entry,
  descriptorAt,
  freePort,
  isTaggedError,
  runEffect,
  startChild,
  stopChild,
  waitFor,
  waitForExit,
  waitForReady,
  withTempDirectory,
} from "./support/helpers.mts";

test("a detached child failure is observed and the starter releases its lifecycle lock", () =>
  withTempDirectory("plansplease-daemon-start-failure-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const config = daemon.resolveDaemonConfigForTest({
      appDataDir,
      runtimeDir,
      port: await freePort(),
    });

    await assert.rejects(
      runEffect(
        daemon.startDetachedDaemon(config, {
          daemonScriptPath: join(fixture, "missing-daemon-entry.js"),
        })
      ),
      (error) =>
        isTaggedError(error, "DaemonRequestError") && /failed before readiness/.test(error.message)
    );
    assert.equal(existsSync(join(runtimeDir, daemon.DAEMON_LOCK_NAME)), false);
  }));

test("startup failure diagnostics include stderr written before child close", () =>
  withTempDirectory("plansplease-daemon-startup-diagnostics-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const failedEntry = join(fixture, "failed-daemon-entry.mjs");
    const marker = "startup-diagnostic-marker";
    const diagnostics = `${"x".repeat(128 * 1024)}${marker}`;
    writeFileSync(
      failedEntry,
      `process.stderr.write(${JSON.stringify(diagnostics)}, () => { process.exitCode = 1; });`,
      { encoding: "utf8", mode: 0o700 }
    );
    const config = daemon.resolveDaemonConfigForTest({
      appDataDir,
      runtimeDir,
      port: await freePort(),
    });

    await assert.rejects(
      runEffect(daemon.startDetachedDaemon(config, { daemonScriptPath: failedEntry })),
      (error) => isTaggedError(error, "DaemonRequestError") && error.message.includes(marker)
    );
    assert.equal(existsSync(join(runtimeDir, daemon.DAEMON_LOCK_NAME)), false);
  }));

test("a stale protected malformed lifecycle lock is recovered only after its conservative lease", () =>
  withTempDirectory("plansplease-daemon-lock-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const lockPath = join(runtimeDir, daemon.DAEMON_LOCK_NAME);
    writeFileSync(lockPath, "not json", { encoding: "utf8", mode: 0o600 });
    const staleTime = new Date(
      Date.now() - daemon.DAEMON_STARTUP_LEASE_MS - daemon.DAEMON_STARTUP_GRACE_MS - 1_000
    );
    utimesSync(lockPath, staleTime, staleTime);
    const child = startChild(appDataDir, runtimeDir, port);

    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      assert.equal(descriptor.port, port);
      assert.equal(descriptor.host, "127.0.0.1");
    } finally {
      await stopChild(child);
    }
  }));

test("reclaims an old well-formed lock whose local owner is dead", () =>
  withTempDirectory("plansplease-daemon-dead-lock-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const owner = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await waitForExit(owner);
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const lockPath = join(runtimeDir, daemon.DAEMON_LOCK_NAME);
    const staleTimestamp =
      Date.now() - daemon.DAEMON_STARTUP_LEASE_MS - daemon.DAEMON_STARTUP_GRACE_MS - 1_000;
    writeFileSync(
      lockPath,
      JSON.stringify({
        version: 1,
        pid: owner.pid,
        host: hostname(),
        token: "dead-lock-token-that-is-long-enough-to-validate",
        acquiredAt: staleTimestamp,
      }),
      { encoding: "utf8", mode: 0o600 }
    );
    const staleTime = new Date(staleTimestamp);
    utimesSync(lockPath, staleTime, staleTime);
    const child = startChild(appDataDir, runtimeDir, port);

    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      assert.equal(descriptor.port, port);
    } finally {
      await stopChild(child);
    }
  }));

test("does not reclaim an old well-formed lock whose local owner is alive", () =>
  withTempDirectory("plansplease-daemon-live-lock-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const lockPath = join(runtimeDir, daemon.DAEMON_LOCK_NAME);
    writeFileSync(
      lockPath,
      JSON.stringify({
        version: 1,
        pid: process.pid,
        host: hostname(),
        token: "live-lock-token-that-is-long-enough-to-validate",
        acquiredAt:
          Date.now() - daemon.DAEMON_STARTUP_LEASE_MS - daemon.DAEMON_STARTUP_GRACE_MS - 1_000,
      }),
      { encoding: "utf8", mode: 0o600 }
    );
    const staleTime = new Date(
      Date.now() - daemon.DAEMON_STARTUP_LEASE_MS - daemon.DAEMON_STARTUP_GRACE_MS - 1_000
    );
    utimesSync(lockPath, staleTime, staleTime);
    const child = startChild(appDataDir, runtimeDir, port);

    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
      assert.equal(descriptorAt(runtimeDir), undefined);
      assert.equal(JSON.parse(readFileSync(lockPath, "utf8")).pid, process.pid);
    } finally {
      await stopChild(child);
    }
  }));

test("status and stop surface corrupt and insecure descriptors as typed errors", () =>
  withTempDirectory("plansplease-daemon-descriptor-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const config = daemon.resolveDaemonConfigForTest({
      appDataDir,
      runtimeDir,
      port: await freePort(),
    });
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const descriptorPath = join(runtimeDir, daemon.DAEMON_DESCRIPTOR_NAME);

    writeFileSync(descriptorPath, "{not-json", { encoding: "utf8", mode: 0o600 });
    await assert.rejects(runEffect(daemon.inspectDaemon(config)), (error) =>
      isTaggedError(error, "DaemonDescriptorError")
    );
    await assert.rejects(runEffect(daemon.stopDaemon(config)), (error) =>
      isTaggedError(error, "DaemonDescriptorError")
    );

    if (process.platform !== "win32") {
      writeFileSync(
        descriptorPath,
        JSON.stringify({
          version: 1,
          pid: process.pid,
          host: "127.0.0.1",
          port: config.port,
          secret: "private-descriptor-secret-that-is-long-enough",
          startedAt: Date.now(),
        }),
        { encoding: "utf8", mode: 0o600 }
      );
      chmodSync(descriptorPath, 0o644);
      await assert.rejects(runEffect(daemon.inspectDaemon(config)), (error) =>
        isTaggedError(error, "DaemonDescriptorError")
      );
      await assert.rejects(runEffect(daemon.stopDaemon(config)), (error) =>
        isTaggedError(error, "DaemonDescriptorError")
      );
    }
  }));

test("lifecycle and status reject a descriptor endpoint mismatch with a typed error", () =>
  withTempDirectory("plansplease-daemon-endpoint-mismatch-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const config = daemon.resolveDaemonConfig({ appDataDir, runtimeDir });
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(runtimeDir, daemon.DAEMON_DESCRIPTOR_NAME),
      JSON.stringify({
        version: 1,
        pid: process.pid,
        host: "localhost",
        port: 4776,
        secret: "private-descriptor-secret-that-is-long-enough",
        startedAt: Date.now(),
      }),
      { encoding: "utf8", mode: 0o600 }
    );

    for (const operation of [
      () => runEffect(daemon.inspectDaemon(config)),
      () => runEffect(daemon.startDetachedDaemon(config, { daemonScriptPath: entry })),
      () => runEffect(daemon.stopDaemon(config)),
      () => runEffect(daemon.restartDaemon(config, { daemonScriptPath: entry })),
    ]) {
      await assert.rejects(
        operation(),
        (error) =>
          isTaggedError(error, "DaemonDescriptorEndpointMismatchError") &&
          error.descriptorHost === "localhost" &&
          error.descriptorPort === 4776 &&
          error.configHost === "127.0.0.1" &&
          error.configPort === 4777
      );
    }
  }));

test("the daemon is a private, graceful process with POSIX ownership checks", () =>
  withTempDirectory("plansplease-daemon-process-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    const child = startChild(appDataDir, runtimeDir, port);

    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      assert.equal(descriptor.host, "127.0.0.1");
      assert.equal(descriptor.port, port);
      assert.equal(typeof descriptor.secret, "string");
      if (process.platform !== "win32") {
        assert.equal(statSync(appDataDir).mode & 0o077, 0);
        assert.equal(statSync(runtimeDir).mode & 0o077, 0);
        assert.equal(statSync(join(runtimeDir, "daemon.json")).mode & 0o077, 0);
        const getuid = process.getuid;
        assert.ok(getuid);
        assert.equal(statSync(join(runtimeDir, "daemon.json")).uid, getuid());
      }

      await waitForReady(port, descriptor.secret);
      const root = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(root.status, 200);
      assert.match(await root.text(), /plansplease daemon running/);

      const unauthorized = await fetch(`http://127.0.0.1:${port}/__plansplease/ready`);
      assert.equal(unauthorized.status, 401);
      const ready = await fetch(`http://127.0.0.1:${port}/__plansplease/ready`, {
        headers: { "x-plansplease-secret": descriptor.secret },
      });
      assert.equal(ready.status, 200);
      const readyPayload = (await ready.json()) as Readonly<{ readonly ready?: unknown }>;
      assert.equal(readyPayload.ready, true);

      child.kill("SIGTERM");
      const exit = await waitForExit(child);
      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);
      await waitFor(() => (descriptorAt(runtimeDir) === undefined ? true : undefined));
    } finally {
      await stopChild(child);
    }
  }));

test("SIGTERM during post-ready startup grace shuts down gracefully with code 0", () =>
  withTempDirectory("plansplease-daemon-startup-sigterm-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const port = await freePort();
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const lockPath = join(runtimeDir, daemon.DAEMON_LOCK_NAME);
    const token = "startup-sigterm-token-0123456789abcdef";
    writeFileSync(
      lockPath,
      JSON.stringify({
        version: 1,
        pid: process.pid,
        host: hostname(),
        token,
        acquiredAt: Date.now(),
      }),
      { encoding: "utf8", mode: 0o600 }
    );
    const child = startChild(appDataDir, runtimeDir, port, {
      PLANSPLEASE_DAEMON_LIFECYCLE_TOKEN: token,
    });

    try {
      const descriptor = await waitFor(() => descriptorAt(runtimeDir));
      await waitForReady(port, descriptor.secret);
      const startedShutdownAt = Date.now();
      child.kill("SIGTERM");
      const exit = await waitForExit(child);
      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);
      assert.ok(Date.now() - startedShutdownAt < daemon.DAEMON_STARTUP_GRACE_MS);
      await waitFor(() => (descriptorAt(runtimeDir) === undefined ? true : undefined));
      assert.equal(existsSync(lockPath), false);
    } finally {
      await stopChild(child);
    }
  }));

test("concurrent starts, stops, and restarts share one lifecycle lock", () =>
  withTempDirectory("plansplease-daemon-stress-", async (fixture) => {
    const appDataDir = join(fixture, "app-data");
    const runtimeDir = join(appDataDir, "runtime");
    const config = daemon.resolveDaemonConfigForTest({
      appDataDir,
      runtimeDir,
      port: await freePort(),
    });
    const options = { daemonScriptPath: entry };

    try {
      const starts = await Promise.all(
        Array.from({ length: 20 }, () => runEffect(daemon.startDetachedDaemon(config, options)))
      );
      assert.equal(starts.filter((result) => result.reused === false).length, 1);
      assert.equal(new Set(starts.map((result) => result.descriptor.pid)).size, 1);

      const stops = await Promise.all(
        Array.from({ length: 20 }, () => runEffect(daemon.stopDaemon(config)))
      );
      assert.ok(stops.every((result) => result.state === "stopped"));
      assert.equal(descriptorAt(runtimeDir), undefined);

      const restarts = await Promise.all(
        Array.from({ length: 20 }, () => runEffect(daemon.restartDaemon(config, options)))
      );
      assert.ok(restarts.every((result) => result.state === "running"));
      assert.ok(descriptorAt(runtimeDir));
    } finally {
      await runEffect(daemon.stopDaemon(config)).catch(() => undefined);
    }
  }));
