import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "postcss";

const read = (path: string) => parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const tokens = read("../tokens.css");
const base = read("../index.css");

const rootDeclarations = new Map<string, string>();
tokens.walkRules(":root", (rule) => {
  if (rule.parent?.type !== "root") return;
  rule.walkDecls(({ prop, value }) => {
    rootDeclarations.set(prop, value);
  });
});

const milliseconds = (token: string) => {
  const value = rootDeclarations.get(token);
  assert.ok(value && /^\d+ms$/.test(value), `${token} must be a millisecond duration`);
  return Number.parseInt(value, 10);
};

test("durations stay short and ordered", () => {
  const order = ["fast", "normal", "slow", "emphasis"].map((step) =>
    milliseconds(`--pp-duration-${step}`)
  );
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b)
  );
  assert.ok(
    order.every((duration) => duration > 0 && duration <= 500),
    "motion stays under 500ms"
  );
});

test("motion tokens are eased and theme-independent", () => {
  for (const ease of ["standard", "emphasized", "exit"]) {
    assert.match(rootDeclarations.get(`--pp-ease-${ease}`) ?? "", /^cubic-bezier\(/);
  }
  tokens.walkAtRules("media", (rule) => {
    rule.walkDecls(/^--pp-(duration|ease)-/, ({ prop }) => {
      assert.fail(`${prop} must not change with the color scheme`);
    });
  });
});

test("spring easing starts at 0, settles at 1 and overshoots modestly", () => {
  const value = rootDeclarations.get("--pp-ease-spring") ?? "";
  assert.ok(value.startsWith("linear("), "--pp-ease-spring uses linear()");
  const stops = value
    .slice("linear(".length, -1)
    .split(",")
    .map((stop) => Number.parseFloat(stop));
  assert.ok(stops.every(Number.isFinite));
  assert.equal(stops[0], 0);
  assert.equal(stops.at(-1), 1);
  const peak = Math.max(...stops);
  assert.ok(peak > 1 && peak <= 1.1, `overshoot ${peak} stays within 10%`);
});

test("reduced motion zeroes every duration token", () => {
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

test("every elevation step has a dark theme value", () => {
  const darkShadows = new Set<string>();
  tokens.walkRules('[data-theme="dark"]', (rule) => {
    rule.walkDecls(/^--pp-shadow-/, ({ prop }) => {
      darkShadows.add(prop);
    });
  });
  for (const token of rootDeclarations.keys()) {
    if (token.startsWith("--pp-shadow-")) assert.ok(darkShadows.has(token), token);
  }
});
