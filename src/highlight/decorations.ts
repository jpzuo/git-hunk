/**
 * 把 Shiki 的按行 token 转成 CodeMirror 装饰。
 *
 * 文档编辑器与合并编辑器共用这一份实现，保证同一份代码在两种编辑视图里
 * 颜色、字重、下划线完全一致。
 *
 * 装饰只携带 class：每种 token 样式在首次出现时生成一条样式表规则
 * （`.document-syntax-token.tok-N`），之后同一语言的几千个 token 共享同一个
 * mark 装饰器，不再为每个 token 分配内联 style 字符串和 attributes 对象。
 * 颜色写在 `--shiki-light` / `--shiki-dark` 两个自定义属性里，实际取色由
 * `shiki-token` 与 index.css 的根主题规则决定，切换主题无需重建装饰。
 */
import type { Text } from "@codemirror/state";
import { Decoration, type DecorationSet } from "@codemirror/view";
import type { LineTokens } from "./engine";
import { SHIKI_TOKEN_CLASS, tokenInlineStyle } from "./tokenStyle";

type Range = ReturnType<ReturnType<typeof Decoration.mark>["range"]>;

const classByStyle = new Map<string, string>();
const markByClass = new Map<string, ReturnType<typeof Decoration.mark>>();
let sheet: CSSStyleSheet | null = null;
let sheetFailed = false;

function markFor(style: string): ReturnType<typeof Decoration.mark> {
  let mark = markByClass.get(style);
  if (mark) return mark;
  const existing = classByStyle.get(style);
  let className = existing;
  if (!className) {
    className = `tok-${classByStyle.size}`;
    if (!sheet && !sheetFailed) {
      try {
        if (typeof document === "undefined") throw new Error("no document");
        const element = document.createElement("style");
        element.dataset.gitHunkSyntax = "";
        document.head.append(element);
        sheet = element.sheet;
      } catch {
        sheetFailed = true;
      }
    }
    if (sheet) {
      try {
        sheet.insertRule(`.document-syntax-token.${className}{${style}}`, sheet.cssRules.length);
        classByStyle.set(style, className);
      } catch {
        sheetFailed = true;
      }
    }
  }
  // Without a stylesheet (non-DOM environments) fall back to inline attributes.
  mark = sheet && className
    ? Decoration.mark({ class: `document-syntax-token ${className} ${SHIKI_TOKEN_CLASS}` })
    : Decoration.mark({ class: `document-syntax-token ${SHIKI_TOKEN_CLASS}`, attributes: { style } });
  markByClass.set(style, mark);
  return mark;
}

function pushLine(marks: Range[], doc: Text, lineNumber: number, line: LineTokens | undefined) {
  if (!line || lineNumber > doc.lines) return;
  const target = doc.line(lineNumber);
  let offset = target.from;
  for (const token of line) {
    const end = Math.min(offset + token.content.length, target.to);
    const style = tokenInlineStyle(token);
    if (end > offset && style) marks.push(markFor(style).range(offset, end));
    offset = end;
  }
}

/** Tokens indexed by line (array index = line number - 1). */
export function syntaxDecorations(tokens: LineTokens[] | null, doc: Text): DecorationSet {
  const marks: Range[] = [];
  tokens?.forEach((line, index) => pushLine(marks, doc, index + 1, line));
  return Decoration.set(marks, true);
}

/** Only the lines in `[fromLine, toLine]` are decorated; tokens may be sparse. */
export function rangeSyntaxDecorations(
  tokensByLine: Map<number, LineTokens>,
  doc: Text,
  fromLine: number,
  toLine: number,
): DecorationSet {
  const marks: Range[] = [];
  for (let lineNumber = Math.max(1, fromLine); lineNumber <= Math.min(doc.lines, toLine); lineNumber++) {
    pushLine(marks, doc, lineNumber, tokensByLine.get(lineNumber));
  }
  return Decoration.set(marks, true);
}
