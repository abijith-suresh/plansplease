import assert from "node:assert/strict";
import { existsSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createLocalFixture } from "./support/helpers.mts";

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
    for (const badName of ["", "  ", 42, "line\u2028separator"]) {
      const response = await fetch(`http://127.0.0.1:${port}/__plansplease/publish`, {
        method: "POST",
        headers: { "x-plansplease-secret": secret, "content-type": "application/json" },
        body: JSON.stringify({ sourcePath, name: badName }),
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
