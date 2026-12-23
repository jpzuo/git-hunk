/**
 * Token 样式映射：所有代码视图共用的唯一实现。
 *
 * Shiki 以双主题输出 token：同一套 token 同时带亮色（暖纸柔光）与深色
 * （Dark+）两套颜色，主题切换只依赖 CSS 变量，不再重新分词。
 *
 * `fontStyle` 与 VS Code 的 TextMate 语义一致：
 * 1 = italic，2 = bold，4 = underline。只读视图（CodeLine）、文档编辑器与
 * 合并编辑器都必须通过这里生成样式，禁止各自再写一份位运算。
 */
import type { CSSProperties } from "react";

/** index.css 中按根主题选择 `--shiki-light` / `--shiki-dark` 的 class。 */
export const SHIKI_TOKEN_CLASS = "shiki-token";

export interface TokenStyleInput {
  /** 亮色主题（gruvbox-light-soft + 暖纸柔色替换）下的颜色。 */
  lightColor?: string;
  /** 深色主题（dark-plus）下的颜色。 */
  darkColor?: string;
  /** 旧版单主题字段，仅兼容历史调用方与测试；新 token 不再写入。 */
  color?: string;
  fontStyle?: number;
}

export interface TokenFontStyle {
  italic: boolean;
  bold: boolean;
  underline: boolean;
}

export type TokenReactStyle = CSSProperties & {
  "--shiki-light"?: string;
  "--shiki-dark"?: string;
};

export function tokenFontStyle(fontStyle: number | undefined): TokenFontStyle {
  const flags = fontStyle ?? 0;
  return {
    italic: Boolean(flags & 1),
    bold: Boolean(flags & 2),
    underline: Boolean(flags & 4),
  };
}

export function tokenHasColor(token: TokenStyleInput): boolean {
  return Boolean(token.lightColor || token.darkColor || token.color);
}

/**
 * 两套主题颜色必须成对输出：只传入单色（旧数据或异常 token）时另一套沿用
 * 同一颜色，保证 `--shiki-light` / `--shiki-dark` 都能解析。
 */
function resolveTokenColors(token: TokenStyleInput): { light?: string; dark?: string } {
  const light = token.lightColor ?? token.darkColor ?? token.color;
  const dark = token.darkColor ?? token.lightColor ?? token.color;
  return { light, dark };
}

/**
 * CodeMirror 装饰使用的内联样式字符串，与 CodeLine 的 React 样式一一对应。
 * 颜色只写入 CSS 自定义属性，由 `.shiki-token` 按当前主题取色；无需着色
 * （也没有字体样式）时返回 null，避免给每个 token 都挂空 style。
 */
export function tokenInlineStyle(token: TokenStyleInput): string | null {
  const { italic, bold, underline } = tokenFontStyle(token.fontStyle);
  const { light, dark } = resolveTokenColors(token);
  if (!light && !dark && !italic && !bold && !underline) return null;
  const declarations: string[] = [];
  if (light || dark) {
    declarations.push(`--shiki-light:${light ?? dark}`, `--shiki-dark:${dark ?? light}`);
  }
  declarations.push(
    `font-style:${italic ? "italic" : "normal"}`,
    `font-weight:${bold ? "bold" : "normal"}`,
    `text-decoration:${underline ? "underline" : "none"}`,
  );
  return declarations.join(";");
}

/**
 * CodeLine 使用的 React 内联样式：同样只写主题变量，不写死 `color`。
 * 调用方需要在有颜色的 token 上附加 `SHIKI_TOKEN_CLASS`。
 */
export function tokenReactStyle(token: TokenStyleInput): TokenReactStyle | null {
  const { italic, bold, underline } = tokenFontStyle(token.fontStyle);
  const { light, dark } = resolveTokenColors(token);
  if (!light && !dark && !italic && !bold && !underline) return null;
  const style: TokenReactStyle = {};
  if (light || dark) {
    style["--shiki-light"] = light ?? dark;
    style["--shiki-dark"] = dark ?? light;
  }
  if (italic) style.fontStyle = "italic";
  if (bold) style.fontWeight = "bold";
  if (underline) style.textDecoration = "underline";
  return style;
}
