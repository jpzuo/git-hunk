import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
const block = /:root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
const colors = new Map<string, string>();
for (const match of block.matchAll(/--color-vsc-([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
  colors.set(match[1], match[2].toLowerCase());
}

function luminance(hex: string): number {
  const channels = hex.match(/[0-9a-f]{2}/gi)!.map((part) => parseInt(part, 16) / 255);
  const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function expectPair(fg: string, bg: string, minimum = 4.5) {
  const foreground = colors.get(fg);
  const background = colors.get(bg);
  expect(foreground, `missing light token ${fg}`).toBeTruthy();
  expect(background, `missing light token ${bg}`).toBeTruthy();
  expect(contrast(foreground!, background!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(minimum);
}

describe("亮色暖纸柔光色板", () => {
  it("解析到完整的亮色色板", () => {
    expect(colors.get("canvas")).toBe("#e9e1d2");
    expect(colors.get("editor")).toBe("#faf5ec");
    expect(colors.get("fg")).toBe("#39322a");
    expect(colors.size).toBeGreaterThan(60);
  });

  it("不使用纯白、纯黑背景或正文，也不用纯白/纯黑半透明叠加", () => {
    expect(block).not.toMatch(/#ffffff\b|#000000\b/i);
    expect(block).not.toMatch(/rgba?\(\s*255\s*,\s*255\s*,\s*255\b/i);
    expect(block).not.toMatch(/rgba?\(\s*0\s*,\s*0\s*,\s*0\b/i);
    for (const [token, value] of colors) {
      expect(value, token).not.toBe("#ffffff");
      expect(value, token).not.toBe("#000000");
    }
  });

  it("亮色关键正文与控件配对满足 WCAG AA", () => {
    for (const surface of ["canvas", "sidebar", "editor", "elevated", "inset"]) {
      expectPair("fg", surface);
      expectPair("fg-muted", surface);
    }
    for (const surface of ["canvas", "sidebar", "editor", "elevated"]) expectPair("fg-dim", surface);
    expectPair("fg-bright", "selection");
    expectPair("fg-on-accent", "accent");
    expectPair("fg-on-danger", "danger");
    expectPair("accent-fg", "accent-soft");
    expectPair("success-fg", "success-soft");
    expectPair("warning-fg", "warning-soft");
    expectPair("find-fg", "find-bg");
    expectPair("find-active-fg", "find-active-bg");
    expectPair("link", "editor");
    for (const token of ["git-added", "git-modified", "git-deleted", "git-conflict", "danger-fg"]) {
      expectPair(token, "editor");
    }
    for (const token of ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "chart-6", "chart-7"]) {
      expectPair(token, "editor", 3);
    }
  });
});
