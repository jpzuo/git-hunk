import { describe, expect, it } from "vitest";
import { javascript } from "@codemirror/lang-javascript";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import {
  IMPORT_LINKS_ARMED_CLASS,
  IMPORT_LINK_CLASS,
  collectImportSpecifiers,
  decodeImportString,
  findImportSpecifierAt,
  importLinksExtension,
  isImportLinkGesture,
  isImportLinkModifier,
  type ImportSpecifier,
} from "../importLinks";

function stateFor(doc: string, options: { typescript?: boolean; jsx?: boolean } = {}): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [javascript({ typescript: options.typescript ?? true, jsx: options.jsx ?? false })],
  });
  // LanguageState.init only parses as much as fits in its startup time budget.
  // These tests inspect the whole document, so finish parsing before calling
  // collectImportSpecifiers (which intentionally never forces parsing).
  ensureSyntaxTree(state, state.doc.length, 10_000);
  return state.update({}).state;
}

function specsFor(doc: string, options: { typescript?: boolean; jsx?: boolean } = {}): ImportSpecifier[] {
  return collectImportSpecifiers(stateFor(doc, options));
}

function summary(doc: string, options: { typescript?: boolean; jsx?: boolean } = {}) {
  return specsFor(doc, options).map(specifier => ({
    specifier: specifier.specifier,
    kind: specifier.kind,
    raw: doc.slice(specifier.from, specifier.to),
  }));
}

const baseGesture = { button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };

