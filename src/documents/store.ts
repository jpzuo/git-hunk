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
const UNTITLED_PREFIX = "untitled:";
const UNTITLED_PATH = /^untitled:(\d+)$/;
let untitledSequence = 0;
/** 未命名文档使用不能作为真实文件路径的虚拟标识（Rust 侧同样拒绝含冒号的路径）。 */
export function isUntitledPath(path: string): boolean { return UNTITLED_PATH.test(path); }
export function isUntitledDocument(doc: Pick<DocumentModel, "path"> | null | undefined): boolean { return Boolean(doc && isUntitledPath(doc.path)); }
/** 供保存确认对话框等 UI 展示的临时文档名称。 */
export function untitledDocumentLabel(path: string): string { const match = UNTITLED_PATH.exec(path); return match ? `未命名 ${match[1]}` : path; }
const documents = new Map<string, DocumentModel>();
const references = new Set<string>();
const mountedReferences = new Map<string, number>();
const listeners = new Set<() => void>();
const contentListeners = new Map<string, Set<() => void>>();
/** 另存为后旧虚拟 key → 目标 key；迁移窗口内仍持有旧 key 的订阅、引用与释放逻辑会落到已迁移的文档上。 */
const keyAliases = new Map<string, string>();
export const restoreDocumentEndings = StateEffect.define<Text>();
let revision = 0, clock = 0;
export const documentKey = (workspace: string, path: string) => workspaceIdentity(workspaceIdentity(workspace) + "/" + path.replace(/\\/g, "/"));
function resolveKey(key: string) {
  let current = key, next = keyAliases.get(current);
  while (next && next !== current) { current = next; next = keyAliases.get(current); }
  return current;
}
function pruneKeyAliases() {
  for (const [from, to] of keyAliases) if (!documents.has(resolveKey(to))) keyAliases.delete(from);
}
export function notifyDocuments() { revision++; listeners.forEach(fn => fn()); }
export const subscribeDocuments = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const documentRevision = () => revision;
export const subscribeDocumentContent = (key: string, fn: () => void) => {
  const current = resolveKey(key);
  let group = contentListeners.get(current);
  if (!group) contentListeners.set(current, group = new Set());
  group.add(fn);
  return () => { group.delete(fn); if (!group.size && contentListeners.get(current) === group) contentListeners.delete(current); };
};
function contentChanged(doc: DocumentModel) { doc.contentRevision++; contentListeners.get(doc.key)?.forEach(fn => fn()); }
export const getDocument = (workspace: string, path: string) => documents.get(resolveKey(documentKey(workspace, path)));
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
const protectedDocument = (doc: DocumentModel) => isUntitledDocument(doc) || referenced(doc) || doc.dirty || doc.saving || doc.loading || doc.checking;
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
  const next = new Set<string>();
  for (const key of keys) next.add(resolveKey(key));
  for (const key of references) if (!next.has(key)) { const doc = documents.get(key); if (doc) doc.touched = ++clock; }
  references.clear(); for (const key of next) references.add(key);
  queueMicrotask(trimDocumentCache);
}
export function retainDocument(workspace: string, path: string) {
  const base = documentKey(workspace, path);
  const key = resolveKey(base);
  mountedReferences.set(key, (mountedReferences.get(key) ?? 0) + 1);
  const doc = documents.get(key); if (doc) doc.touched = ++clock;
  return () => {
    // 另存为后旧虚拟 key 会解析到新 key，避免挂载计数泄漏或误伤新路径的引用。
    const currentKey = resolveKey(base);
    const count = (mountedReferences.get(currentKey) ?? 1) - 1;
    if (count) mountedReferences.set(currentKey, count); else mountedReferences.delete(currentKey);
    const current = documents.get(currentKey); if (current) current.touched = ++clock;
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
  // 虚拟路径只存在于内存：不排队、不读盘；同一个 path 始终解析为同一个模型。
  if (isUntitledPath(path)) return ensureUntitledDocument(workspace, path);
  let doc = getDocument(workspace, path);
  if (doc) { doc.touched = ++clock; if (doc.loading) return doc.loading; await checkDocument(doc); return doc; }
  doc = newDocumentModel(workspace, path);
  const model = doc; documents.set(model.key, model);
  model.loading = read(workspace, path).then(disk => { if (live(model)) adopt(model, disk); return model; })
    .catch(error => { if (live(model)) documents.delete(model.key); throw error; })
    .finally(() => { model.loading = undefined; if (live(model)) { notifyDocuments(); if (model.recheck) void checkDocument(model); queueMicrotask(trimDocumentCache); } });
  return model.loading;
}
function newDocumentModel(workspace: string, path: string): DocumentModel {
  return {
    key: documentKey(workspace, path), workspace, path,
    get raw() { return (this.bom ? "\uFEFF" : "") + this.rawText.toString(); },
    get text() { return this.normalized.toString(); },
    get baseline() { return (this.baselineBom ? "\uFEFF" : "") + this.baselineText.toString(); },
    rawText: Text.empty, normalized: Text.empty, baselineText: Text.empty, baselineBom: false,
    disk: {path, content: null, exists: false, version: "missing", read_only_reason: null},
    bom: false, eol: "\n", dirty: false, saving: false, error: null, external: null, scrollTop: 0, scrollLeft: 0,
    generation: 0, readSequence: 0, contentRevision: 0, historyBytes: 0, touched: ++clock };
}
function ensureUntitledDocument(workspace: string, path: string): DocumentModel {
  const existing = getDocument(workspace, path);
  if (existing) { existing.touched = ++clock; return existing; }
  const match = UNTITLED_PATH.exec(path);
  if (!match) throw new Error("无效的临时文件路径");
  untitledSequence = Math.max(untitledSequence, Number(match[1]));
  const model = newDocumentModel(workspace, path);
  // 虚拟磁盘状态：真实文件尚不存在。占位内容保持为空串，使现有 UI 的可编辑判断（content === null 即只读）仍把它当作普通文本。
  model.disk = { path, content: "", version: "untitled", exists: true, read_only_reason: null };
  model.dirty = true;
  documents.set(model.key, model);
  notifyDocuments();
  return model;
}
/** 新建一个尚未落盘、内容为空的临时文档；在另存成功或用 discardDocument 丢弃前一直保留在内存中。 */
export function createUntitledDocument(workspace: string): DocumentModel {
  let path: string;
  do { path = `${UNTITLED_PREFIX}${++untitledSequence}`; } while (documents.has(documentKey(workspace, path)));
  return ensureUntitledDocument(workspace, path);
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
  // 未命名文档始终视为未保存：即使内容为空（或撤销回空），Ctrl+S / 关闭确认也必须能进入另存流程。
  doc.dirty = isUntitledDocument(doc) || doc.bom !== doc.baselineBom || !doc.rawText.eq(doc.baselineText); doc.error = null;
  contentChanged(doc);
  if (wasDirty !== doc.dirty || hadError) notifyDocuments();
}
export function checkDocument(doc: DocumentModel, changed = false): Promise<void> {
  if (!live(doc) || isUntitledDocument(doc)) return Promise.resolve();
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
  await Promise.all([...documents.values()].filter(doc => !isUntitledDocument(doc) && (referenced(doc) || doc.dirty || doc.saving) && (!workspace || workspaceIdentity(workspace) === workspaceIdentity(doc.workspace))).map(doc => checkDocument(doc, true)));
}
export type UntitledSaveHandler = (doc: DocumentModel) => Promise<boolean>;
let untitledSaveHandler: UntitledSaveHandler | undefined;
/** App 注册“另存为”流程（选择位置、冲突确认、同步更新标签）；guardDocuments 与 saveDocument 都通过它处理未命名文档。 */
export function registerUntitledSaveHandler(handler: UntitledSaveHandler | undefined) { untitledSaveHandler = handler; }
/**
 * 保存未命名文档：通过已注册的另存流程选择目标并落盘。
 * 返回 true 仅表示文档已经成功迁移为工作区内的真实文件；用户取消另存或没有注册处理器时不会触碰虚拟路径。
 */
export async function saveUntitledDocument(doc: DocumentModel): Promise<boolean> {
  if (!isUntitledDocument(doc)) { if (doc.dirty) await saveDocument(doc); return !doc.dirty; }
  if (!live(doc)) return false;
  const handler = untitledSaveHandler;
  if (!handler) throw new Error("未命名文档需要先另存到工作区，当前没有可用的另存流程");
  const saved = await handler(doc);
  return Boolean(saved) && live(doc) && !isUntitledDocument(doc);
}
export async function saveDocument(doc: DocumentModel, expected = doc.disk.version, recreate = false): Promise<void> {
  if (isUntitledDocument(doc)) {
    // 虚拟路径永远不写盘：交给已注册的另存流程（App 的保存位置对话框）。
    if (doc.pending) { await doc.pending.catch(() => {}); return; }
    await saveUntitledDocument(doc);
    return;
  }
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
  const docs = dirtyDocuments(workspace);
  const results = await Promise.allSettled(docs.filter(doc => !isUntitledDocument(doc)).map(doc => saveDocument(doc)));
  const failures = results.filter(result => result.status === "rejected");
  let untitledFailures = 0;
  // 另存需要逐个选择位置/确认冲突，串行处理避免同时弹出多个对话框。
  for (const doc of docs.filter(doc => isUntitledDocument(doc))) {
    try { if (!await saveUntitledDocument(doc)) untitledFailures++; }
    catch { untitledFailures++; }
  }
  const failed = failures.length + untitledFailures;
  if (failed) throw new Error(`${failed} 个文件保存失败，请检查文件中的错误提示`);
}
export interface SaveUntitledOptions { overwrite?: boolean }
export type UntitledSaveConflict = "exists" | "changed" | "target-open";
export interface UntitledSaveResult {
  status: "saved" | "conflict";
  /** 规范化后的工作区相对路径（`/` 分隔）。 */
  path: string;
  /** 成功时为已迁移到目标路径的同一个文档对象；冲突时仍为未命名文档。 */
  doc: DocumentModel;
  /** 目标路径当前在磁盘上的状态；`target-open` 冲突时为 null。 */
  disk: DiskDocument | null;
  /** 冲突原因；成功时为 null。`exists` 可在用户确认后以 `overwrite: true` 重试。 */
  conflict: UntitledSaveConflict | null;
}
/** 校验并规范化另存目标：只接受工作区相对路径，拒绝绝对路径、目录穿越、.git、冒号与空路径段。 */
export function normalizeUntitledTargetPath(targetPath: string): string {
  if (typeof targetPath !== "string" || !targetPath.trim()) throw new Error("保存路径不能为空");
  const normalized = targetPath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) throw new Error("只能保存到当前工作区内的相对路径");
  if (/[\u0000-\u001f]/.test(normalized)) throw new Error("保存路径不能包含控制字符");
  const parts = normalized.split("/");
  for (const part of parts) {
    if (!part) throw new Error("保存路径不能包含空目录名、开头或结尾的斜杠");
    if (part === "." || part === "..") throw new Error("保存路径不能包含 . 或 ..");
    if (part.includes(":")) throw new Error("保存路径不能包含冒号");
    if (!part.trim()) throw new Error("保存路径不能包含空白名称");
    if (part.replace(/[. ]+$/g, "").toLowerCase() === ".git") throw new Error("不能保存到 .git 目录");
  }
  return parts.join("/");
}
/** 把保存对话框返回的绝对路径转换为工作区相对路径；不在工作区内或路径非法时返回 null。 */
export function toWorkspaceRelativePath(workspace: string, targetPath: string): string | null {
  if (typeof workspace !== "string" || typeof targetPath !== "string") return null;
  const root = workspace.replace(/\\/g, "/").replace(/\/+$/, "");
  const target = targetPath.replace(/\\/g, "/");
  const rootId = workspaceIdentity(root), targetId = workspaceIdentity(target);
  let relative: string;
  if (rootId === "/") relative = target.replace(/^\/+/, "");
  else if (targetId.startsWith(`${rootId}/`)) relative = target.slice(root.length + 1);
  else return null;
  try { return normalizeUntitledTargetPath(relative); } catch { return null; }
}
/**
 * 把未命名文档另存到工作区内的相对路径。
 *
 * - 默认 `overwrite: false`：目标已存在时不写入、不抛错，返回 `status: "conflict"`、`conflict: "exists"` 与磁盘现状。
 * - `overwrite: true`：覆盖既有目标；若目标在写入前被外部修改/删除，返回 `conflict: "changed"` 而不是静默覆盖。
 * - 成功时同一个 `DocumentModel` 原地迁移 key/path/disk/baseline，并迁移引用、挂载计数、内容订阅与旧 key 别名；
 *   之后继续编辑走普通 `saveDocument`（Ctrl+S 不再需要另存）。保存期间的新输入会保留并重新标记为 dirty。
 * - 失败/冲突时文档保持未命名且内容不丢；目标路径已存在另一个内存文档模型时返回 `conflict: "target-open"`。
 */
