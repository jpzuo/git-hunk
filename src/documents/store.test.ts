// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { history, invertedEffects, undo, redo } from "@codemirror/commands";
import { documentIO, type DiskDocument } from "./io";
import { checkDocument, dirtyDocuments, discardDocument, documentCacheMetrics, documentKey, forgetWorkspace, getDocument, openDocument, rawDocumentField, refreshDocuments, restoreDocumentEndings, retainDocument, saveAllDocuments, saveDocument, setDocumentReferences, subscribeDocuments, trimDocumentCache, updateDocument } from "./store";
import { guardDocuments, guardGitDocuments, registerDocumentQuestions } from "./guards";
vi.mock("./io", () => ({documentIO: {read: vi.fn(), save: vi.fn()}}));
const disk = (content: string | null, version = String(content)): DiskDocument => ({path: "a.ts", content, version, exists: content !== null, read_only_reason: null});
const edit = (doc: Awaited<ReturnType<typeof openDocument>>, changes: {from: number; to?: number; insert: string}) => {
  const transaction = EditorState.create({doc: doc.text}).update({changes}); updateDocument(doc, transaction);
};
beforeEach(() => { vi.mocked(documentIO.read).mockReset(); vi.mocked(documentIO.save).mockReset(); });
afterEach(() => { setDocumentReferences([]); forgetWorkspace("C:/repo"); forgetWorkspace("C:/other"); registerDocumentQuestions(undefined); });
describe("shared workspace documents", () => {
  it("bounds closed documents, retaining tab references across workspaces and drafts", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base"));
    const first = await openDocument("C:/repo", "pinned"), other = await openDocument("C:/other", "pinned");
    setDocumentReferences([first.key, other.key]);
    const draft = await openDocument("C:/repo", "draft"); edit(draft, {from: 4, insert: "!"});
    for (let i = 0; i < 30; i++) await openDocument("C:/repo", `file${i}`);
    trimDocumentCache(); expect(documentCacheMetrics().entries).toBe(20);
    expect(getDocument("C:/repo", "file0")).toBeUndefined();
    expect(getDocument("C:/repo", "pinned")).toBe(first); expect(getDocument("C:/other", "pinned")).toBe(other);
    expect(getDocument("C:/repo", "draft")).toBe(draft);
    vi.mocked(documentIO.read).mockClear(); await refreshDocuments();
    expect(documentIO.read).toHaveBeenCalledTimes(3);
  });
  it("evicts a single closed entry exceeding the byte budget", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("x".repeat(5 * 1024 * 1024)));
    const release = retainDocument("C:/repo", "huge");
    await openDocument("C:/repo", "huge"); release(); trimDocumentCache();
    expect(getDocument("C:/repo", "huge")).toBeUndefined();
  });
  it("coalesces reads and queues just one follow-up for changes during a read", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base")); const doc = await openDocument("C:/repo", "a.ts");
    let finish!: (disk: DiskDocument) => void;
    vi.mocked(documentIO.read).mockClear().mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const first = checkDocument(doc);
    expect(checkDocument(doc)).toBe(first); checkDocument(doc, true); checkDocument(doc, true);
    finish(disk("base")); await first; expect(documentIO.read).toHaveBeenCalledTimes(2);
    let late!: (disk: DiskDocument) => void;
    vi.mocked(documentIO.read).mockImplementationOnce(() => new Promise(resolve => {late = resolve;}));
    const checking = checkDocument(doc); forgetWorkspace("C:/repo"); late(disk("late")); await checking;
    expect(getDocument("C:/repo", "a.ts")).toBeUndefined(); expect(doc.text).toBe("base");
  });
  it("limits reads to four and ignores a forgotten initial load", async () => {
    const finish: ((disk: DiskDocument) => void)[] = []; let active = 0, maximum = 0;
    vi.mocked(documentIO.read).mockImplementation(() => new Promise(resolve => {
      maximum = Math.max(maximum, ++active); finish.push(value => {active--; resolve(value);});
    }));
    const tasks = Array.from({length: 10}, (_, i) => openDocument("C:/repo", `file${i}`));
    expect(documentIO.read).toHaveBeenCalledTimes(4); forgetWorkspace("C:/repo");
    for (let i = 0; i < 10; i++) { finish[i](disk("base")); await Promise.resolve(); await Promise.resolve(); }
    await Promise.all(tasks); expect(maximum).toBe(4); expect(getDocument("C:/repo", "file0")).toBeUndefined();
  });
  it("uses persistent raw snapshots for mixed endings, multi-range edits, undo and redo", async () => {
    const original = "\uFEFFone\r\ntwo\n中文😀\r\n";
    vi.mocked(documentIO.read).mockResolvedValue(disk(original)); const doc = await openDocument("C:/repo", "a.ts");
    const raw = rawDocumentField(doc);
    let state = EditorState.create({doc: doc.normalized, extensions: [history(), raw, invertedEffects.of(tr => tr.docChanged ? [restoreDocumentEndings.of(tr.startState.field(raw))] : [])]});
    const dispatch = (tr: ReturnType<EditorState["update"]>) => {state = tr.state; updateDocument(doc, tr, tr.state.field(raw));};
    dispatch(state.update({changes: [{from: 0, to: 3, insert: "ONE"}, {from: 8, to: 12, insert: "你好😀\nend"}]}));
    const changed = doc.raw; expect(changed).toContain("ONE\r\ntwo\n你好😀\r\nend");
    expect(undo({get state() {return state;}, dispatch})).toBe(true); expect(doc.raw).toBe(original); expect(doc.dirty).toBe(false);
    expect(redo({get state() {return state;}, dispatch})).toBe(true); expect(doc.raw).toBe(changed);
  });
  it("rechecks external changes signalled while saving without losing newer input", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base", "1"));
    const doc = await openDocument("C:/repo", "a.ts"); edit(doc, {from: 4, insert: " saved"});
    let finish!: (value: {saved: boolean; document: DiskDocument}) => void;
    vi.mocked(documentIO.save).mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const saving = saveDocument(doc);
    await checkDocument(doc, true); edit(doc, {from: 10, insert: " draft"});
    vi.mocked(documentIO.read).mockResolvedValue(disk("external after save", "3"));
    finish({saved: true, document: disk("base saved", "2")}); await saving; await doc.checking;
    expect(doc.raw).toBe("base saved draft"); expect(doc.dirty).toBe(true); expect(doc.external?.content).toBe("external after save");
  });
  it("preserves recently closed editor state unless the disk changed, and only emits dirty transitions", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base")); const doc = await openDocument("C:/repo", "a.ts");
    const notifications = vi.fn(); const stop = subscribeDocuments(notifications);
    edit(doc, {from: 4, insert: "!"}); edit(doc, {from: 5, insert: "!"}); expect(notifications).toHaveBeenCalledTimes(1); stop();
    vi.mocked(documentIO.save).mockImplementation(async (_w, _p, content) => ({saved: true, document: disk(content)})); await saveDocument(doc);
    const state = EditorState.create({doc: doc.normalized}); doc.state = state;
    vi.mocked(documentIO.read).mockResolvedValue(disk(doc.raw));
    expect(await openDocument("C:/repo", "a.ts")).toBe(doc); expect(doc.state).toBe(state);
    vi.mocked(documentIO.read).mockResolvedValue(disk("external")); await openDocument("C:/repo", "a.ts");
    expect(doc.state).toBeUndefined(); expect(doc.text).toBe("external");
    expect(documentKey("C:/repo", "a.ts")).toBe(doc.key);
  });
  it("shares Windows path identities and preserves BOM, mixed line endings and EOF", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("\uFEFFone\r\ntwo\nlast"));
    const doc = await openDocument("C:/repo", "a.ts");
    expect(getDocument("c:/REPO", "A.ts")).toBe(doc);
    edit(doc, {from: 4, to: 7, insert: "TWO"});
    expect(doc.raw).toBe("\uFEFFone\r\nTWO\nlast");
    expect(doc.dirty).toBe(true);
    vi.mocked(documentIO.save).mockImplementation(async (_workspace, _path, content) => ({saved: true, document: disk(content, "saved")}));
    await saveDocument(doc);
    await saveDocument(doc);
    expect(documentIO.save).toHaveBeenCalledWith("C:/repo", "a.ts", "\uFEFFone\r\nTWO\nlast", "\uFEFFone\r\ntwo\nlast", false);
    expect(documentIO.save).toHaveBeenCalledTimes(1);
    expect(doc.dirty).toBe(false);
  });
  it("retains edits typed during saving, and does not adopt a stale read", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("old", "1"));
    const doc = await openDocument("C:/repo", "a.ts"); edit(doc, {from: 0, to: 3, insert: "saved"});
    let completeRead!: (disk: DiskDocument) => void;
    vi.mocked(documentIO.read).mockImplementationOnce(() => new Promise(resolve => { completeRead = resolve; }));
    const checking = checkDocument(doc);
    let complete!: (result: {saved: boolean; document: DiskDocument}) => void;
    vi.mocked(documentIO.save).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const saving = saveDocument(doc); edit(doc, {from: 5, insert: " plus"});
    complete({saved: true, document: disk("saved", "2")}); await saving;
    completeRead(disk("old", "1")); await checking;
    expect(doc.raw).toBe("saved plus"); expect(doc.baseline).toBe("saved"); expect(doc.dirty).toBe(true); expect(doc.external).toBe(null);
  });
  it("keeps drafts on external changes, deletion and save errors", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base", "1"));
    const doc = await openDocument("C:/repo", "a.ts"); edit(doc, {from: 4, insert: " draft"});
    vi.mocked(documentIO.read).mockResolvedValue(disk(null, "missing")); await checkDocument(doc);
    expect(doc.raw).toBe("base draft"); expect(doc.external?.exists).toBe(false);
    vi.mocked(documentIO.save).mockRejectedValueOnce(new Error("permission"));
    await expect(saveDocument(doc)).rejects.toThrow("permission"); expect(doc.dirty).toBe(true);
    vi.mocked(documentIO.save).mockResolvedValueOnce({saved: false, document: disk("external", "2")});
    await expect(saveDocument(doc)).rejects.toThrow("磁盘内容已变化"); expect(doc.raw).toBe("base draft");
    vi.mocked(documentIO.read).mockResolvedValue(disk("external", "2")); await discardDocument(doc);
    expect(doc.raw).toBe("external"); expect(doc.dirty).toBe(false);
  });
  it("saves inactive workspaces independently and reports partial save-all failures", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base"));
    const first = await openDocument("C:/repo", "a.ts"), other = await openDocument("C:/other", "a.ts");
    edit(first, {from: 4, insert: " A"}); edit(other, {from: 4, insert: " B"});
    vi.mocked(documentIO.save).mockImplementation(async (workspace, _path, content) => { if (workspace === "C:/repo") throw new Error("locked"); return {saved: true, document: disk(content)}; });
    await expect(saveAllDocuments()).rejects.toThrow("1 个文件");
    expect(first.dirty).toBe(true); expect(other.dirty).toBe(false);
    expect(documentIO.save).toHaveBeenCalledWith("C:/other", "a.ts", "base B", "base", false);
  });
  it("auto-saves drafts for Git operations, keeps them when save fails, and blocks stale hunks", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base")); const doc = await openDocument("C:/repo", "a.ts"); edit(doc, {from: 4, insert: " draft"});
    vi.mocked(documentIO.save).mockRejectedValueOnce(new Error("locked"));
    registerDocumentQuestions(question => question.resolve("cancel"));
    expect(await guardDocuments(dirtyDocuments())).toBe(false);
    expect(doc.dirty).toBe(true);
    await expect(guardGitDocuments("C:/repo", "repo_stage_hunk", {path: "a.ts"})).rejects.toThrow("先保存");
    vi.mocked(documentIO.save).mockImplementation(async (_workspace, _path, content) => ({saved: true, document: disk(content)}));
    await expect(guardGitDocuments("C:/repo", "repo_stage_file", {path: "a.ts"})).resolves.toBeUndefined();
    expect(doc.dirty).toBe(false);
    expect(guardGitDocuments("C:/repo", "repo_commit")).toBeUndefined();
  });
  it("auto-saves dirty documents before closing without asking when saving succeeds", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base"));
    const doc = await openDocument("C:/repo", "a.ts"); edit(doc, {from: 4, insert: " draft"});
    const asked = vi.fn();
    registerDocumentQuestions(question => { asked(question); question.resolve("cancel"); });
    vi.mocked(documentIO.save).mockImplementation(async (_workspace, _path, content) => ({saved: true, document: disk(content)}));
    expect(await guardDocuments(dirtyDocuments())).toBe(true);
    expect(asked).not.toHaveBeenCalled();
    expect(doc.dirty).toBe(false);
  });
  it("matches draft paths under renamed or deleted directories and leaves unrelated drafts untouched", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base"));
    const child = await openDocument("C:/repo", "dir/a.ts");
    const other = await openDocument("C:/repo", "other.ts");
    edit(child, {from: 4, insert: " child"}); edit(other, {from: 4, insert: " other"});
    expect(dirtyDocuments("C:/repo", ["dir"])).toEqual([child]);
    expect(dirtyDocuments("C:/repo", ["dir/"])).toEqual([child]);
    expect(dirtyDocuments("C:/repo", ["dir-other"])).toEqual([]);
  });
});
