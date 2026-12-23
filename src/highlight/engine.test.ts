import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import {
  createHighlightDocument,
  LIGHT_COLOR_REPLACEMENTS,
  type HighlightDocument,
  type LineTokens,
} from "./engine";

const LIGHT = "gruvbox-light-soft";
let reference: HighlighterCore;
let active: HighlightDocument[] = [];

beforeAll(async () => {
  reference = await createHighlighterCore({
    themes: [import("shiki/themes/dark-plus.mjs"), import("shiki/themes/gruvbox-light-soft.mjs")],
    langs: [import("shiki/langs/typescript.mjs")],
    engine: createJavaScriptRegexEngine(),
  });
}, 30_000);

afterAll(() => {
  for (const doc of active) doc.dispose();
  active = [];
  reference.dispose();
});

function referenceTokens(content: string): LineTokens[] {
  return reference.codeToTokensWithThemes(content, {
    lang: "typescript",
    themes: { light: LIGHT, dark: "dark-plus" },
    colorReplacements: { [LIGHT]: LIGHT_COLOR_REPLACEMENTS },
  }).map((line) => line.map(({ content, variants }) => ({
    content,
    lightColor: variants.light.color,
    darkColor: variants.dark.color,
    fontStyle: variants.dark.fontStyle,
  })));
}

interface Harness {
  doc: HighlightDocument;
  ask(requestId: number, fromLine: number, toLine: number): Promise<LineTokens[]>;
  seen: number[];
}

async function harness(content: string): Promise<Harness> {
  const waiters = new Map<number, (tokens: LineTokens[] | null) => void>();
  const seen: number[] = [];
  const doc = await createHighlightDocument(content, "typescript", (selection, tokens) => {
    seen.push(selection.requestId);
    waiters.get(selection.requestId)?.(tokens);
    waiters.delete(selection.requestId);
  });
  if (!doc) throw new Error("TypeScript highlighter unavailable");
  active.push(doc);
  return {
    doc,
    seen,
    ask: (requestId, fromLine, toLine) => new Promise((resolve) => {
      waiters.set(requestId, (tokens) => resolve(tokens ?? []));
      doc.request({ requestId, fromLine, toLine });
    }),
  };
}

function multilineFixture(): string {
  const lines = Array.from({ length: 150 }, (_, index) => `export const value${index} = ${index};`);
  lines[38] = "/* a comment begins before the first Worker batch ends";
  for (let index = 39; index <= 52; index++) lines[index] = `const commented${index} = ${index};`;
  lines[53] = "*/";
  lines[75] = "const template = `starts before the boundary";
  for (let index = 76; index <= 89; index++) lines[index] = `template line ${index} \${value${index}}`;
  lines[90] = "ends after the boundary`;";
  lines[119] = "function continuesAcrossBatch(a: number) {";
  lines[120] = "  return a + 1;";
  lines[121] = "}";
  return lines.join("\n");
}

describe("incremental grammar sessions", () => {
  it("matches whole-document tokens across chunk boundaries and multiline constructs", async () => {
    const content = multilineFixture();
    const { doc, ask } = await harness(content);

    const first = await ask(1, 0, 79);
    expect(first).toHaveLength(80);
    // The 70 lines after the viewport have not been fed to the parser yet.
    expect(doc.processedLineCount).toBe(80);
    expect(doc.processedLineCount).toBeLessThan(content.split("\n").length);

    const second = await ask(2, 80, 149);
    expect(second).toHaveLength(70);
    expect(doc.processedLineCount).toBe(150);

    const actual = [...first, ...second];
    const expected = referenceTokens(content);
    expect(actual).toEqual(expected);
    // Guard the fixture itself: these are not uniform literal lines.
    expect(actual[40]).not.toEqual(expected[41]);
    expect(actual[0][0]).toMatchObject({ content: "export", lightColor: "#9b4638", darkColor: "#C586C0" });
    expect(actual[40][0]).toMatchObject({ lightColor: "#6c6053", darkColor: "#6A9955" });

    // A range already covered by checkpoints/tokens is served without reparsing.
    const cached = await ask(3, 60, 100);
    expect(cached).toEqual(expected.slice(60, 101));
    expect(doc.processedLineCount).toBe(150);
  }, 30_000);

  it("lets a newer viewport supersede a large stale request", async () => {
    const content = Array.from({ length: 1500 }, (_, index) => `export const row${index} = ${index};`).join("\n");
    const { doc, ask, seen } = await harness(content);

    const stale = ask(1, 0, 1300);
    const fresh = await ask(2, 0, 50);

    expect(fresh).toHaveLength(51);
    // Do not wait on the intentionally superseded promise (the UI resolves
    // its own pending request when it submits a replacement).
    void stale;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen).toEqual([2]);
    expect(doc.processedLineCount).toBeLessThan(100);
  });

  it("does not tokenize past the end of an unknown or empty request", async () => {
    const content = Array.from({ length: 200 }, (_, index) => `const line${index} = ${index};`).join("\n");
    const { doc, ask } = await harness(content);
    const tail = await ask(1, 190, 500);
    expect(tail).toHaveLength(10);
    expect(doc.processedLineCount).toBe(200);
    expect(await createHighlightDocument("plain", "not-a-real-language", () => {})).toBeNull();
  });
});