export async function saveUntitledDocumentAs(doc: DocumentModel, targetPath: string, options: SaveUntitledOptions = {}): Promise<UntitledSaveResult> {
  if (!isUntitledDocument(doc)) throw new Error("只有未命名文档可以另存为");
  if (!live(doc)) throw new Error("临时文档已关闭，无法保存");
  const path = normalizeUntitledTargetPath(targetPath);
  if (doc.pending) {
    await doc.pending.catch(() => {});
    if (!live(doc)) throw new Error("临时文档已关闭，无法保存");
    if (!isUntitledDocument(doc)) throw new Error("临时文档已完成另存，请勿重复保存");
  }
  const targetKey = resolveKey(documentKey(doc.workspace, path));
  const claimed = documents.get(targetKey);
  if (claimed && claimed !== doc) return { status: "conflict", path, doc, disk: null, conflict: "target-open" };
  const overwrite = options.overwrite === true;
  const raw = doc.rawText, bom = doc.bom, content = doc.raw;
  doc.saving = true; doc.readSequence++; doc.error = null; notifyDocuments();
  let outcome: UntitledSaveResult | undefined;
  const task = (async () => {
    try {
      // 延后一个微任务再发 IPC：先让 doc.pending 赋值完成，任何同步抛出也走统一的清理路径。
      const result = await Promise.resolve().then(() => documentIO.saveAs(doc.workspace, path, content, overwrite));
      if (!live(doc) || !isUntitledDocument(doc)) throw new Error("临时文档状态已变化，另存结果未应用");
      if (!result.saved) {
        outcome = { status: "conflict", path, doc, disk: result.document, conflict: result.conflict ?? (result.document.exists ? "exists" : "changed") };
        return;
      }
      // 写入期间目标 key 可能被另一个标签页/文档模型占用：保留临时文档并报告冲突，不覆盖内存中的另一个模型。
      const claimant = documents.get(targetKey);
      if (claimant && claimant !== doc) {
        outcome = { status: "conflict", path, doc, disk: result.document, conflict: "target-open" };
        return;
      }
      const oldKey = doc.key;
      if (references.has(oldKey)) { references.delete(oldKey); references.add(targetKey); }
      const mounted = mountedReferences.get(oldKey);
      if (mounted) { mountedReferences.delete(oldKey); mountedReferences.set(targetKey, (mountedReferences.get(targetKey) ?? 0) + mounted); }
      const listeners = contentListeners.get(oldKey);
      if (listeners) {
        contentListeners.delete(oldKey);
        const targetListeners = contentListeners.get(targetKey);
        if (targetListeners && targetListeners !== listeners) for (const fn of listeners) targetListeners.add(fn);
        else contentListeners.set(targetKey, listeners);
      }
      documents.delete(oldKey);
      keyAliases.set(oldKey, targetKey);
      documents.set(targetKey, doc);
      doc.key = targetKey; doc.path = path; doc.disk = result.document;
      doc.baselineText = raw; doc.baselineBom = bom; doc.external = null; doc.error = null;
      doc.generation++; doc.touched = ++clock;
      doc.dirty = doc.bom !== bom || !doc.rawText.eq(raw);
      outcome = { status: "saved", path, doc, disk: result.document, conflict: null };
      window.dispatchEvent(new CustomEvent("documents:saved", { detail: doc.workspace }));
    } catch (error) {
      if (live(doc)) doc.error = String(error);
      throw error;
    } finally {
      doc.saving = false; doc.pending = undefined;
      if (live(doc)) { notifyDocuments(); if (doc.recheck) void checkDocument(doc); trimDocumentCache(); }
    }
  })();
  doc.pending = task.then(() => undefined, () => undefined);
  await task;
  return outcome!;
}
function disposeDocument(doc: DocumentModel) {
  doc.readSequence++;
  if (documents.get(doc.key) === doc) documents.delete(doc.key);
  // 已关闭/丢弃的临时文档不再是待保存草稿，避免 guardDocuments 的收尾检查把它当成未保存修改。
  doc.dirty = false;
  doc.external = null;
  references.delete(doc.key);
  mountedReferences.delete(doc.key);
  contentListeners.delete(doc.key);
  // 该文档可能正是某个别名指向的目标：清理后旧虚拟 key 不再解析到已丢弃的文档。
  pruneKeyAliases();
  notifyDocuments();
  queueMicrotask(trimDocumentCache);
}
export async function discardDocument(doc: DocumentModel) {
  if (doc.pending) await doc.pending.catch(() => {});
  // 临时文档没有磁盘版本：丢弃即连同内存模型一起关闭。
  if (isUntitledDocument(doc)) { if (live(doc)) disposeDocument(doc); return; }
  const sequence = ++doc.readSequence, disk = await read(doc.workspace, doc.path);
  if (live(doc) && sequence === doc.readSequence) { adopt(doc, disk); notifyDocuments(); trimDocumentCache(); }
}
export function forgetWorkspace(workspace: string) {
  for (const [key, doc] of documents) if (workspaceIdentity(doc.workspace) === workspaceIdentity(workspace)) { doc.readSequence++; documents.delete(key); references.delete(key); mountedReferences.delete(key); }
  pruneKeyAliases();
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
    doc.readSequence++; documents.delete(key); references.delete(key); mountedReferences.delete(key); changed = true;
  }
  if (changed) { pruneKeyAliases(); notifyDocuments(); }
}
