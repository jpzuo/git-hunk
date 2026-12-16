/**
 * Token 样式映射：所有代码视图共用的唯一实现。
 *
 * Shiki 返回的 `fontStyle` 与 VS Code 的 TextMate 语义一致：
 * 1 = italic，2 = bold，4 = underline。只读视图（CodeLine）、文档编辑器与
 * 合并编辑器都必须通过这里生成样式，禁止各自再写一份位运算。
 */

export interface TokenStyleInput {
  color?: string;
  fontStyle?: number;
}

export interface TokenFontStyle {
  italic: boolean;
  bold: boolean;
  underline: boolean;
}

export function tokenFontStyle(fontStyle: number | undefined): TokenFontStyle {
  const flags = fontStyle ?? 0;
  return {
    italic: Boolean(flags & 1),
    bold: Boolean(flags & 2),
    underline: Boolean(flags & 4),
  };
}

/**
 * CodeMirror 装饰使用的内联样式字符串，与 CodeLine 的 React 样式一一对应。
 * 无需着色时返回 null，避免给每个 token 都挂空 style。
 */
export function tokenInlineStyle(token: TokenStyleInput): string | null {
  const { italic, bold, underline } = tokenFontStyle(token.fontStyle);
  if (!token.color && !italic && !bold && !underline) return null;
  return [
    `color:${token.color ?? "inherit"}`,
    `font-style:${italic ? "italic" : "normal"}`,
    `font-weight:${bold ? "bold" : "normal"}`,
    `text-decoration:${underline ? "underline" : "none"}`,
  ].join(";");
}
