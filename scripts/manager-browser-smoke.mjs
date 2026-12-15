import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeMacosSystemPath } from "@plansplease/core";
import { Effect } from "effect";
import { chromium } from "playwright";
import { npmPackFilename } from "./npm-pack-result.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = mkdtempSync(join(tmpdir(), "plansplease-manager-browser-"));
const prefix = join(fixture, "installed CLI é");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const shell = process.platform === "win32";
const quote = (value) => (shell ? `"${value}"` : value);
const command = (exe, args, options = {}) => {
  const result = spawnSync(exe, args.map(quote), {
    cwd: root,
    encoding: "utf8",
    shell,
    ...options,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const port = await new Promise((resolvePort, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(() => resolvePort(address.port));
  });
});
const home = join(fixture, "home");
mkdirSync(home, { mode: 0o700 });
const data = normalizeMacosSystemPath(join(fixture, "data"));
const environment = {
  ...process.env,
  NODE_ENV: "test",
  PLANSPLEASE_TEST_DAEMON_PORT: String(port),
  PLANSPLEASE_APP_DATA_DIR: data,
  PLANSPLEASE_RUNTIME_DIR: join(data, "runtime"),
  PLANSPLEASE_DAEMON_STRICT_PORT: "false",
  HOME: home,
  USERPROFILE: home,
  XDG_DATA_HOME: join(home, "data"),
  LOCALAPPDATA: join(home, "local"),
};
let execute;
let browser;
try {
  const tarball = process.env.PLANSPLEASE_TEST_VERIFIED_CLI
    ? undefined
    : (process.env.TARBALL ??
      join(
        fixture,
        npmPackFilename(
          JSON.parse(
            command(npm, [
              "pack",
              "--workspace",
              "@abijith-suresh/plansplease",
              "--ignore-scripts",
              "--pack-destination",
              fixture,
              "--json",
            ])
          )
        )
      ));
  if (!process.env.PLANSPLEASE_TEST_VERIFIED_CLI)
    command(npm, ["install", "--global", "--prefix", prefix, "--ignore-scripts", tarball]);
  const installed =
    process.env.PLANSPLEASE_TEST_VERIFIED_CLI ??
    join(
      prefix,
      process.platform === "win32" ? "node_modules" : "lib/node_modules",
      "@abijith-suresh/plansplease/dist/index.js"
    );
  execute = (...args) =>
    JSON.parse(
      command(process.execPath, [installed, ...args, "--json"], { cwd: fixture, env: environment })
    );
  // Seed an expired snapshot while no daemon exists, then verify startup cleanup removes it.
  // Expiry is off by default, so turn it on in the settings file first.
  const expiredId = "expired" + "0".repeat(14);
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const settingsPath = join(data, "settings.json");
  const settings = () => JSON.parse(readFileSync(settingsPath, "utf8"));
  writeFileSync(settingsPath, '{"expiryDays": 30}');
  const { openStorage, openDocumentFileStore, createDocumentPublicationCoordinator } = await import(
    pathToFileURL(join(root, "packages/storage/dist/index.js")).href
  );
  const metadata = Effect.runSync(openStorage(join(data, "metadata.sqlite")));
  const files = Effect.runSync(
    openDocumentFileStore({
      documentsDir: join(data, "documents"),
      stagingDir: join(data, "staging"),
    })
  );
  try {
    const oldSource = join(fixture, "expired.html");
    writeFileSync(oldSource, "<h1>Expired copy</h1>");
    await Effect.runPromise(
      createDocumentPublicationCoordinator({
        metadataStore: metadata,
        documentFileStore: files,
        now: () => 1,
        generateId: () => expiredId,
      }).publish(oldSource)
    );
  } finally {
    await files.close();
    metadata.close();
  }
  const launch = execute("ui");
  const running = execute("status");
  assert.equal(running.state, "running");
  const relaunch = execute("ui");
  assert.equal(relaunch.origin, launch.origin);
  assert.equal(execute("status").pid, running.pid, "same daemon owns both listeners");
  assert.notEqual(new URL(launch.origin).port, String(port));
  const source = join(fixture, "hostile.html");
  writeFileSync(
    source,
    `<!doctype html><h1>Artifact origin</h1><script>fetch(${JSON.stringify(launch.origin + "/api/status")},{method:"POST",headers:{"Content-Type":"application/json"},body:"{}",credentials:"include"}).then(()=>document.body.dataset.managerAccess="allowed").catch(()=>document.body.dataset.managerAccess="blocked")</script>`
  );
  const extraSource = join(fixture, "extra.html");
  writeFileSync(extraSource, "<!doctype html><h1>Extra snapshot</h1>");
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  const captureDir = process.env.PLANSPLEASE_BROWSER_ARTIFACT_DIR;
  let releaseSession;
  const sessionGate = new Promise((resolve) => {
    releaseSession = resolve;
  });
  if (captureDir) {
    mkdirSync(captureDir, { recursive: true });
    await page.route(`${launch.origin}/api/session`, async (route) => {
      await sessionGate;
      await route.continue();
    });
  }
  const sessionResponse = page.waitForResponse(
    (response) => response.url() === `${launch.origin}/api/session` && response.status() === 200
  );
  await page.goto(launch.url);
  if (captureDir) {
    await page.getByRole("heading", { name: "Connecting…" }).waitFor();
    await page.screenshot({ path: join(captureDir, "loading.png") });
    releaseSession();
  }
  const { token } = await (await sessionResponse).json();
  await page.getByRole("heading", { name: /^Snapshots\b/ }).waitFor();
  assert.equal(page.url(), launch.origin + "/", "fragment is removed before requests");
  assert.deepEqual(await context.cookies(launch.origin), []);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.equal(await page.getByText("Profile and session", { exact: true }).count(), 0);
  assert.equal(await page.getByRole("combobox").count(), 0);
  assert.equal(await page.locator('input[type="file"]').count(), 0);
  assert.equal(await page.getByRole("heading", { name: "Import HTML" }).count(), 0);
  assert.equal(await page.getByText("Local manager").count(), 0);
  assert.ok(await page.getByRole("link", { name: "plansplease", exact: true }).isVisible());
  // Storage limits live in Settings, not on the main screen.
  assert.equal(await page.locator(".meter").count(), 0);
  assert.equal(await page.getByText(/expire/i).count(), 0);
  assert.equal(await page.getByText(/GiB|quota/).count(), 0);
  await page.getByRole("heading", { name: "No snapshots yet", exact: true }).waitFor();
  await page.getByText("plansplease publish ./report.html", { exact: true }).waitFor();
  assert.equal(
    (
      await fetch(`${launch.origin}/api/import`, {
        method: "POST",
        headers: {
          Origin: launch.origin,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      })
    ).status,
    404
  );
  const published = execute("publish", source);
  const extra = execute("publish", extraSource);
  const named = execute("publish", "--name", "Zeta review", extraSource);
  assert.equal(published.name, "Hostile");
  assert.equal(extra.name, "Extra");
  assert.equal(named.name, "Zeta review");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("link", { name: "Hostile", exact: true }).waitFor();
  await page.getByText(published.id, { exact: true }).waitFor();
  await page.getByRole("link", { name: "Zeta review", exact: true }).waitFor();
  const rowNames = () =>
    page
      .locator("tbody .snapshot-link")
      .evaluateAll((links) => links.map((link) => link.textContent));
  const sortState = (column) =>
    page.getByRole("columnheader", { name: column }).getAttribute("aria-sort");
  // Newest first by default; the sort survives a refresh within the session.
  assert.equal(await sortState("Created"), "descending");
  assert.equal(await sortState("Name"), "none");
  assert.deepEqual(await rowNames(), ["Zeta review", "Extra", "Hostile"]);
  await page.getByRole("button", { name: "Name", exact: true }).click();
  assert.equal(await sortState("Name"), "ascending");
  assert.equal(await sortState("Created"), "none");
  assert.deepEqual(await rowNames(), ["Extra", "Hostile", "Zeta review"]);
  await page.getByRole("button", { name: "Name", exact: true }).click();
  assert.equal(await sortState("Name"), "descending");
  assert.deepEqual(await rowNames(), ["Zeta review", "Hostile", "Extra"]);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector("[aria-busy='true']"));
  assert.equal(await sortState("Name"), "descending");
  await page.getByRole("button", { name: "Created", exact: true }).click();
  assert.equal(await sortState("Created"), "descending");
  await page.getByRole("button", { name: "Created", exact: true }).click();
  assert.equal(await sortState("Created"), "ascending");
  assert.deepEqual(await rowNames(), ["Hostile", "Extra", "Zeta review"]);
  // Rows are keyboard reachable: arrows move between rows and C copies the focused row's link.
  await page.getByRole("link", { name: "Hostile", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Extra");
  await page.keyboard.press("c");
  await page.getByRole("status").filter({ hasText: "Link to “Extra” copied." }).waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    `http://127.0.0.1:${port}/${extra.id}`
  );
  await page.getByRole("button", { name: "Delete Zeta review", exact: true }).click();
  await page.getByRole("dialog").getByText("Zeta review", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Keep snapshot", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  // Cancelling returns keyboard focus to the control that opened the dialog.
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Delete Zeta review"
  );
  await page.getByRole("button", { name: "Delete Zeta review", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Delete Zeta review"
  );
  if (process.env.PLANSPLEASE_TASTE_INSPECTOR) {
    const inspectorLaunch = execute("ui");
    const inspection = spawnSync(
      process.execPath,
      [
        process.env.PLANSPLEASE_TASTE_INSPECTOR,
        inspectorLaunch.url,
        "--app",
        "--out",
        join(process.env.PLANSPLEASE_BROWSER_ARTIFACT_DIR, "taste-inspection"),
      ],
      { cwd: root, encoding: "utf8", timeout: 120000 }
    );
    writeFileSync(
      join(process.env.PLANSPLEASE_BROWSER_ARTIFACT_DIR, "taste-inspector.log"),
      `${inspection.stdout}\n${inspection.stderr}\nexit=${inspection.status}\n`
    );
  }
  const nativeSecret = JSON.parse(readFileSync(join(data, "runtime/daemon.json"), "utf8")).secret;
  const nativeWithBrowserSession = await fetch(`http://127.0.0.1:${port}/__plansplease/manager`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(nativeWithBrowserSession.status, 401);
  const browserWithNativeSecret = await fetch(`${launch.origin}/api/status`, {
    method: "POST",
    headers: {
      Origin: launch.origin,
      Authorization: `Bearer ${nativeSecret}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  assert.equal(browserWithNativeSecret.status, 401);
  assert.equal(
    execute("list").snapshots.some((row) => row.id === expiredId),
    false,
    "expired snapshot is cleaned on daemon startup"
  );
  assert.equal(await page.getByRole("button", { name: /^(Pin|Unpin)\b/ }).count(), 0);
  assert.equal(await page.getByText(/Pinned/).count(), 0);
  const snapshotRow = execute("list").snapshots.find((row) => row.id === published.id);
  assert.ok(snapshotRow);
  assert.equal(snapshotRow.expiresAt, snapshotRow.lastAccessedAt + 30 * 86400000);
  await page.getByRole("button", { name: "Copy link to Hostile", exact: true }).click();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    `http://127.0.0.1:${port}/${published.id}`
  );
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Hostile", exact: true }).click();
  const popup = await popupPromise;
  await popup.locator('body[data-manager-access="blocked"]').waitFor();
  assert.equal(new URL(popup.url()).port, String(port));
  await popup.close();
  if (captureDir) {
    await page.keyboard.press("Tab");
    await page.screenshot({ path: join(captureDir, "keyboard-focus.png") });
  }
  const artifacts = process.env.PLANSPLEASE_BROWSER_ARTIFACT_DIR;
  if (artifacts) {
    mkdirSync(artifacts, { recursive: true });
    await page.screenshot({ path: join(artifacts, "manager-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    const targetSizes = await page
      .locator(".row-actions button, .row-actions a")
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
    assert.ok(
      targetSizes.every((height) => height >= 44),
      `mobile actions too short: ${targetSizes}`
    );
    await page.screenshot({ path: join(artifacts, "manager-mobile.png"), fullPage: true });
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "mobile page must not overflow horizontally"
    );
  }
  if (artifacts) {
    for (const [width, height] of [
      [1440, 900],
      [1280, 800],
      [768, 1024],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(async () => {
        await document.fonts.ready;
        window.scrollTo(0, 0);
      });
      await page.waitForFunction(() => scrollY === 0);
      assert.ok(await page.getByRole("link", { name: "plansplease", exact: true }).isVisible());
      await page.screenshot({ path: join(artifacts, `inventory-${width}-viewport.png`) });
      await page.screenshot({
        path: join(artifacts, `inventory-${width}-full.png`),
        fullPage: true,
      });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.screenshot({ path: join(artifacts, "inventory-desktop-scrolled.png") });
  }
  // Settings: usage and the two optional limits, reachable from the sidebar.
  const shoot = async (name, scheme, width, height) => {
    if (!artifacts) return;
    // Let notices leave so screenshots show the page itself.
    await page.waitForFunction(() => !document.querySelector(".toast"), null, { timeout: 15000 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height });
    await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo(0, 0);
      // Let colour transitions finish after the scheme change.
      await Promise.all(document.getAnimations().map((animation) => animation.finished));
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await page.screenshot({ path: join(artifacts, `${name}-${scheme}-${width}.png`) });
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `${name} must not overflow horizontally at ${width}px`
    );
  };
  for (const scheme of ["light", "dark"])
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
    ])
      await shoot("snapshots", scheme, width, height);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Settings", exact: true }).getAttribute("aria-current"),
    "page"
  );
  const capSwitch = page.getByRole("switch", { name: "Size cap" });
  const expirySwitch = page.getByRole("switch", { name: "Delete unopened snapshots" });
  await page.getByText("3 snapshots", { exact: true }).waitFor();
  assert.equal(await capSwitch.getAttribute("aria-checked"), "false");
  assert.equal(await expirySwitch.getAttribute("aria-checked"), "true");
  assert.equal(await page.locator(".meter").count(), 0, "no meter without a cap");
  await capSwitch.click();
  await page.getByRole("status").filter({ hasText: "Size cap set to 1 GiB." }).waitFor();
  assert.deepEqual(settings(), { capBytes: 1024 ** 3, expiryDays: 30 });
  await page.getByText(/ of 1\sGiB$/).waitFor();
  await page.getByRole("textbox", { name: "Size cap amount" }).fill("2");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Size cap set to 2 GiB." }).waitFor();
  assert.deepEqual(settings(), { capBytes: 2 * 1024 ** 3, expiryDays: 30 });
  await page.getByRole("button", { name: "Save", exact: true }).waitFor({ state: "detached" });
  // The days field validates before saving.
  await page.getByRole("textbox", { name: /After/ }).fill("0");
  assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), true);
  await page.getByText("Enter 1 to 3650 days.", { exact: true }).waitFor();
  await page.getByRole("textbox", { name: /After/ }).fill("14");
  await page.keyboard.press("Enter");
  await page.getByRole("status").filter({ hasText: "14 days" }).waitFor();
  assert.deepEqual(settings(), { capBytes: 2 * 1024 ** 3, expiryDays: 14 });
  for (const scheme of ["light", "dark"])
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
    ])
      await shoot("settings", scheme, width, height);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
  // Switches work from the keyboard; turning both off restores the defaults.
  await expirySwitch.focus();
  await page.keyboard.press("Space");
  await page.getByRole("status").filter({ hasText: "stay until you delete them" }).waitFor();
  await capSwitch.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("status").filter({ hasText: "Size cap off." }).waitFor();
  assert.deepEqual(settings(), {});
  assert.equal(await page.locator(".meter").count(), 0);
  assert.equal(execute("usage").capBytes, null);
  assert.equal(execute("list").snapshots[0].expiresAt, null);
  if (artifacts) await shoot("settings-off", "light", 1280, 800);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: /^Snapshots\b/ }).click();
  await page.getByRole("link", { name: "Extra", exact: true }).waitFor();
  await page.getByRole("button", { name: "Delete Extra", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  if (artifacts) {
    await page.screenshot({ path: join(artifacts, "delete-dialog.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(artifacts, "delete-dialog-mobile.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await page.getByRole("button", { name: "Delete local snapshot", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Local snapshot deleted" }).waitFor();
  await page.getByRole("link", { name: "Extra", exact: true }).waitFor({ state: "detached" });
  // Focus moved to the neighbouring row, not lost with the deleted row.
  await page.waitForFunction(() => document.activeElement?.textContent === "Zeta review");
  assert.equal(execute("usage").documentCount, 2);
  const second = await context.newPage();
  await second.goto(launch.url);
  await second.getByRole("alert").filter({ hasText: "one-use launch link" }).waitFor();
  if (artifacts)
    await second.screenshot({ path: join(artifacts, "session-error.png"), fullPage: true });
  await second.goto(execute("ui").url);
  await second.getByRole("link", { name: "Hostile", exact: true }).waitFor();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await second.getByRole("button", { name: "Refresh", exact: true }).click();
  await second.getByRole("link", { name: "Hostile", exact: true }).waitFor();
  assert.equal(await second.getByRole("alert").count(), 0);
  await second.close();
  await page.getByRole("status").filter({ hasText: "Signed out" }).waitFor();
  assert.equal(
    (
      await fetch(`${launch.origin}/api/usage`, {
        method: "POST",
        headers: {
          Origin: launch.origin,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      })
    ).status,
    401
  );
  await page.goto(execute("ui").url);
  await page.getByRole("button", { name: "Stop daemon & previews", exact: true }).waitFor();
  await page.getByRole("button", { name: "Stop daemon & previews", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop daemon", exact: true }).click();
  await page.getByRole("heading", { name: "Manager and previews stopped", exact: true }).waitFor();
  assert.deepEqual(execute("status"), { state: "stopped" });
  await assert.rejects(fetch(launch.origin, { signal: AbortSignal.timeout(1000) }));
  await assert.rejects(
    fetch(`http://127.0.0.1:${port}/${published.id}`, { signal: AbortSignal.timeout(1000) })
  );
  assert.deepEqual(failures, []);
  await context.close();
  process.stdout.write(
    "Installed manager browser smoke passed: session isolation, names, sorting, keyboard rows, list/open/copy/delete toasts, hostile preview boundary, mobile layout, logout, and both-listener shutdown.\n"
  );
} finally {
  await browser?.close();
  try {
    execute?.("stop");
  } catch {}
  rmSync(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
