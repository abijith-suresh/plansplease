import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { documentationUrl } from "../src/lib/docs-url.ts";
import { normalizeBasePath, readSiteOrigin, resolveSitePaths } from "../src/lib/public-site-url.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const assertSiteBasics = (html) => {
  assert.match(html, /<header\b/);
  assert.ok(
    /<nav[^>]*aria-label="Main navigation"/.test(html),
    "the main navigation should have its accessible label"
  );
  assert.ok(
    html.includes('<main id="main-content" tabindex="-1"'),
    "the skip-link target should be programmatically focusable"
  );
  assert.match(html, /<footer\b/);
  const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)];
  assert.equal(headings.length, 1, "each page has one primary heading");
  assert.ok(headings[0][1].replace(/<[^>]*>/g, "").trim(), "the heading has text");

  const skipLinks = [
    ...html.matchAll(/<a class="skip-link" href="#main-content"[^>]*>([^<]*)<\/a>/g),
  ];
  assert.equal(skipLinks.length, 1, "one skip link targets the main content");
  assert.ok(skipLinks[0][1].trim(), "the skip link has an accessible name");
  assert.equal(html.includes("astro-island"), false, "the static site should not emit islands");
};

const assertStylesheetAndInternalLinks = (html, output, expectedBase) => {
  const origin = readSiteOrigin(process.env.PUBLIC_SITE_URL);
  const socialImage = `${origin}${expectedBase}/social-preview.png?v=2`;
  assert.ok(html.includes(`property="og:image" content="${socialImage}"`));
  assert.ok(html.includes(`name="twitter:image" content="${socialImage}"`));
  assert.ok(html.includes(`rel="canonical" href="${origin}${expectedBase}/"`));
  for (const filename of ["favicon.svg", "favicon.ico", "apple-touch-icon.png"]) {
    assert.ok(html.includes(`href="${expectedBase}/${filename}?v=2"`));
    assert.ok(existsSync(resolve(output, filename)));
  }
  assert.ok(existsSync(resolve(output, "social-preview.png")));
  const stylesheetHrefs = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(
    ([, href]) => href
  );
  assert.ok(stylesheetHrefs.length > 0, "the homepage should link its stylesheet");

  const assetDirectory = resolve(output, "_astro");
  const cssFiles = readdirSync(assetDirectory).filter((file) => file.endsWith(".css"));
  assert.ok(cssFiles.length > 0, "the build should emit stylesheet assets");
  const expectedStylesheetPrefix = `${expectedBase}/_astro/`;
  for (const href of stylesheetHrefs) {
    assert.ok(
      href.startsWith(expectedStylesheetPrefix),
      "the stylesheet should not lose its deployment prefix"
    );
    assert.ok(
      existsSync(resolve(assetDirectory, href.slice(expectedStylesheetPrefix.length))),
      "the stylesheet linked by the homepage should exist"
    );
  }

  assert.equal(
    html.includes("fonts.googleapis.com") || html.includes("fonts.gstatic.com"),
    false,
    "the site should not load fonts from an external CDN"
  );
  const woff2Files = readdirSync(assetDirectory).filter((file) => file.endsWith(".woff2"));
  assert.ok(woff2Files.length > 0, "the build should emit self-hosted woff2 font files");
  const css = cssFiles
    .map((file) => readFileSync(resolve(assetDirectory, file), "utf8"))
    .join("\n");
  assert.ok(css.includes("--pp-bg"), "the site stylesheet should include Blueprint tokens");
  assert.ok(
    css.includes("Onest") && css.includes("JetBrains Mono"),
    "the build should include self-hosted fonts"
  );
  assert.equal(
    css.includes("--night") || css.includes("--mint"),
    false,
    "legacy palette tokens must be removed"
  );

  const expectedHomeHref = expectedBase || "/";
  const wordmarkMarker = `<a class="brand" href="${expectedHomeHref}" aria-label="plansplease home"`;
  assert.ok(
    html.includes(wordmarkMarker),
    "the home link should exactly use the configured deployment prefix"
  );
};

const htmlFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return htmlFiles(path);
    return entry.name.endsWith(".html") ? [path] : [];
  });

const assertPages = (output, expectedBase) => {
  for (const directory of ["features", "cli", "about", "docs", "faq", "privacy"]) {
    assert.ok(
      existsSync(resolve(output, directory, "index.html")),
      `${directory}/index.html should exist after a build`
    );
  }
  const origin = readSiteOrigin(process.env.PUBLIC_SITE_URL);
  for (const file of htmlFiles(output)) {
    const route = relative(output, file).replace(/\\/g, "/");
    const html = readFileSync(file, "utf8");
    assertSiteBasics(html);
    if (route === "cli/index.html" || route === "docs/index.html") {
      const guide = documentationUrl(route.startsWith("cli/") ? "guides/cli" : "");
      assert.ok(html.includes(`<a class="page-action" href="${guide}"`), `guide link on ${route}`);
    }
    assert.match(html, /<title>[^<]+<\/title>/, `${route} has a title`);
    assert.doesNotMatch(
      html,
      /class="[^"]*\b(?:eyebrow|hero-badge|doc-kicker|pricing-label|footer-status)\b/,
      `${route}: headings carry their own meaning without eyebrow labels`
    );
    const current = new URL(`${expectedBase}/${route}`, origin);
    for (const [, target] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const url = new URL(target.replace(/&amp;/g, "&"), current);
      if (url.origin !== origin) continue;
      assert.ok(url.pathname.startsWith(`${expectedBase}/`), `${target} keeps the base path`);
      const path = resolve(output, decodeURIComponent(url.pathname.slice(expectedBase.length + 1)));
      assert.ok(
        existsSync(join(path, "index.html")) || existsSync(path),
        `missing ${target} linked from ${route}`
      );
    }
  }
};

const assertHomepage = (output, expectedBase) => {
  const homepage = resolve(output, "index.html");
  assert.ok(existsSync(homepage), `${output}/index.html should exist after a build`);
  const html = readFileSync(homepage, "utf8");
  assert.ok(
    html.includes(`href="${documentationUrl("guides/install-cli")}"`),
    "the install action links to the install guide"
  );
  assertStylesheetAndInternalLinks(html, output, expectedBase);
  assertPages(output, expectedBase);
};

test("built marketing site emits the project homepage and all marketing pages", () => {
  const output = resolve(root, "dist");
  const expectedBase = normalizeBasePath(process.env.BASE_PATH);
  assertHomepage(output, expectedBase);
});

test("base-path normalization prefixes exact internal asset and home-link output", () => {
  assert.equal(normalizeBasePath(undefined), "");
  assert.equal(normalizeBasePath(""), "");
  assert.equal(normalizeBasePath("///"), "");
  assert.equal(normalizeBasePath("//plansplease///"), "/plansplease");

  const rootPaths = resolveSitePaths("/");
  assert.equal(rootPaths.assetBase, "/");
  assert.equal(rootPaths.homeHref, "/");
  assert.equal(rootPaths.pageHref("faq"), "/faq/");

  const prefixedPaths = resolveSitePaths(normalizeBasePath("//plansplease///"));
  assert.equal(prefixedPaths.assetBase, "/plansplease/");
  assert.equal(prefixedPaths.homeHref, "/plansplease");
  assert.equal(prefixedPaths.pageHref("faq"), "/plansplease/faq/");
});

test("site canonical origin supports custom deployments and rejects unsafe metadata URLs", () => {
  assert.equal(readSiteOrigin("https://product.example.com/"), "https://product.example.com");
  assert.equal(readSiteOrigin("http://127.0.0.1:4321"), "http://127.0.0.1:4321");
  for (const value of [
    "javascript:alert(1)",
    "http://product.example.com",
    "https://user:secret@product.example.com",
    "https://product.example.com/private",
    "https://product.example.com/?x=1",
    "https://product.example.com/#x",
  ])
    assert.throws(() => readSiteOrigin(value), undefined, value);
});