describe("collectImportSpecifiers: static imports and re-exports", () => {
  it("recognizes import forms, side-effect imports, export-from and type-only forms", () => {
    const doc = [
      'import def, { a as b } from "./default-and-named";',
      "import * as ns from './namespace';",
      'import type { T } from "./types";',
      'import type Default from "./type-default";',
      'import "./side-effect";',
      'import type * as TypeNamespace from "./type-namespace";',
      "import defer * as deferred from './deferred';",
      'export { x } from "./reexport-named";',
      "export * from './reexport-star';",
      'export * as ns from "./reexport-namespace";',
      'export type { U } from "./reexport-type";',
      'export type * from "./reexport-type-star";',
      'export type * as TypeNs from "./reexport-type-star-ns";',
      "export { localValue };",
      "export const declared = 1;",
      'export default function named() { return "not a module"; }',
    ].join("\n");

    expect(summary(doc)).toEqual([
      { specifier: "./default-and-named", kind: "import", raw: "./default-and-named" },
      { specifier: "./namespace", kind: "import", raw: "./namespace" },
      { specifier: "./types", kind: "import", raw: "./types" },
      { specifier: "./type-default", kind: "import", raw: "./type-default" },
      { specifier: "./side-effect", kind: "import", raw: "./side-effect" },
      { specifier: "./type-namespace", kind: "import", raw: "./type-namespace" },
      { specifier: "./deferred", kind: "import", raw: "./deferred" },
      { specifier: "./reexport-named", kind: "export", raw: "./reexport-named" },
      { specifier: "./reexport-star", kind: "export", raw: "./reexport-star" },
      { specifier: "./reexport-namespace", kind: "export", raw: "./reexport-namespace" },
      { specifier: "./reexport-type", kind: "export", raw: "./reexport-type" },
      { specifier: "./reexport-type-star", kind: "export", raw: "./reexport-type-star" },
      { specifier: "./reexport-type-star-ns", kind: "export", raw: "./reexport-type-star-ns" },
    ]);

    for (const specifier of specsFor(doc)) {
      expect(doc[specifier.from - 1]).toMatch(/["']/);
      expect(doc[specifier.to]).toMatch(/["']/);
      expect(doc.slice(specifier.from, specifier.to)).toBe(specifier.specifier);
    }
  });

  it("selects the module string after `from`, not string import/export names", () => {
    const doc = [
      'import { "exported-name" as local } from "./named-string";',
      'export * as "public alias" from "./alias-target";',
      'export { "readonly" as alias } from "./export-string";',
    ].join("\n");

    expect(summary(doc)).toEqual([
      { specifier: "./named-string", kind: "import", raw: "./named-string" },
      { specifier: "./alias-target", kind: "export", raw: "./alias-target" },
      { specifier: "./export-string", kind: "export", raw: "./export-string" },
    ]);
  });

  it("supports TypeScript import type queries and JSX/TSX files", () => {
    const ts = 'type Ref = import("./type-query").Value;';
    expect(summary(ts)).toEqual([{ specifier: "./type-query", kind: "import", raw: "./type-query" }]);

    const tsx = [
      'import View from "./View";',
      "const text = `import fake from './not-a-module'`;",
      'export const App = () => <div title="require(\'./not-a-require\')">import x from "./also-not"</div>;',
    ].join("\n");
    expect(summary(tsx, { jsx: true })).toEqual([
      { specifier: "./View", kind: "import", raw: "./View" },
    ]);
  });
});

describe("collectImportSpecifiers: multiline declarations", () => {
  it("finds module strings across lines and reports their exact UTF-16 range", () => {
    const doc = [
      "import {",
      "  alpha,",
      "  beta as gamma,",
      "} from",
      '  "./multi-import";',
      "import type {",
      "  X,",
      "} from './multi-type'",
      "export {",
      "  z,",
      "} from \"./multi-export\";",
    ].join("\n");

    expect(summary(doc)).toEqual([
      { specifier: "./multi-import", kind: "import", raw: "./multi-import" },
      { specifier: "./multi-type", kind: "import", raw: "./multi-type" },
      { specifier: "./multi-export", kind: "export", raw: "./multi-export" },
    ]);

    for (const specifier of specsFor(doc)) {
      expect(specifier.from).toBe(doc.indexOf(specifier.specifier));
      expect(specifier.to).toBe(doc.indexOf(specifier.specifier) + specifier.specifier.length);
    }
  });
});

describe("collectImportSpecifiers: dynamic import and require", () => {
  it("recognizes literal dynamic import and direct require calls", () => {
    const doc = [
      'const a = import("./dynamic-double");',
      "const b = import('./dynamic-single');",
      "const c = import(",
      '  "./dynamic-multiline"',
      ");",
      'const cWithOptions = import("./with-options", { with: { type: "json" } });',
      'const d = require("./require-double");',
      "const e = require('./require-single');",
      "const f = require(",
      "  './require-multiline',",
      ");",
      'const g = wrapper(require("./nested-require"));',
      'const h = require("./before-import").then(() => import("./inside-chain"));',
    ].join("\n");

    expect(summary(doc)).toEqual([
      { specifier: "./dynamic-double", kind: "dynamic-import", raw: "./dynamic-double" },
      { specifier: "./dynamic-single", kind: "dynamic-import", raw: "./dynamic-single" },
      { specifier: "./dynamic-multiline", kind: "dynamic-import", raw: "./dynamic-multiline" },
      { specifier: "./with-options", kind: "dynamic-import", raw: "./with-options" },
      { specifier: "./require-double", kind: "require", raw: "./require-double" },
      { specifier: "./require-single", kind: "require", raw: "./require-single" },
      { specifier: "./require-multiline", kind: "require", raw: "./require-multiline" },
      { specifier: "./nested-require", kind: "require", raw: "./nested-require" },
      { specifier: "./before-import", kind: "require", raw: "./before-import" },
      { specifier: "./inside-chain", kind: "dynamic-import", raw: "./inside-chain" },
    ]);
  });

  it("rejects non-literal and non-direct calls", () => {
    const doc = [
      "const a = import(moduleName);",
      'const b = import("./concat-" + suffix);',
      "const c = import(`./template`);",
      "const d = import(`./interpolated-${name}`);",
      'const e = import(("./parenthesized"));',
      "const f = import(`./static-template`);",
      "const g = require(moduleName);",
      'const h = require("./concat" + suffix);',
      "const i = require(`./template`);",
      "const j = require(`./interpolated-${name}`);",
      'const k = require(("./parenthesized"));',
      'const l = require("./two", extra);',
      'const m = require?.("./two");',
      'const n = foo.require("./member");',
      'const o = require.resolve("./resolve");',
      'const p = require.call(null, "./call");',
      "const q = require`./template-tag`;",
      'const r = require;',
    ].join("\n");

    expect(specsFor(doc)).toEqual([]);
  });

  it("allows a trailing comma after the single require argument", () => {
    expect(summary('const x = require("./trailing",);')).toEqual([
      { specifier: "./trailing", kind: "require", raw: "./trailing" },
    ]);
  });
});

describe("collectImportSpecifiers: ignored lookalikes", () => {
  it("ignores comments, ordinary strings, template text and concatenations", () => {
    const doc = [
      '// import x from "./line-comment"; require("./line-comment-require")',
      '/* import y from "./block-comment";',
      '   export * from "./block-comment-export"; */',
      'const a = "import x from \'./double-string\'";',
      "const b = 'require(\"./single-string\")';",
      "const c = `import x from \"./template-text\"`;",
      "const d = `before ${value} import x from \"./interpolated-text\" require(\"./interpolated-require\")`;",
      'const e = `require("./template-require")`;',
      'const f = /import x from ".\\/regex"/;',
      'const g = import("./concat-" + suffix);',
      'const h = require("./concat-" + suffix);',
      "const i = import(name);",
      "const j = require(name);",
      'const k = "require(\\"./escaped-in-string\\")";',
    ].join("\n");

    expect(specsFor(doc)).toEqual([]);
  });

  it("does not let ordinary strings or alias strings masquerade as imports", () => {
    const doc = [
      'const fake = "from \\"./not-real\\"";',
      'const template = `export * from "./not-real-either"`;',
      'export { value as "from" };',
      'import { local as alias } from "./real";',
    ].join("\n");
    expect(summary(doc)).toEqual([
      { specifier: "./real", kind: "import", raw: "./real" },
    ]);
  });
});

describe("collectImportSpecifiers: decoding and UTF-16 offsets", () => {
  it("decodes escapes while from/to cover the raw interior only", () => {
    const doc = [
      String.raw`import a from "./dir\/file\"quoted\".ts";`,
      String.raw`import b from './it\'s\\here';`,
      String.raw`import c from "\u002e/\x66oo\u{1F600}.js";`,
      'import d from "./line\\',
      'continued";',
      'const e = require("./tab\\tnewline\\n\\u0041");',
    ].join("\n");

    const result = specsFor(doc);
    expect(result.map(item => ({ specifier: item.specifier, kind: item.kind }))).toEqual([
      { specifier: './dir/file"quoted".ts', kind: "import" },
      { specifier: "./it's\\here", kind: "import" },
      { specifier: "./foo😀.js", kind: "import" },
      { specifier: "./linecontinued", kind: "import" },
      { specifier: "./tab\tnewline\nA", kind: "require" },
    ]);

    expect(doc.slice(result[0].from, result[0].to)).toBe(String.raw`./dir\/file\"quoted\".ts`);
    expect(doc.slice(result[1].from, result[1].to)).toBe(String.raw`./it\'s\\here`);
    expect(doc.slice(result[2].from, result[2].to)).toBe(String.raw`\u002e/\x66oo\u{1F600}.js`);
    expect(doc.slice(result[3].from, result[3].to)).toBe("./line\\\ncontinued");
    expect(doc[result[0].from - 1]).toBe('"');
    expect(doc[result[0].to]).toBe('"');
    expect(doc[result[1].from - 1]).toBe("'");
    expect(doc[result[1].to]).toBe("'");
  });

  it("decodes single/double-quoted strings and handles empty literals", () => {
    expect(decodeImportString(String.raw`./a\/b`)).toBe("./a/b");
    expect(decodeImportString(String.raw`\u{1F680}\u0021\x21\n`)).toBe("🚀!!\n");
    expect(decodeImportString(String.raw`\141\x62`)).toBe("ab");
    expect(decodeImportString("trailing\\")).toBe("trailing\\");
    expect(decodeImportString(String.raw`\u{zz}`)).toBe("u{zz}");
    expect(summary('import "";')).toEqual([{ specifier: "", kind: "import", raw: "" }]);
  });

  it("counts Chinese and emoji prefixes in UTF-16 code units", () => {
    const doc = [
      'const 标题 = "🚀😀";',
      'import { 名称 } from "./模块/😀";',
      'const emoji = "𠮷";',
      'const r = require("./依赖/🚀");',
      'import escaped from "./\\u6a21\\u5757";',
    ].join("\n");

    const result = specsFor(doc);
    expect(result.map(item => item.specifier)).toEqual([
      "./模块/😀",
      "./依赖/🚀",
      "./模块",
    ]);

    const expected = ["./模块/😀", "./依赖/🚀", String.raw`./\u6a21\u5757`];
    const starts = [doc.indexOf(expected[0]), doc.indexOf(expected[1]), doc.indexOf(expected[2])];
    result.forEach((specifier, index) => {
      const raw = doc.slice(specifier.from, specifier.to);
      expect(raw).toBe(expected[index]);
      expect(specifier.from).toBe(starts[index]);
      expect(specifier.to).toBe(starts[index] + expected[index].length);
      // Index arithmetic uses UTF-16 code units, matching JavaScript string offsets.
      expect(specifier.to - specifier.from).toBe(expected[index].length);
      // Emoji occupy two code units; a code-point offset would be off by at least one.
      if (expected[index].includes("😀") || expected[index].includes("🚀")) {
        expect(expected[index].length).toBeGreaterThan([...expected[index]].length);
      }
    });
  });
});

describe("collectImportSpecifiers: ranges and incomplete code", () => {
  it("scans only the requested range and still returns full specifier ranges", () => {
    const doc = [
      'import a from "./first";',
      "const gap = 1;",
      'import b from "./second";',
      'export * from "./third";',
      'const c = require("./fourth");',
    ].join("\n");
    const state = stateFor(doc);
    const all = collectImportSpecifiers(state);

    const secondStart = doc.indexOf("./second");
    const fourthStart = doc.indexOf("./fourth");
    const ranged = collectImportSpecifiers(state, { from: secondStart + 3, to: fourthStart });
    expect(ranged.map(item => item.specifier)).toEqual(["./second", "./third"]);

    const second = ranged[0];
    expect(doc.slice(second.from, second.to)).toBe("./second");
    expect(second.from).toBe(doc.indexOf("./second"));
    expect(all).toHaveLength(4);

    expect(collectImportSpecifiers(state, { from: 1, to: 1 })).toEqual([]);
    expect(collectImportSpecifiers(state, { from: -100, to: 5 })).toEqual([]);
    expect(collectImportSpecifiers(state, { from: doc.length + 20, to: doc.length + 40 })).toEqual([]);
    expect(collectImportSpecifiers(state, { from: 50, to: 10 })).toEqual([]);
    expect(collectImportSpecifiers(EditorState.create({ doc: 'import x from "./none";' }))).toEqual([]);
  });

  it("never throws on half-finished input and skips unclosed literals", () => {
    const incomplete = [
      "",
      "import",
      "import {",
      "import { a }",
      "import { a } from",
      'import { a } from "',
      'import x from "./unterminated',
      'import x from "./still-open\nconst next = 1;',
      "export {",
      "export * from",
      'export * from "./unterminated',
      'export type * from "./unterminated',
      "const r = require(",
      'const r = require("./unterminated',
      'const r = require("./a", ',
      'const r = require("./a" + ',
      "const p = import(",
      'const p = import("./unterminated',
      "const p = import(`./unterminated",
      "const t = `unterminated template",
      '/* unterminated comment import x from "./x"',
      "import x from '\uD800",
    ];
    for (const code of incomplete) {
      expect(() => specsFor(code), JSON.stringify(code)).not.toThrow();
      expect(specsFor(code), JSON.stringify(code)).toEqual([]);
    }

    const partiallyTyped = [
      'import a from "./valid-first";',
      "import {",
      'const r = require("./valid-second");',
      'const p = import("./valid-third',
    ].join("\n");
    const state = stateFor(partiallyTyped);
    expect(() => collectImportSpecifiers(state)).not.toThrow();
    expect(collectImportSpecifiers(state).map(item => item.specifier)).toEqual(["./valid-first", "./valid-second"]);
  });
});

describe("findImportSpecifierAt", () => {
  it("hits only characters inside the quotes, using half-open ranges", () => {
    const doc = 'import x from "./abc"; const y = require(\'./xyz\'); import "";';
    const specifiers = specsFor(doc);
    expect(specifiers.map(item => item.specifier)).toEqual(["./abc", "./xyz", ""]);

    const [first, second, empty] = specifiers;
    for (let pos = first.from; pos < first.to; pos++) {
      expect(findImportSpecifierAt(specifiers, pos)).toBe(first);
    }
    expect(findImportSpecifierAt(specifiers, first.from - 1)).toBeUndefined();
    expect(findImportSpecifierAt(specifiers, first.from - 2)).toBeUndefined();
    expect(findImportSpecifierAt(specifiers, first.to)).toBeUndefined();
    expect(findImportSpecifierAt(specifiers, first.to + 1)).toBeUndefined();
    expect(doc[first.from - 1]).toBe('"');
    expect(doc[first.to]).toBe('"');

    for (let pos = second.from; pos < second.to; pos++) {
      expect(findImportSpecifierAt(specifiers, pos)).toBe(second);
    }
    expect(findImportSpecifierAt(specifiers, second.to)).toBeUndefined();
    expect(findImportSpecifierAt(specifiers, empty.from)).toBeUndefined();
    expect(findImportSpecifierAt(specifiers, -1)).toBeUndefined();
    expect(findImportSpecifierAt(specifiers, doc.length + 10)).toBeUndefined();
    expect(findImportSpecifierAt([], first.from)).toBeUndefined();
  });

  it("works on hand-built specifiers regardless of order", () => {
    const specifiers: ImportSpecifier[] = [
      { from: 20, to: 25, specifier: "b", kind: "export" },
      { from: 5, to: 10, specifier: "a", kind: "require" },
    ];
    expect(findImportSpecifierAt(specifiers, 5)).toEqual(specifiers[1]);
    expect(findImportSpecifierAt(specifiers, 9)).toEqual(specifiers[1]);
    expect(findImportSpecifierAt(specifiers, 10)).toBeUndefined();
    expect(findImportSpecifierAt(specifiers, 20)).toEqual(specifiers[0]);
    expect(findImportSpecifierAt(specifiers, 25)).toBeUndefined();
  });
});

describe("gesture predicates", () => {
  it("requires Ctrl or Meta, the primary button, no Alt/Shift and no drag", () => {
    expect(isImportLinkGesture({ ...baseGesture, ctrlKey: true })).toBe(true);
    expect(isImportLinkGesture({ ...baseGesture, metaKey: true })).toBe(true);
    expect(isImportLinkGesture({ ...baseGesture, ctrlKey: true, metaKey: true })).toBe(true);

    expect(isImportLinkGesture(baseGesture)).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, ctrlKey: true }, true)).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, metaKey: true }, true)).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, ctrlKey: true, button: 1 })).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, metaKey: true, button: 2 })).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, ctrlKey: true, button: -1 })).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, ctrlKey: true, altKey: true })).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, ctrlKey: true, shiftKey: true })).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, metaKey: true, altKey: true })).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, metaKey: true, shiftKey: true })).toBe(false);
    expect(isImportLinkGesture({ ...baseGesture, ctrlKey: true, metaKey: true, altKey: true, shiftKey: true })).toBe(false);
  });

  it("uses the same modifier rule independent of the mouse button", () => {
    expect(isImportLinkModifier({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe(true);
    expect(isImportLinkModifier({ ctrlKey: false, metaKey: true, altKey: false, shiftKey: false })).toBe(true);
    expect(isImportLinkModifier({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(false);
    expect(isImportLinkModifier({ ctrlKey: true, metaKey: true, altKey: true, shiftKey: false })).toBe(false);
    expect(isImportLinkModifier({ ctrlKey: true, metaKey: true, altKey: false, shiftKey: true })).toBe(false);
  });
});

describe("importLinksExtension", () => {
  it("exposes the documented decoration classes and returns an extension", () => {
    expect(IMPORT_LINK_CLASS).toBe("cm-import-link");
    expect(IMPORT_LINKS_ARMED_CLASS).toBe("cm-import-links-armed");
    const extension = importLinksExtension({ onActivate() {} });
    expect(extension).toBeTruthy();
    expect(Array.isArray(extension) ? extension.length : 1).toBeGreaterThan(0);
  });
});
