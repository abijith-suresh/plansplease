import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { harness } from "../apps/cli/test/harness.mts";

test("manage local snapshots in Chromium", async (t) => {
  const cli = harness(t);
  cli.file("alpha.html", "first");
  cli.file("zulu.html", "second");
  const alpha = await cli.json("publish", "alpha.html");
  await cli.ok("publish", "zulu.html");
  const { url } = await cli.json("ui");
  const { origin } = new URL(url);

  // CI runs the browser in a container.
  const endpoint = process.env.PW_TEST_CONNECT_WS_ENDPOINT;
  const browser = await (endpoint ? chromium.connect(endpoint) : chromium.launch());
  t.after(() => browser.close());
  const context = await browser.newContext({ colorScheme: "light" });
  const page = await context.newPage();
  context.setDefaultTimeout(5000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const errors = [];
  context.on("request", (request) => {
    if (new URL(request.url()).origin !== origin) errors.push(request.url());
  });
  context.on("weberror", (event) => errors.push(event.error().message));
  context.on("console", (message) => {
    if (message.type() !== "error") return;
    // Replaying a consumed link must return 401.
    if (message.location().url === `${origin}/api/session` && message.text().includes("401"))
      return;
    errors.push(`${message.location().url} ${message.text()}`);
  });
  await context.exposeFunction("reportViolation", (directive) => errors.push(directive));
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) =>
      window.reportViolation(event.violatedDirective)
    );
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const links = page.getByRole("table").getByRole("link");
  const focused = (link) => link.evaluate((element) => element === document.activeElement);
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

  await page.goto(url);
  await links.last().waitFor();
  assert.equal(page.url(), `${origin}/`);
  assert.deepEqual(await links.allTextContents(), ["Zulu", "Alpha"]);
  assert.deepEqual(await context.cookies(), []);
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  const light = await background();
  assert(await fits());
  await page.getByRole("link", { name: "Skip to content" }).press("Enter");
  await page.waitForURL("**/#main");
  await page.reload();
  await page.getByRole("link", { name: "Alpha" }).waitFor();
  await button("Name").click();
  assert.deepEqual(await links.allTextContents(), ["Alpha", "Zulu"]);
  await links.first().press("ArrowDown");
  assert(await focused(links.last()));
  await links.last().press("ArrowUp");
  assert(await focused(links.first()));
  await page.keyboard.press("c");
  await page.getByText(/Link to .*Alpha.* copied/).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), alpha.url);
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Alpha").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(await focused(links.first()));
  await button("Delete Alpha").click();
  await button("Delete local snapshot").click();
  await page.getByRole("link", { name: "Alpha" }).waitFor({ state: "detached" });
  assert(await focused(links));
  assert.equal((await cli.json("list")).total, 1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  assert.notEqual(await background(), light);
  assert(await fits());
  await button("Open menu").click();
  await button("Settings").click();
  await page.getByRole("switch", { name: "Size cap" }).click();
  const amount = page.getByRole("textbox", { name: "Size cap amount" });
  await amount.waitFor();
  assert.equal((await cli.json("config")).capBytes, null, "A limit starts only after Save");
  await cli.json("config", "set", "storage-cap", "1025MiB");
  await page.reload();
  await button("Open menu").click();
  await button("Settings").click();
  await page.waitForFunction(() => document.querySelector("input")?.value === "1025");
  await amount.fill("0");
  await page.getByText("Enter a size above 0.").waitFor();
  assert(await button("Save").isDisabled());
  assert(await fits());
  await amount.fill("2");
  await amount.press("Enter");
  await page.getByText("Size cap set to 2 MiB.").waitFor();
  assert.equal((await cli.json("config")).capBytes, 2 * 1024 ** 2);

  await page.reload();
  await links.waitFor();
  assert.deepEqual(await links.allTextContents(), ["Zulu"]);
  const invalid = await context.newPage();
  await invalid.goto(url);
  assert.match(await invalid.getByRole("alert").textContent(), /expired or was already used/);
  await invalid.close();
  assert.deepEqual(errors, []);

  await cli.ok("stop");
  await button("Refresh").click();
  await page.getByText("plansplease stopped.", { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  // Refresh requests both the list and status from the stopped daemon.
  assert(errors.length <= 2, errors.join("\n"));
  for (const error of errors)
    assert.match(error, /\/api\/(list|status) .*net::ERR_CONNECTION_REFUSED/);
});
