/**
 * 运行时读取主题颜色：供 xterm、Canvas 等只接受具体颜色值的 API 使用。
 * CSS/CodeMirror/SVG 优先直接引用 var(--color-vsc-*)。
 */

export function themeVar(token: string): string {
  return token.startsWith("--") ? `var(${token})` : `var(--color-vsc-${token})`;
}

export function readThemeColor(token: string): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return "";
  const variable = token.startsWith("--") ? token : `--color-vsc-${token}`;
  return getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
}

/** 将 themeVar(...) 解析为 Canvas/xterm 可接受的具体颜色；其他颜色原样返回。 */
export function resolveThemeColor(value: string): string {
  const match = /^var\((--[\w-]+)\)$/.exec(value.trim());
  if (!match) return value;
  return readThemeColor(match[1]) || value;
}
