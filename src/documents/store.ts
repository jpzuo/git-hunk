import { EditorState, StateEffect, type Transaction } from "@codemirror/state";
import { documentIO, type DiskDocument } from "./io";
import { workspaceIdentity } from "../utils/workspaceIdentity";

export interface DocumentModel {
  key: string; workspace: string; path: string; raw: string; baseline: string; disk: DiskDocument;
  text: string; bom: boolean; eol: string; dirty: boolean; saving: boolean; error: string | null;
  external: DiskDocument | null; state?: EditorState; scrollTop: number; scrollLeft: number;
  pending?: Promise<void>; loading?: Promise<DocumentModel>;
  generation?: number;
  readSequence?: number;
}
const documents = new Map<string, DocumentModel>();
const listeners = new Set<() => void>();
export const restoreDocumentEndings = StateEffect.define<string>();
export const documentEndings = (raw: string) => (raw.match(/\r\n|\n/g) ?? []).map(ending => ending === "\r\n" ? "r" : "n").join("");
let revision = 0;
export const documentKey = (workspace: string, path: string) => workspaceIdentity(workspaceIdentity(workspace) + "/" + path.replace(/\\/g, "/"));
export function notifyDocuments() { revision++; listeners.forEach(fn => fn()); }
export const subscribeDocuments = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const documentRevision = () => revision;
export const getDocument = (workspace: string, path: string) => documents.get(documentKey(workspace, path));
export const dirtyDocuments = (workspace?: string, paths?: string[]) => [...documents.values()].filter(doc => (doc.dirty || doc.saving) && (!workspace || workspaceIdentity(doc.workspace) === workspaceIdentity(workspace)) && (!paths || paths.some(path => documentKey(doc.workspace, path) === doc.key)));
function adopt(doc: DocumentModel, disk: DiskDocument) {
  const raw = disk.content ?? "";
  doc.raw = raw; doc.baseline = raw; doc.disk = disk;
  doc.bom = raw.startsWith("\uFEFF");
  const body = doc.bom ? raw.slice(1) : raw;
  doc.eol = (body.match(/\r\n/g)?.length ?? 0) > (body.match(/(?<!\r)\n/g)?.length ?? 0) ? "\r\n" : "\n";
  doc.text = body.replace(/\r\n/g, "\n"); doc.dirty = false; doc.external = null; doc.error = null; doc.state = undefined;
  doc.generation = (doc.generation ?? 0) + 1;
}
export async function openDocument(workspace: string, path: string): Promise<DocumentModel> {
  let doc = getDocument(workspace, path);
  if (doc?.loading) return doc.loading;
  if (doc) { await checkDocument(doc); return doc; }
  doc = { key: documentKey(workspace, path), workspace, path, raw: "", baseline: "", disk: {path, content: null, exists: false, version: "missing", read_only_reason: null}, text: "", bom: false, eol: "\n", dirty: false, saving: false, error: null, external: null, scrollTop: 0, scrollLeft: 0 };
  const model = doc; documents.set(model.key, model);
  model.loading = documentIO.read(workspace, path).then(disk => { adopt(model, disk); return model; }).catch(error => { documents.delete(model.key); throw error; }).finally(() => { model.loading = undefined; notifyDocuments(); });
  return model.loading;
}
/** Apply changes to original bytes' line endings, rather than normalizing unchanged lines. */
export function updateDocument(doc: DocumentModel, transaction: Transaction) {
  if (!transaction.docChanged) return;
  const body = doc.bom ? doc.raw.slice(1) : doc.raw;
  const positions: number[] = [0];
  for (let i = 0; i < body.length; i++) { if (body[i] === "\r" && body[i + 1] === "\n") i++; positions.push(i + 1); }
  let next = body;
  const edits: { from: number; to: number; text: string }[] = [];
  transaction.changes.iterChanges((from, to, _a, _b, insert) => edits.push({ from: positions[from], to: positions[to], text: insert.toString().replace(/\n/g, doc.eol) }));
  for (const edit of edits.reverse()) next = next.slice(0, edit.from) + edit.text + next.slice(edit.to);
  doc.raw = (doc.bom ? "\uFEFF" : "") + next;
  for (const effect of transaction.effects) if (effect.is(restoreDocumentEndings)) {
    let index = 0;
    doc.raw = (doc.bom ? "\uFEFF" : "") + transaction.state.doc.toString().replace(/\n/g, () => effect.value[index++] === "r" ? "\r\n" : "\n");
  }
  doc.text = transaction.state.doc.toString(); doc.dirty = doc.raw !== doc.baseline; doc.error = null;
  notifyDocuments();
}
export async function checkDocument(doc: DocumentModel) {
  if (doc.saving || doc.loading) return;
  const sequence = doc.readSequence = (doc.readSequence ?? 0) + 1;
  const baselineVersion = doc.disk.version;
  try {
    const disk = await documentIO.read(doc.workspace, doc.path);
    if (doc.saving || sequence !== doc.readSequence || baselineVersion !== doc.disk.version) return;
    if (disk.version !== doc.disk.version) { if (doc.dirty) doc.external = disk; else adopt(doc, disk); notifyDocuments(); }
    else if (doc.disk.read_only_reason !== disk.read_only_reason || doc.external) { doc.disk = disk; doc.external = null; notifyDocuments(); }
  } catch (error) { doc.error = String(error); notifyDocuments(); }
}
export async function refreshDocuments(workspace?: string) {
  await Promise.all([...documents.values()].filter(doc => !workspace || workspaceIdentity(workspace) === workspaceIdentity(doc.workspace)).map(checkDocument));
}
export async function saveDocument(doc: DocumentModel, expected = doc.disk.version, recreate = false): Promise<void> {
  if (doc.pending) { await doc.pending; if (doc.dirty) return saveDocument(doc); return; }
  if (!doc.dirty) return;
  const content = doc.raw; doc.saving = true; doc.readSequence = (doc.readSequence ?? 0) + 1; doc.error = null; notifyDocuments();
  doc.pending = (async () => {
    try {
      const result = await documentIO.save(doc.workspace, doc.path, content, expected, recreate);
      if (!result.saved) { doc.external = result.document; throw new Error(result.document.exists ? "磁盘内容已变化，请比较后再保存" : "文件已被删除，请明确选择重新创建文件"); }
      doc.baseline = content; doc.disk = result.document; doc.external = null; doc.dirty = doc.raw !== content;
      window.dispatchEvent(new CustomEvent("documents:saved", { detail: doc.workspace }));
    } catch (error) { doc.error = String(error); throw error; }
    finally { doc.saving = false; doc.pending = undefined; notifyDocuments(); }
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
  adopt(doc, await documentIO.read(doc.workspace, doc.path)); notifyDocuments();
}
export function forgetWorkspace(workspace: string) { for (const [key, doc] of documents) if (workspaceIdentity(doc.workspace) === workspaceIdentity(workspace)) documents.delete(key); notifyDocuments(); }
