import { EditorState, StateEffect, StateField, Text, type Transaction } from "@codemirror/state";
import { documentIO, type DiskDocument } from "./io";
import { workspaceIdentity } from "../utils/workspaceIdentity";

export interface DocumentModel {
  key: string; workspace: string; path: string; readonly raw: string; readonly text: string; readonly baseline: string;
  rawText: Text; normalized: Text; baselineText: Text; baselineBom: boolean; disk: DiskDocument;
  bom: boolean; eol: string; dirty: boolean; saving: boolean; error: string | null;
  external: DiskDocument | null; state?: EditorState; scrollTop: number; scrollLeft: number;
  pending?: Promise<void>; loading?: Promise<DocumentModel>; checking?: Promise<void>; recheck?: boolean;
  generation: number; readSequence: number; contentRevision: number; historyBytes: number; touched: number;
}
const documents = new Map<string, DocumentModel>();
const references = new Set<string>();
const mountedReferences = new Map<string, number>();
const listeners = new Set<() => void>();
const contentListeners = new Map<string, Set<() => void>>();
export const restoreDocumentEndings = StateEffect.define<Text>();
let revision = 0, clock = 0;
export const documentKey = (workspace: string, path: string) => workspaceIdentity(workspaceIdentity(workspace) + "/" + path.replace(/\\/g, "/"));
export function notifyDocuments() { revision++; listeners.forEach(fn => fn()); }
export const subscribeDocuments = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const documentRevision = () => revision;
export const subscribeDocumentContent = (key: string, fn: () => void) => {
  let group = contentListeners.get(key);
  if (!group) contentListeners.set(key, group = new Set());
  group.add(fn);
  return () => { group.delete(fn); if (!group.size) contentListeners.delete(key); };
};
function contentChanged(doc: DocumentModel) { doc.contentRevision++; contentListeners.get(doc.key)?.forEach(fn => fn()); }
export const getDocument = (workspace: string, path: string) => documents.get(documentKey(workspace, path));
export const dirtyDocuments = (workspace?: string, paths?: string[]) => [...documents.values()].filter(doc => {
  if (!doc.dirty && !doc.saving) return false;
  if (workspace && workspaceIdentity(doc.workspace) !== workspaceIdentity(workspace)) return false;
  if (!paths) return true;
  const docPath = doc.path.replace(/\\/g, "/");
  return paths.some(path => {
    if (documentKey(doc.workspace, path) === doc.key) return true;
    const target = path.replace(/\\/g, "/").replace(/\/+$/, "");
    // 目录操作（重命名/删除/移动）会覆盖其下所有子路径的草稿。
    return docPath === target || docPath.startsWith(`${target}/`);
  });
});
const live = (doc: DocumentModel) => documents.get(doc.key) === doc;
const referenced = (doc: DocumentModel) => references.has(doc.key) || Boolean(mountedReferences.get(doc.key));
const protectedDocument = (doc: DocumentModel) => referenced(doc) || doc.dirty || doc.saving || doc.loading || doc.checking;
function weight(doc: DocumentModel) {
  return 512 + (doc.rawText.length + doc.normalized.length + doc.baselineText.length + (doc.disk.content?.length ?? 0) + (doc.external?.content?.length ?? 0)) * 2 + doc.historyBytes;
}
export function documentCacheMetrics() {
  const cold = [...documents.values()].filter(doc => !protectedDocument(doc));
  return { entries: cold.length, bytes: cold.reduce((sum, doc) => sum + weight(doc), 0) };
}
export function trimDocumentCache() {
  const cold = [...documents.values()].filter(doc => !protectedDocument(doc)).sort((a, b) => a.touched - b.touched);
  let bytes = cold.reduce((sum, doc) => sum + weight(doc), 0), count = cold.length;
  for (const doc of cold) {
    if (count <= 20 && bytes <= 32 * 1024 * 1024) break;
    bytes -= weight(doc); count--; doc.readSequence++; documents.delete(doc.key);
  }
}
/** Includes tabs retained by inactive workspaces, not just mounted editor views. */
export function setDocumentReferences(keys: Iterable<string>) {
  const next = new Set(keys);
  for (const key of references) if (!next.has(key)) { const doc = documents.get(key); if (doc) doc.touched = ++clock; }
  references.clear(); for (const key of next) references.add(key);
  queueMicrotask(trimDocumentCache);
}
export function retainDocument(workspace: string, path: string) {
  const key = documentKey(workspace, path);
  mountedReferences.set(key, (mountedReferences.get(key) ?? 0) + 1);
  const doc = documents.get(key); if (doc) doc.touched = ++clock;
  return () => {
    const count = (mountedReferences.get(key) ?? 1) - 1;
    if (count) mountedReferences.set(key, count); else mountedReferences.delete(key);
    const current = documents.get(key); if (current) current.touched = ++clock;
    queueMicrotask(trimDocumentCache);
  };
}
function adopt(doc: DocumentModel, disk: DiskDocument) {
  const raw = disk.content ?? "";
  doc.bom = raw.startsWith("\uFEFF"); doc.baselineBom = doc.bom;
  const body = doc.bom ? raw.slice(1) : raw;
  doc.rawText = Text.of(body.split("\n")); doc.baselineText = doc.rawText; doc.disk = disk;
  doc.eol = (body.match(/\r\n/g)?.length ?? 0) > (body.match(/(?<!\r)\n/g)?.length ?? 0) ? "\r\n" : "\n";
  doc.normalized = Text.of(body.replace(/\r\n/g, "\n").split("\n"));
  doc.dirty = false; doc.external = null; doc.error = null; doc.state = undefined; doc.historyBytes = 0;
  doc.generation++; contentChanged(doc);
}
let reads = 0;
const readQueue: (() => void)[] = [];
async function read(workspace: string, path: string) {
  if (reads >= 4) await new Promise<void>(resolve => readQueue.push(resolve)); else reads++;
  try { return await documentIO.read(workspace, path); }
  finally { const next = readQueue.shift(); if (next) next(); else reads--; }
}
export async function openDocument(workspace: string, path: string): Promise<DocumentModel> {
  let doc = getDocument(workspace, path);
  if (doc) { doc.touched = ++clock; if (doc.loading) return doc.loading; await checkDocument(doc); return doc; }
  doc = { key: documentKey(workspace, path), workspace, path,
    get raw() { return (this.bom ? "\uFEFF" : "") + this.rawText.toString(); },
    get text() { return this.normalized.toString(); },
    get baseline() { return (this.baselineBom ? "\uFEFF" : "") + this.baselineText.toString(); },
    rawText: Text.empty, normalized: Text.empty, baselineText: Text.empty, baselineBom: false,
    disk: {path, content: null, exists: false, version: "missing", read_only_reason: null},
    bom: false, eol: "\n", dirty: false, saving: false, error: null, external: null, scrollTop: 0, scrollLeft: 0,
    generation: 0, readSequence: 0, contentRevision: 0, historyBytes: 0, touched: ++clock };
  const model = doc; documents.set(model.key, model);
  model.loading = read(workspace, path).then(disk => { if (live(model)) adopt(model, disk); return model; })
    .catch(error => { if (live(model)) documents.delete(model.key); throw error; })
    .finally(() => { model.loading = undefined; if (live(model)) { notifyDocuments(); if (model.recheck) void checkDocument(model); queueMicrotask(trimDocumentCache); } });
  return model.loading;
}
/** Raw Text retains CR suffixes. Line indexes map normalized offsets in O(log n). */
export function applyRawChanges(raw: Text, transaction: Transaction, eol: string): Text {
  const position = (at: number) => { const line = transaction.startState.doc.lineAt(at); return raw.line(line.number).from + at - line.from; };
  const edits: {from: number; to: number; insert: Text}[] = [];
  transaction.changes.iterChanges((from, to, _a, _b, insert) => {
    const lines = insert.toJSON();
    if (eol === "\r\n") for (let i = 0; i < lines.length - 1; i++) lines[i] += "\r";
    edits.push({from: position(from), to: position(to), insert: Text.of(lines)});
  });
  let next = raw;
  for (const edit of edits.reverse()) next = next.replace(edit.from, edit.to, edit.insert);
  for (const effect of transaction.effects) if (effect.is(restoreDocumentEndings)) next = effect.value;
  return next;
}
export function rawDocumentField(doc: DocumentModel) {
  return StateField.define<Text>({create: () => doc.rawText, update: (raw, tr) => tr.docChanged ? applyRawChanges(raw, tr, doc.eol) : raw});
}
export function updateDocument(doc: DocumentModel, transaction: Transaction, raw?: Text) {
  if (!transaction.docChanged || !live(doc)) return;
  const wasDirty = doc.dirty, hadError = doc.error;
  doc.rawText = raw ?? applyRawChanges(doc.rawText, transaction, doc.eol); doc.normalized = transaction.state.doc;
  transaction.changes.iterChanges((from, to, _a, _b, insert) => { doc.historyBytes += (to - from + insert.length) * 2 + 256; });
  doc.dirty = doc.bom !== doc.baselineBom || !doc.rawText.eq(doc.baselineText); doc.error = null;
  contentChanged(doc);
  if (wasDirty !== doc.dirty || hadError) notifyDocuments();
}
export function checkDocument(doc: DocumentModel, changed = false): Promise<void> {
  if (!live(doc)) return Promise.resolve();
  if (doc.saving || doc.loading) { if (changed) doc.recheck = true; return Promise.resolve(); }
  if (doc.checking) { if (changed) doc.recheck = true; return doc.checking; }
  doc.checking = (async () => {
    let attempts = 0;
    do {
      attempts++;
      doc.recheck = false; const sequence = ++doc.readSequence, baselineVersion = doc.disk.version;
      try {
        const disk = await read(doc.workspace, doc.path);
        if (!live(doc) || doc.saving || sequence !== doc.readSequence || baselineVersion !== doc.disk.version) return;
        if (disk.version !== doc.disk.version) { if (doc.dirty) doc.external = disk; else adopt(doc, disk); notifyDocuments(); }
        else if (doc.disk.read_only_reason !== disk.read_only_reason || doc.external || doc.error) { doc.disk = disk; doc.external = null; doc.error = null; notifyDocuments(); }
      } catch (error) { if (live(doc) && sequence === doc.readSequence) { doc.error = String(error); notifyDocuments(); } }
    } while (attempts < 2 && doc.recheck && live(doc) && !doc.saving);
  })().finally(() => { doc.checking = undefined; if (live(doc)) { if (doc.recheck && !doc.saving) queueMicrotask(() => void checkDocument(doc)); trimDocumentCache(); } });
  return doc.checking;
}
export async function refreshDocuments(workspace?: string) {
  await Promise.all([...documents.values()].filter(doc => (referenced(doc) || doc.dirty || doc.saving) && (!workspace || workspaceIdentity(workspace) === workspaceIdentity(doc.workspace))).map(doc => checkDocument(doc, true)));
}
export async function saveDocument(doc: DocumentModel, expected = doc.disk.version, recreate = false): Promise<void> {
  if (doc.pending) { await doc.pending; if (doc.dirty) return saveDocument(doc); return; }
  if (!doc.dirty || !live(doc)) return;
  const raw = doc.rawText, bom = doc.bom, content = doc.raw;
  doc.saving = true; doc.readSequence++; doc.error = null; notifyDocuments();
  doc.pending = (async () => {
    try {
      const result = await documentIO.save(doc.workspace, doc.path, content, expected, recreate);
      if (!live(doc)) return;
      if (!result.saved) { doc.external = result.document; throw new Error(result.document.exists ? "磁盘内容已变化，请比较后再保存" : "文件已被删除，请明确选择重新创建文件"); }
      doc.baselineText = raw; doc.baselineBom = bom; doc.disk = result.document; doc.external = null;
      doc.dirty = doc.bom !== bom || !doc.rawText.eq(raw);
      window.dispatchEvent(new CustomEvent("documents:saved", { detail: doc.workspace }));
    } catch (error) { if (live(doc)) doc.error = String(error); throw error; }
    finally { doc.saving = false; doc.pending = undefined; if (live(doc)) { notifyDocuments(); if (doc.recheck) void checkDocument(doc); trimDocumentCache(); } }
  })();
  return doc.pending;
}
export async function saveAllDocuments(workspace?: string) {
  const results = await Promise.allSettled(dirtyDocuments(workspace).map(doc => saveDocument(doc)));
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length) throw new Error(`${failures.length} 个文件保存失败，请检查文件中的错误提示`);
}
export async function discardDocument(doc: DocumentModel) {
  if (doc.pending) await doc.pending.catch(() => {});
  const sequence = ++doc.readSequence, disk = await read(doc.workspace, doc.path);
  if (live(doc) && sequence === doc.readSequence) { adopt(doc, disk); notifyDocuments(); trimDocumentCache(); }
}
export function forgetWorkspace(workspace: string) {
  for (const [key, doc] of documents) if (workspaceIdentity(doc.workspace) === workspaceIdentity(workspace)) { doc.readSequence++; documents.delete(key); references.delete(key); }
  notifyDocuments();
}

/** 文件被删除/重命名后丢弃对应的文档模型，`paths` 同时包含被删除目录的子路径。 */
export function forgetDocuments(workspace: string, paths: string[]) {
  const normalized = paths.map(path => path.replace(/\\/g, "/"));
  let changed = false;
  for (const [key, doc] of documents) {
    if (workspaceIdentity(doc.workspace) !== workspaceIdentity(workspace)) continue;
    const path = doc.path.replace(/\\/g, "/");
    if (!normalized.some(target => path === target || path.startsWith(`${target}/`))) continue;
    doc.readSequence++; documents.delete(key); references.delete(key); changed = true;
  }
  if (changed) notifyDocuments();
}
