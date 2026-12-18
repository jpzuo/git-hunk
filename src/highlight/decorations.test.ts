// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { syntaxDecorations, rangeSyntaxDecorations } from "./decorations";
import type { LineTokens } from "./engine";

const doc = Text.of(["const a = 1;", "const b = 'x';", "plain"]);

function collect(set: ReturnType<typeof syntaxDecorations>) {
  const items: { from: number; to: number; class: string; style: string | undefined }[] = [];
  const iter = set.iter();
  while (iter.value) {
    items.push({ from: iter.from, to: iter.to, class: iter.value.spec.class as string, style: iter.value.spec.attributes?.style });
    iter.next();
  }
  return items;
}

describe("syntax decorations", () => {
  it("shares one class per distinct style instead of inline style attributes", () => {
    const tokens: LineTokens[] = [
      [{ content: "const", color: "#569cd6" }, { content: " a = ", color: "#d4d4d4" }, { content: "1", color: "#b5cea8" }],
      [{ content: "const", color: "#569cd6" }, { content: " b = ", color: "#d4d4d4" }],
      [],
    ];
    const items = collect(syntaxDecorations(tokens, doc));
    expect(items.length).toBe(5);
    // Three distinct styles → three classes; the repeated "const" style is reused.
    expect(new Set(items.map(item => item.class)).size).toBe(3);
    expect(items.every(item => item.class.startsWith("document-syntax-token tok-"))).toBe(true);
    expect(items.every(item => item.style === undefined)).toBe(true);
    const sheet = document.querySelector<HTMLStyleElement>("style[data-git-hunk-syntax]");
    expect(sheet?.sheet?.cssRules.length).toBe(3);
  });

  it("decorates only the requested line range from a sparse map", () => {
    const map = new Map<number, LineTokens>([[2, [{ content: "const", color: "#569cd6" }]]]);
    const items = collect(rangeSyntaxDecorations(map, doc, 2, 3));
    expect(items).toHaveLength(1);
    expect(items[0].from).toBe(doc.line(2).from);
    expect(items[0].to).toBe(doc.line(2).from + 5);
  });

  it("returns an empty set without tokens", () => {
    expect(syntaxDecorations(null, doc).size).toBe(0);
  });
});
