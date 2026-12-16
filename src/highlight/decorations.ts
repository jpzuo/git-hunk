/**
 * 把 Shiki 的按行 token 转成 CodeMirror 装饰。
 *
 * 文档编辑器与合并编辑器共用这一份实现，保证同一份代码在两种编辑视图里
 * 颜色、字重、下划线完全一致。
 */
import type { Text } from "@codemirror/state";
import { Decoration, type DecorationSet } from "@codemirror/view";
import type { LineTokens } from "./engine";
import { tokenInlineStyle } from "./tokenStyle";

export function syntaxDecorations(tokens: LineTokens[] | null, doc: Text): DecorationSet {
  const marks: ReturnType<ReturnType<typeof Decoration.mark>["range"]>[] = [];

  tokens?.forEach((line, index) => {
    if (index >= doc.lines) return;
    const target = doc.line(index + 1);
    let offset = target.from;
    for (const token of line) {
      const end = Math.min(offset + token.content.length, target.to);
      const style = tokenInlineStyle(token);
      if (end > offset && style) {
        marks.push(
          Decoration.mark({
            class: "document-syntax-token",
            attributes: { style },
          }).range(offset, end),
        );
      }
      offset = end;
    }
  });

  return Decoration.set(marks, true);
}
