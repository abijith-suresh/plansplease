import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type AtRule, parse, type Root } from "postcss";

const stylesheet = parse(readFileSync(new URL("../tokens.css", import.meta.url), "utf8"));
const systemDark = stylesheet.nodes.find(
  (node) =>
    node.type === "atrule" &&
    node.name === "media" &&
    node.params === "(prefers-color-scheme: dark)"
);
assert.ok(systemDark?.type === "atrule", "Missing dark color scheme media query");

function themeDeclarations(container: Root | AtRule, selector: string) {
  const rule = container.nodes?.find((node) => node.type === "rule" && node.selector === selector);
  assert.ok(rule?.type === "rule", `Missing theme rule ${selector}`);
  const declarations = new Map<string, string>();
  rule.walkDecls(({ prop, value }) => {
    declarations.set(prop, value);
  });
  return declarations;
}

const light = themeDeclarations(stylesheet, ":root");
const dark = themeDeclarations(systemDark, ':root:not([data-theme="light"])');
const explicitDark = themeDeclarations(stylesheet, '[data-theme="dark"]');

test("system and explicit dark use the same tokens and native color scheme", () => {
  assert.equal(light.get("color-scheme"), "light");
  assert.equal(dark.get("color-scheme"), "dark");
  assert.deepEqual(explicitDark, dark);
});

// https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html
function luminance(hex: string) {
  const rgb = Number.parseInt(hex.slice(1), 16);
  const linear = (channel: number) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const red = linear(rgb >> 16);
  const green = linear((rgb >> 8) & 0xff);
  const blue = linear(rgb & 0xff);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

const statuses = ["danger", "success", "warning"];
const backgrounds = ["bg", "surface", "surface-raised", "selected"];

for (const [name, declarations] of [
  ["light", light],
  ["dark", dark],
] as const) {
  test(`${name} theme meets WCAG contrast thresholds`, () => {
    function color(token: string) {
      const property = `--pp-${token}`;
      const value = declarations.get(property);
      assert.ok(value && /^#[\da-f]{6}$/i.test(value), `${property} must be a six-digit hex color`);
      return luminance(value);
    }

    function assertContrast(foreground: string, background: string, minimum: number) {
      const first = color(foreground);
      const second = color(background);
      const ratio = (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
      assert.ok(
        ratio >= minimum,
        `--pp-${foreground} on --pp-${background}: ${ratio.toFixed(2)}:1 < ${minimum}:1`
      );
    }

    const textColors = ["text", "text-muted", ...statuses.map((status) => `${status}-text`)];
    for (const background of backgrounds) {
      for (const textColor of textColors) {
        assertContrast(textColor, background, 4.5);
      }
    }

    assertContrast("on-accent", "accent", 4.5);
    assertContrast("on-accent", "accent-hover", 4.5);
    for (const status of statuses) {
      assertContrast(`${status}-text`, `${status}-subtle`, 4.5);
      assertContrast(`on-${status}`, `${status}-solid`, 4.5);
    }

    assertContrast("focus-ring", "bg", 3);
    assertContrast("focus-ring", "surface", 3);
  });
}
