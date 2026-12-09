import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "postgres";
import { APP_CSS, CLOUD_CSS, getFontAsset } from "../src/assets.ts";
import { loadCloudAppConfig } from "../src/config.ts";
import {
  renderCliAuthorizationPage,
  renderErrorPage,
  renderMcpConsentPage,
  renderSignInPage,
  renderWorkspacePage,
} from "../src/pages.ts";
import { createApp } from "../src/server.ts";

describe("cloud Blueprint pages and assets", () => {
  const user = {
    id: "user-1",
    email: "ada@example.test",
    name: "Ada Lovelace",
    image: null,
    emailVerified: true,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
  };

  it("renders the sidebar workspace with list, copy-link and delete actions but no upload controls", () => {
    const emptyHtml = renderWorkspacePage(user, { documents: [], usedBytes: 0 });
    assert.match(emptyHtml, /<aside class="sidebar">/);
    assert.match(emptyHtml, /aria-current="page"/);
    assert.match(emptyHtml, /0 documents/);
    assert.match(emptyHtml, /0 B of 500 MB used/);
    assert.match(emptyHtml, /<link rel="stylesheet" href="\/assets\/app\.css">/);
    assert.match(emptyHtml, /<meta name="color-scheme" content="light dark">/);
    assert.match(emptyHtml, /No documents yet/);
    assert.match(emptyHtml, /plansplease upload \.\/report\.html/);
    assert.doesNotMatch(emptyHtml, /<progress/);
    assert.doesNotMatch(emptyHtml, /action="\/documents"/);
    assert.doesNotMatch(emptyHtml, /type="file"/);
    assert.doesNotMatch(emptyHtml, /Upload a document/);

    const listHtml = renderWorkspacePage(user, {
      usedBytes: 2048,
      documents: [
        {
          id: "doc-123",
          userId: user.id,
          title: "<Report>",
          kind: "file",
          totalSizeBytes: 2048,
          mcpBundleSizeBytes: null,
          createdAt: new Date("2026-12-02T12:30:00Z"),
        },
      ],
    });
    assert.match(listHtml, /1 document</);
    assert.match(listHtml, /2\.0 KB of 500 MB used/);
    assert.match(listHtml, /<th scope="col" class="cell-name">Name<\/th>/);
    assert.match(listHtml, /<td class="cell-size">2\.0 KB<\/td>/);
    assert.match(listHtml, /<time datetime="2026-12-02T12:30:00\.000Z"[^>]*>Dec 2, 2026<\/time>/);
    assert.match(listHtml, /Ada Lovelace/);
    assert.match(listHtml, /ada@example\.test/);
    assert.match(listHtml, /action="\/auth\/sign-out"/);
    assert.match(listHtml, /&lt;Report&gt;/);
    assert.match(listHtml, /<span class="doc-id" translate="no">doc-123<\/span>/);
    assert.match(listHtml, /href="\/d\/doc-123\/"/);
    assert.match(listHtml, /aria-label="Copy link to &lt;Report&gt;"/);
    assert.match(listHtml, /action="\/documents\/doc-123\/delete"/);
    assert.match(listHtml, /aria-label="Delete &lt;Report&gt;"/);
    assert.match(listHtml, /<script src="\/assets\/workspace\.js" defer><\/script>/);
    assert.match(listHtml, /<dialog class="dialog" id="delete-dialog"/);
    assert.match(
      listHtml,
      /<form class="delete-form" method="post" action="\/documents\/doc-123\/delete" data-title="&lt;Report&gt;">/
    );
    assert.doesNotMatch(listHtml, /action="\/documents"/);
    assert.doesNotMatch(listHtml, /type="file"/);
  });

  it("renders sign-in, CLI authorization, MCP consent, and error pages with Blueprint shell", () => {
    const signInHtml = renderSignInPage({
      githubEnabled: true,
      emailAndPasswordEnabled: true,
      error: "Sign-in failed",
    });
    assert.match(signInHtml, /<link rel="stylesheet" href="\/assets\/app\.css">/);
    assert.match(signInHtml, /class="btn btn-primary[^"]*" href="\/auth\/github"/);
    assert.match(signInHtml, /rel="preload" href="\/assets\/fonts\/onest-latin-400-normal\.woff2"/);
    assert.match(signInHtml, /action="\/auth\/sign-in"/);
    assert.match(signInHtml, /action="\/auth\/sign-up"/);
    assert.match(signInHtml, /role="alert"/);

    const cliHtml = renderCliAuthorizationPage(user, "/cli/authorize?state=abc");
    assert.match(cliHtml, /Authorize this computer/);
    assert.match(cliHtml, /Ada Lovelace/);
    assert.match(cliHtml, /class="btn btn-primary[^"]*" type="submit">Authorize local CLI/);

    const mcpHtml = renderMcpConsentPage(
      "ada@example.test",
      "client_id=claude&scope=cloud%3Adocuments"
    );
    assert.match(mcpHtml, /Authorize cloud access/);
    assert.match(mcpHtml, /ada@example\.test/);
    assert.match(mcpHtml, /list, read, upload, and delete your cloud documents/);
    assert.match(mcpHtml, /name="decision" value="allow"/);

    const errorHtml = renderErrorPage({
      status: 404,
      title: "Page not found",
      message: "Nothing here.",
    });
    assert.match(errorHtml, /Error 404/);
    assert.match(errorHtml, /Page not found/);
    assert.match(errorHtml, /Nothing here\./);
  });

  it("serves Blueprint tokens, self-hosted fonts, and strict CSP without inline palette", () => {
    assert.doesNotMatch(CLOUD_CSS, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(CLOUD_CSS, /\brgba?\(/i);
    assert.match(APP_CSS, /--pp-bg:/);
    assert.match(APP_CSS, /--pp-accent:/);
    assert.match(APP_CSS, /font-family:\s*"Onest"/);
    assert.match(APP_CSS, /font-family:\s*"JetBrains Mono"/);
    assert.match(APP_CSS, /prefers-color-scheme:\s*dark/);
    assert.match(APP_CSS, /prefers-reduced-motion:\s*reduce/);
    assert.match(APP_CSS, /:focus-visible/);
    const defined = new Set([...APP_CSS.matchAll(/(--pp-[a-z0-9-]+):/g)].map((match) => match[1]));
    for (const [, name] of CLOUD_CSS.matchAll(/var\((--pp-[a-z0-9-]+)\)/g)) {
      assert.ok(defined.has(name), `${name} is a Blueprint token`);
    }

    const onest = getFontAsset("onest-latin-400-normal.woff2");
    const mono = getFontAsset("jetbrains-mono-latin-400-normal.woff2");
    assert.ok(onest && onest.subarray(0, 4).toString("ascii") === "wOF2");
    assert.ok(mono && mono.subarray(0, 4).toString("ascii") === "wOF2");
    assert.equal(getFontAsset("../tokens.css"), undefined);
  });

  it("serves static assets and styled error pages under strict CSP", async () => {
    const emptyRows = () => Promise.resolve([]);
    const stubSql = Object.assign(emptyRows, {
      unsafe: emptyRows,
      reserve: async () => stubSql,
      release: () => {},
      begin: async (cb: (tx: unknown) => Promise<unknown>) => cb(stubSql),
      options: { parsers: {}, serializers: {} },
    }) as unknown as Sql;
    const app = createApp(
      stubSql,
      loadCloudAppConfig({
        BETTER_AUTH_URL: "http://127.0.0.1:3001",
        ALLOW_EMAIL_PASSWORD: "true",
        GITHUB_CLIENT_ID: "test-id",
        GITHUB_CLIENT_SECRET: "test-secret",
      })
    );

    const cssRes = await app.request("/assets/app.css");
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get("content-type"), "text/css; charset=utf-8");

    const jsRes = await app.request("/assets/workspace.js");
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.headers.get("content-type"), "text/javascript; charset=utf-8");

    const fontRes = await app.request("/assets/fonts/onest-latin-400-normal.woff2");
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers.get("content-type"), "font/woff2");

    const missingFontRes = await app.request("/assets/fonts/missing.woff2");
    assert.equal(missingFontRes.status, 404);

    const signInRes = await app.request("/sign-in");
    assert.equal(signInRes.status, 200);
    const csp = signInRes.headers.get("content-security-policy") ?? "";
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /style-src 'self'/);
    assert.match(csp, /font-src 'self'/);
    assert.doesNotMatch(csp, /'unsafe-inline'/);

    const badCliRes = await app.request("/cli/authorize");
    assert.equal(badCliRes.status, 400);
    assert.match(badCliRes.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await badCliRes.text(), /Invalid CLI authorization request/);

    const badMcpRes = await app.request("/mcp/consent");
    assert.equal(badMcpRes.status, 400);
    assert.match(badMcpRes.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await badMcpRes.text(), /Invalid authorization request/);

    const notFoundRes = await app.request("/no-such-page", { headers: { accept: "text/html" } });
    assert.equal(notFoundRes.status, 404);
    assert.match(notFoundRes.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await notFoundRes.text(), /Page not found/);

    const apiNotFound = await app.request("/no-such-page");
    assert.equal(apiNotFound.status, 404);
    assert.equal(await apiNotFound.text(), "404 Not Found");
  });
});
