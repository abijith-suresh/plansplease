import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWorkspacePage } from "../src/pages.ts";

describe("cloud workspace page", () => {
  const user = {
    id: "user-1",
    email: "ada@example.test",
    name: "Ada Lovelace",
    image: null,
    emailVerified: true,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
  };

  it("renders list, view and delete actions without browser upload controls", () => {
    const emptyHtml = renderWorkspacePage(user, { documents: [], usedBytes: 0 });
    assert.match(emptyHtml, /Your documents \(0\)/);
    assert.match(emptyHtml, /Storage quota/);
    assert.match(emptyHtml, /0 B of 500 MB/);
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
    assert.match(listHtml, /Your documents \(1\)/);
    assert.match(listHtml, /&lt;Report&gt;/);
    assert.match(listHtml, /href="\/d\/doc-123\/"/);
    assert.match(listHtml, /action="\/documents\/doc-123\/delete"/);
    assert.doesNotMatch(listHtml, /action="\/documents"/);
    assert.doesNotMatch(listHtml, /type="file"/);
  });
});
