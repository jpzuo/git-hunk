// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { documentIO, type DiskDocument } from "./io";
import { checkDocument, dirtyDocuments, discardDocument, forgetWorkspace, getDocument, openDocument, saveAllDocuments, saveDocument, updateDocument } from "./store";
import { guardDocuments, guardGitDocuments, registerDocumentQuestions } from "./guards";
vi.mock("./io", () => ({documentIO: {read: vi.fn(), save: vi.fn()}}));
const disk = (content: string | null, version = String(content)): DiskDocument => ({path: "a.ts", content, version, exists: content !== null, read_only_reason: null});
const edit = (doc: Awaited<ReturnType<typeof openDocument>>, changes: {from: number; to?: number; insert: string}) => {
  const transaction = EditorState.create({doc: doc.text}).update({changes}); updateDocument(doc, transaction);
};
beforeEach(() => { vi.mocked(documentIO.read).mockReset(); vi.mocked(documentIO.save).mockReset(); });
afterEach(() => { forgetWorkspace("C:/repo"); forgetWorkspace("C:/other"); registerDocumentQuestions(undefined); });
describe("shared workspace documents", () => {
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
  it("cancels closure and Git operations without losing the draft, blocks stale hunks", async () => {
    vi.mocked(documentIO.read).mockResolvedValue(disk("base")); const doc = await openDocument("C:/repo", "a.ts"); edit(doc, {from: 4, insert: " draft"});
    registerDocumentQuestions(question => question.resolve("cancel"));
    expect(await guardDocuments(dirtyDocuments())).toBe(false);
    await expect(guardGitDocuments("C:/repo", "repo_stage_file", {path: "a.ts"})).rejects.toThrow("取消");
    await expect(guardGitDocuments("C:/repo", "repo_stage_hunk", {path: "a.ts"})).rejects.toThrow("先保存");
    expect(guardGitDocuments("C:/repo", "repo_commit")).toBeUndefined();
    expect(doc.dirty).toBe(true);
  });
});
