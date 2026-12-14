import assert from "node:assert/strict";
import { test } from "node:test";
import { documentationUrl } from "../src/lib/docs-url.ts";

test("marketing guide links resolve to the configured docs base", () => {
  assert.equal(documentationUrl(), "https://plansplease-docs-staging.up.railway.app/");
  assert.equal(
    documentationUrl("guides/cli", "https://docs.example.com/manual/"),
    "https://docs.example.com/manual/guides/cli/"
  );
  assert.throws(() => documentationUrl("", "javascript:alert(1)"));
  assert.throws(() => documentationUrl("", "https://docs.example.com/a//b"));
  assert.throws(() => documentationUrl("../private", "https://docs.example.com"));
});
