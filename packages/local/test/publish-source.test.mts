import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { preparePublishSource } from "../dist/publish-source.js";
import { withTempDirectory } from "./support/helpers.mts";

test("preparation rejects a child directory replaced while collecting entries", (t) =>
  withTempDirectory("plansplease-changing-folder-", async (root) => {
    const assets = join(root, "assets");
    await fs.mkdir(assets);
    await fs.writeFile(join(root, "index.html"), "<h1>Page</h1>");
    await fs.writeFile(join(assets, "style.css"), "h1{color:red}");
    const originalRead = fs.readdir;
    const mock = t.mock.method(
      fs,
      "readdir",
      async (path: Parameters<typeof fs.readdir>[0], options: unknown) => {
        if (String(path) === assets) {
          await fs.rename(assets, join(root, "previous-assets"));
          await fs.mkdir(assets);
          await fs.writeFile(join(assets, "style.css"), "h1{color:blue}");
        }
        return originalRead(path, options as { withFileTypes: true });
      }
    );
    syncBuiltinESMExports();
    try {
      await assert.rejects(preparePublishSource(root), /changed during preparation/);
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
  }));

test("preparation counts a folder's manifest toward the snapshot limit and cleanup removes its temporary bundle", () =>
  withTempDirectory("plansplease-bounded-folder-", async (root) => {
    // The page alone fits within 10 MiB; the encoded manifest pushes it over.
    await fs.writeFile(join(root, "index.html"), Buffer.alloc(10 * 1024 * 1024 - 8, 0x61));
    await assert.rejects(preparePublishSource(root), { name: "SourceFileTooLargeError" });
    await fs.writeFile(join(root, "index.html"), "<h1>Page</h1>");
    const prepared = await preparePublishSource(root);
    assert.ok((await fs.stat(prepared.sourcePath)).isFile());
    await prepared.cleanup();
    await assert.rejects(fs.stat(prepared.sourcePath), { code: "ENOENT" });
  }));
