// @vitest-environment jsdom
// Explicit opt-in: GIT_HUNK_BENCHMARK=1 pnpm exec vitest run benchmarks/documents.test.ts
import { execFileSync } from "node:child_process";
import ts from "typescript";
import * as cm from "@codemirror/state";
import { expect, it, vi } from "vitest";
import { documentIO } from "../src/documents/io";
import * as current from "../src/documents/store";
import { workspaceIdentity } from "../src/utils/workspaceIdentity";
vi.mock("../src/documents/io", () => ({documentIO: {read: vi.fn(), save: vi.fn()}}));

it.skipIf(process.env.GIT_HUNK_BENCHMARK !== "1")("compares actual document implementations on 4.8 MiB and closed-file browsing", async () => {
  const source = execFileSync("git", ["show", "1b3f559:src/documents/store.ts"], {encoding: "utf8"});
  const js = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
  const exports = {};
  new Function("require", "exports", js)((name: string) => {
    if (name === "@codemirror/state") return cm;
    if (name === "./io") return {documentIO};
    if (name === "../utils/workspaceIdentity") return {workspaceIdentity};
    throw new Error(name);
  }, exports);
  const legacy = exports as typeof current;
  const line = "const sample = 'abcdefghijklmnopqrstuvwxyz0123456789';\r\n";
  const content = line.repeat(Math.floor(4.8 * 1024 * 1024 / line.length));
  vi.mocked(documentIO.read).mockImplementation(async (_workspace, path) => ({path, content, version: "base", exists: true, read_only_reason: null}));
  const percentile = (values: number[]) => [...values].sort((a,b) => a-b)[Math.floor(values.length * .95)];
  const results = [];
  for (const [name, store] of [["before", legacy], ["after", current]] as const) {
    const release = name === "after" ? current.retainDocument("C:/benchmark", "large.ts") : () => {};
    const doc = await store.openDocument("C:/benchmark", "large.ts");
    let state = cm.EditorState.create({doc: name === "after" ? doc.normalized : doc.text});
    const typing: number[] = [], paste: number[] = [], undo: number[] = [];
    for (let i = 0; i < 12; i++) {
      const start = performance.now(); const tr = state.update({changes: {from: state.doc.length - 5, insert: "x"}});
      store.updateDocument(doc, tr); state = tr.state; typing.push(performance.now() - start);
    }
    for (let i = 0; i < 4; i++) {
      const previous = state;
      let start = performance.now(); const tr = state.update({changes: {from: state.doc.length - 5, insert: "pasted\n".repeat(2048)}});
      const raw = name === "after" ? doc.rawText : undefined;
      store.updateDocument(doc, tr); state = tr.state; paste.push(performance.now() - start);
      start = performance.now();
      const undoTransaction = state.update({changes: tr.changes.invert(previous.doc), effects: name === "after" ? current.restoreDocumentEndings.of(raw!) : []});
      store.updateDocument(doc, undoTransaction); state = undoTransaction.state; undo.push(performance.now() - start);
    }
    results.push({name, bytes: content.length, typing_p95_ms: percentile(typing), paste_p95_ms: percentile(paste), undo_p95_ms: percentile(undo)});
    expect(doc.raw.endsWith(";\r\n")).toBe(true);
    release(); store.forgetWorkspace("C:/benchmark");
  }
  // Sequentially browsing actual store entries, with all tabs closed after each open.
  const small = "x".repeat(100_000);
  vi.mocked(documentIO.read).mockImplementation(async (_w, path) => ({path, content: small, version: "base", exists: true, read_only_reason: null}));
  for (const [name, store] of [["before", legacy], ["after", current]] as const) {
    for (let i = 0; i < 100; i++) {
      const release = name === "after" ? current.retainDocument("C:/benchmark", `file${i}`) : () => {};
      await store.openDocument("C:/benchmark", `file${i}`); release();
    }
    current.trimDocumentCache(); vi.mocked(documentIO.read).mockClear(); await store.refreshDocuments("C:/benchmark");
    const retained = Array.from({length: 100}, (_, i) => store.getDocument("C:/benchmark", `file${i}`)).filter(Boolean).length;
    console.log("DOCUMENT_CACHE", {name, retained, refresh_reads: vi.mocked(documentIO.read).mock.calls.length, ...(name === "after" ? current.documentCacheMetrics() : {})});
    store.forgetWorkspace("C:/benchmark");
  }
  console.log("DOCUMENT_EDIT", JSON.stringify(results));
}, 60_000);
