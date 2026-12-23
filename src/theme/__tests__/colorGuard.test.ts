import { describe, expect, it } from "vitest";

const modules = import.meta.glob("../../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const violations: string[] = [];

for (const [file, source] of Object.entries(modules)) {
  const path = file.replace(/^\/src\//, "").replace(/^(\.\.\/)+/, "").replace(/^src\//, "");
  if (path.includes("__tests__/") || /\.test\./.test(path) || path.endsWith(".d.ts")) continue;
  // 语法主题本身是一张色表，允许在 highlight 模块内保存双主题 token 色值。
  if (path.startsWith("highlight/")) continue;
  const checks: Array<[string, RegExp]> = [
    ["raw hex color", /#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b/g],
    ["raw rgb color", /\brgba?\(\s*\d/g],
    [
      "raw white/black utility",
      /(?:^|[^a-zA-Z0-9_-])(?:(?:[a-z-]+:)+)?(?:bg|text|border|ring|from|to|via|shadow|fill|stroke|placeholder|accent|decoration|outline|divide)-(?:white|black)(?:\/|(?![a-zA-Z0-9_-]))/g,
    ],
  ];
  for (const [label, pattern] of checks) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const line = source.slice(0, match.index).split("\n").length;
      violations.push(`${path}:${line} ${label}: ${match[0].trim()}`);
    }
  }
}

describe("主题色守卫", () => {
  it("UI 组件不得重新引入裸色或白色/黑色透明叠层", () => {
    expect(violations).toEqual([]);
  });
});
