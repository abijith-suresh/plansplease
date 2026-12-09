import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "postcss";

const tokens = parse(readFileSync(new URL("../tokens.css", import.meta.url), "utf8"));
const base = parse(readFileSync(new URL("../index.css", import.meta.url), "utf8"));

const rootDeclarations = new Map<string, string>();
tokens.walkRules(":root", (rule) => {
  if (rule.parent?.type !== "root") return;
  rule.walkDecls(({ prop, value }) => {
    rootDeclarations.set(prop, value);
  });
});

test("motion tokens are theme-independent and stay within short, eased ranges", () => {
  const durations = [...rootDeclarations].filter(([prop]) => prop.startsWith("--pp-duration-"));
  assert.ok(durations.length > 0);
  for (const [prop, value] of durations) {
    const milliseconds = Number(/^(\d+)ms$/.exec(value)?.[1]);
    assert.ok(milliseconds > 0 && milliseconds <= 300, `${prop} is ${value}`);
  }
  for (const ease of ["standard", "emphasized", "exit"]) {
    assert.match(rootDeclarations.get(`--pp-ease-${ease}`) ?? "", /^cubic-bezier\(/);
  }
  tokens.walkAtRules("media", (rule) => {
    rule.walkDecls(/^--pp-(duration|ease)-/, ({ prop }) => {
      assert.fail(`${prop} must not change with the color scheme`);
    });
  });
});

test("reduced motion removes every duration token", () => {
  const reduced = new Map<string, string>();
  base.walkAtRules("media", (rule) => {
    if (!rule.params.includes("prefers-reduced-motion: reduce")) return;
    rule.walkDecls(({ prop, value }) => {
      reduced.set(prop, value);
    });
  });
  for (const [prop] of rootDeclarations) {
    if (prop.startsWith("--pp-duration-")) assert.equal(reduced.get(prop), "0ms", prop);
  }
});
