// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { documentIO, type DiskDocument, type SaveAsResult } from "./io";
import {
  checkDocument, createUntitledDocument, dirtyDocuments, discardDocument, documentKey, forgetDocuments, forgetWorkspace,
  getDocument, isUntitledDocument, isUntitledPath, normalizeUntitledTargetPath, openDocument, refreshDocuments,
  registerUntitledSaveHandler, retainDocument, saveAllDocuments, saveDocument, saveUntitledDocumentAs,
  setDocumentReferences, subscribeDocumentContent, toWorkspaceRelativePath, trimDocumentCache, untitledDocumentLabel,
  updateDocument, type DocumentModel,
} from "./store";
import { guardDocuments, guardGitDocuments, registerDocumentQuestions, type DocumentQuestion } from "./guards";

vi.mock("./io", () => ({ documentIO: { read: vi.fn(), save: vi.fn(), saveAs: vi.fn() } }));
const WS = "C:/repo";
const OTHER = "C:/other";
const disk = (path: string, content: string | null, version = `v:${content}`): DiskDocument => ({
  path, content, version, exists: content !== null, read_only_reason: null,
});
const savedAs = (path: string, content: string, version = "v:saved"): SaveAsResult => ({
  saved: true, conflict: null, document: disk(path, content, version),
});
const typeText = (doc: DocumentModel, insert: string, from = 0, to = from) => {
  const transaction = EditorState.create({ doc: doc.text }).update({ changes: { from, to, insert } });
  updateDocument(doc, transaction);
};
const big = "x".repeat(2 * 1024 * 1024);

beforeEach(() => {
  vi.mocked(documentIO.read).mockReset();
  vi.mocked(documentIO.save).mockReset();
  vi.mocked(documentIO.saveAs).mockReset();
  registerUntitledSaveHandler(undefined);
});
afterEach(() => {
  setDocumentReferences([]);
  registerDocumentQuestions(undefined);
  registerUntitledSaveHandler(undefined);
  forgetWorkspace(WS);
  forgetWorkspace(OTHER);
});

describe("untitled documents", () => {
  it("create in-memory drafts that never touch the disk and stay dirty until saved", async () => {
    const first = createUntitledDocument(WS);
    const second = createUntitledDocument(WS);
    expect(first.path).toMatch(/^untitled:\d+$/);
    expect(isUntitledPath(first.path)).toBe(true);
    expect(isUntitledDocument(first)).toBe(true);
    expect(isUntitledPath("src/untitled.ts")).toBe(false);
    expect(isUntitledPath("notes/untitled:1")).toBe(false);
    expect(isUntitledDocument(null)).toBe(false);
    expect(first.key).toBe(documentKey(WS, first.path));
    expect(second.path).not.toBe(first.path);
    expect(first.raw).toBe("");
    expect(first.text).toBe("");
    expect(first.rawText.length).toBe(0);
    expect(first.baseline).toBe("");
    expect(first.dirty).toBe(true);
    expect(first.saving).toBe(false);
    expect(first.error).toBeNull();
    // 虚拟磁盘占位：不会被现有 UI 判成只读或“工作区中不存在”。
    expect(first.disk).toMatchObject({ path: first.path, content: "", exists: true, read_only_reason: null, version: "untitled" });
    expect(getDocument(WS, first.path)).toBe(first);
    expect(getDocument("c:/REPO", first.path)).toBe(first);
    expect(getDocument(OTHER, first.path)).toBeUndefined();
    expect(dirtyDocuments(WS)).toEqual(expect.arrayContaining([first, second]));
    expect(untitledDocumentLabel(first.path)).toBe(`未命名 ${first.path.split(":")[1]}`);
    expect(documentIO.read).not.toHaveBeenCalled();

    typeText(first, "hello");
    expect(first.text).toBe("hello");
    expect(first.dirty).toBe(true);
    // 撤销（编辑回空内容）后仍是未保存的临时文档，Ctrl+S 应继续触发另存。
    typeText(first, "", 0, 5);
    expect(first.text).toBe("");
    expect(first.dirty).toBe(true);

    await checkDocument(first);
    expect(await openDocument(WS, first.path)).toBe(first);
    await refreshDocuments();
    trimDocumentCache();
    expect(documentIO.read).not.toHaveBeenCalled();
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).not.toHaveBeenCalled();
    expect(getDocument(WS, first.path)).toBe(first);

    // 显式打开虚拟路径也为纯内存模型，并推进序号避免后续冲突。
    const restored = await openDocument(WS, "untitled:4242");
    expect(restored.path).toBe("untitled:4242");
    expect(isUntitledDocument(restored)).toBe(true);
    expect(restored.dirty).toBe(true);
    expect(getDocument(WS, "untitled:4242")).toBe(restored);
    const next = createUntitledDocument(WS);
    expect(Number(next.path.split(":")[1])).toBeGreaterThan(4242);
    expect(documentIO.read).not.toHaveBeenCalled();

    await discardDocument(restored);
    expect(getDocument(WS, "untitled:4242")).toBeUndefined();
    forgetWorkspace(WS);
    expect(getDocument(WS, first.path)).toBeUndefined();
    expect(getDocument(WS, next.path)).toBeUndefined();
    expect(dirtyDocuments(WS)).toEqual([]);
    expect(documentIO.read).not.toHaveBeenCalled();
  });

  it("migrates identity, listeners and saved events when save-as succeeds, then saves normally", async () => {
    const doc = createUntitledDocument(WS);
    const oldKey = doc.key, oldPath = doc.path;
    typeText(doc, "hello\n");
    setDocumentReferences([oldKey]);
    const listener = vi.fn();
    const unsubscribe = subscribeDocumentContent(oldKey, listener);
    const savedEvents: string[] = [];
    const onSaved = (event: Event) => savedEvents.push((event as CustomEvent<string>).detail);
    window.addEventListener("documents:saved", onSaved);
    try {
      vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("src/new.ts", "hello\n", "v1"));
      const result = await saveUntitledDocumentAs(doc, "src\\new.ts");
      expect(documentIO.saveAs).toHaveBeenCalledExactlyOnceWith(WS, "src/new.ts", "hello\n", false);
      expect(documentIO.save).not.toHaveBeenCalled();
      expect(result).toEqual({ status: "saved", path: "src/new.ts", doc, disk: disk("src/new.ts", "hello\n", "v1"), conflict: null });
      expect(result.doc).toBe(doc);
      expect(doc.key).toBe(documentKey(WS, "src/new.ts"));
      expect(doc.path).toBe("src/new.ts");
      expect(isUntitledDocument(doc)).toBe(false);
      expect(doc.baseline).toBe("hello\n");
      expect(doc.dirty).toBe(false);
      expect(doc.error).toBeNull();
      expect(doc.saving).toBe(false);
      expect(doc.pending).toBeUndefined();
      expect(getDocument(WS, "src/new.ts")).toBe(doc);
      // 旧虚拟路径仍能解析到迁移后的模型，直到目标文档被移除。
      expect(getDocument(WS, oldPath)).toBe(doc);
      expect(savedEvents).toEqual([WS]);

      // 内容订阅按旧 key 注册，迁移后仍收到新编辑。
      typeText(doc, "!", 6, 6);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(doc.raw).toBe("hello\n!");
      expect(doc.dirty).toBe(true);
      unsubscribe();
      typeText(doc, "?", 7, 7);
      expect(listener).toHaveBeenCalledTimes(1);

      // 迁移后 Ctrl+S 走普通保存，目标版本来自真实磁盘状态。
      vi.mocked(documentIO.save).mockResolvedValueOnce({ saved: true, document: disk("src/new.ts", "hello\n!?", "v2") });
      await saveDocument(doc);
      expect(documentIO.save).toHaveBeenCalledExactlyOnceWith(WS, "src/new.ts", "hello\n!?", "v1", false);
      expect(documentIO.saveAs).toHaveBeenCalledTimes(1);
      expect(doc.dirty).toBe(false);
      expect(doc.disk.version).toBe("v2");
    } finally {
      window.removeEventListener("documents:saved", onSaved);
    }

    // 目标被移除后，旧虚拟 key 不再解析到已不在的模型。
    forgetDocuments(WS, ["src/new.ts"]);
    expect(getDocument(WS, "src/new.ts")).toBeUndefined();
    expect(getDocument(WS, oldPath)).toBeUndefined();
  });

  it("migrates tab references across save-as so the saved model survives cache trimming", async () => {
    const doc = createUntitledDocument(WS);
    const oldKey = doc.key;
    typeText(doc, "data");
    setDocumentReferences([oldKey]);
    vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("kept.txt", "data", "v1"));
    await saveUntitledDocumentAs(doc, "kept.txt");
    // 迁移后新 key 已被引用；打开 25 个超过缓存预算的冷文档，最旧的 saved 文档必须因引用被保留。
    vi.mocked(documentIO.read).mockResolvedValue(disk("cold.txt", big, "cold"));
    for (let i = 0; i < 25; i++) await openDocument(WS, `cold${i}.txt`);
    trimDocumentCache();
    expect(getDocument(WS, "kept.txt")).toBe(doc);
    // 引用真正移除后（模拟标签关闭）即可被回收。
    setDocumentReferences([]);
    vi.mocked(documentIO.read).mockResolvedValue(disk("small.txt", "s", "small"));
    for (let i = 0; i < 25; i++) await openDocument(WS, `small${i}.txt`);
    trimDocumentCache();
    expect(getDocument(WS, "kept.txt")).toBeUndefined();
  });

  it("migrates mounted references and lets the original release closure decrement the new key", async () => {
    const doc = createUntitledDocument(WS);
    const oldPath = doc.path;
    typeText(doc, big);
    const release = retainDocument(WS, oldPath);
    setDocumentReferences([]);
    vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("big.txt", big, "v1"));
    await saveUntitledDocumentAs(doc, "big.txt");
    // 没有标签引用，只有从旧虚拟路径迁移来的挂载计数。
    vi.mocked(documentIO.read).mockResolvedValue(disk("cold.txt", big, "cold"));
    for (let i = 0; i < 20; i++) await openDocument(WS, `cold${i}.txt`);
    trimDocumentCache();
    expect(getDocument(WS, "big.txt")).toBe(doc);
    expect(getDocument(WS, "cold19.txt")).toBeDefined();
    // 旧的 release 闭包（基于统一前的路径/key）必须释放新 key 的计数。
    release();
    for (let i = 20; i < 40; i++) await openDocument(WS, `cold${i}.txt`);
    trimDocumentCache();
    expect(getDocument(WS, "big.txt")).toBeUndefined();
  });

  it("keeps edits typed while save-as is in flight dirty and rejects a second concurrent save", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "first");
    let finish!: (result: SaveAsResult) => void;
    vi.mocked(documentIO.saveAs).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const saving = saveUntitledDocumentAs(doc, "race.txt");
    await Promise.resolve();
    expect(doc.saving).toBe(true);
    expect(doc.pending).toBeDefined();
    // 另存期间继续输入：内容保留，保存完成后仍标记为 dirty。
    typeText(doc, " + typed", 5, 5);
    const second = saveUntitledDocumentAs(doc, "other.txt");
    const secondRejection = expect(second).rejects.toThrow("已完成另存");
    finish(savedAs("race.txt", "first", "v1"));
    const result = await saving;
    await secondRejection;
    expect(result.status).toBe("saved");
    expect(doc.path).toBe("race.txt");
    expect(doc.baseline).toBe("first");
    expect(doc.raw).toBe("first + typed");
    expect(doc.dirty).toBe(true);
    expect(doc.disk.version).toBe("v1");
    expect(doc.saving).toBe(false);
    expect(doc.pending).toBeUndefined();
    vi.mocked(documentIO.save).mockResolvedValueOnce({ saved: true, document: disk("race.txt", "first + typed", "v2") });
    await saveDocument(doc);
    expect(documentIO.save).toHaveBeenCalledExactlyOnceWith(WS, "race.txt", "first + typed", "v1", false);
    expect(doc.dirty).toBe(false);
  });
});

describe("untitled save-as conflicts and validation", () => {
  it("reports conflicts without overwriting, supports explicit overwrite, and keeps the draft on failure", async () => {
    const doc = createUntitledDocument(WS);
    const oldPath = doc.path, oldKey = doc.key;
    typeText(doc, "draft");

    const existing = disk("notes.txt", "existing", "disk-v1");
    vi.mocked(documentIO.saveAs).mockResolvedValueOnce({ saved: false, conflict: "exists", document: existing });
    const conflict = await saveUntitledDocumentAs(doc, "notes.txt");
    expect(conflict).toEqual({ status: "conflict", path: "notes.txt", doc, disk: existing, conflict: "exists" });
    expect(isUntitledDocument(doc)).toBe(true);
    expect(doc.key).toBe(oldKey);
    expect(doc.path).toBe(oldPath);
    expect(doc.raw).toBe("draft");
    expect(doc.dirty).toBe(true);
    expect(doc.error).toBeNull();
    expect(doc.saving).toBe(false);
    expect(doc.pending).toBeUndefined();
    expect(getDocument(WS, oldPath)).toBe(doc);
    expect(getDocument(WS, "notes.txt")).toBeUndefined();
    expect(documentIO.save).not.toHaveBeenCalled();

    // 已获准覆盖，但保存期间目标被外部修改：返回 changed，不迁移、不丢草稿。
    vi.mocked(documentIO.saveAs).mockResolvedValueOnce({ saved: false, conflict: "changed", document: disk("notes.txt", "external edit", "disk-v2") });
    const changed = await saveUntitledDocumentAs(doc, "notes.txt", { overwrite: true });
    expect(documentIO.saveAs).toHaveBeenLastCalledWith(WS, "notes.txt", "draft", true);
    expect(changed).toMatchObject({ status: "conflict", conflict: "changed", disk: { content: "external edit" } });
    expect(isUntitledDocument(doc)).toBe(true);
    expect(doc.raw).toBe("draft");
    expect(getDocument(WS, "notes.txt")).toBeUndefined();

    // 后端失败：文档保持未命名、记录错误并清理 saving/pending，之后仍可重试。
    vi.mocked(documentIO.saveAs).mockRejectedValueOnce(new Error("io error: disk full"));
    await expect(saveUntitledDocumentAs(doc, "notes.txt")).rejects.toThrow("disk full");
    expect(isUntitledDocument(doc)).toBe(true);
    expect(doc.raw).toBe("draft");
    expect(doc.dirty).toBe(true);
    expect(doc.error).toContain("disk full");
    expect(doc.saving).toBe(false);
    expect(doc.pending).toBeUndefined();
    expect(getDocument(WS, oldPath)).toBe(doc);

    // 用户确认覆盖且后端成功：迁移并清除错误。
    vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("notes.txt", "draft", "disk-v3"));
    const overwritten = await saveUntitledDocumentAs(doc, "notes.txt", { overwrite: true });
    expect(overwritten.status).toBe("saved");
    expect(doc.error).toBeNull();
    expect(doc.path).toBe("notes.txt");
    expect(doc.key).toBe(documentKey(WS, "notes.txt"));
    expect(doc.dirty).toBe(false);
    expect(doc.disk.version).toBe("disk-v3");
    expect(getDocument(WS, oldPath)).toBe(doc);
    expect(getDocument(WS, "notes.txt")).toBe(doc);
    expect(documentIO.save).not.toHaveBeenCalled();
  });

  it("returns a target-open conflict instead of clobbering another in-memory document", async () => {
    vi.mocked(documentIO.read).mockResolvedValueOnce(disk("real.ts", "real", "base"));
    const real = await openDocument(WS, "real.ts");
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    const result = await saveUntitledDocumentAs(doc, "real.ts");
    expect(result).toMatchObject({ status: "conflict", conflict: "target-open", disk: null });
    expect(documentIO.saveAs).not.toHaveBeenCalled();
    expect(isUntitledDocument(doc)).toBe(true);
    expect(doc.raw).toBe("draft");
    expect(getDocument(WS, "real.ts")).toBe(real);
    expect(real.raw).toBe("real");
    expect(real.dirty).toBe(false);
  });

  it("keeps the untitled model when the target is opened by another tab while the write is in flight", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    vi.mocked(documentIO.saveAs).mockImplementationOnce(async () => {
      vi.mocked(documentIO.read).mockResolvedValueOnce(disk("notes.txt", "opened during save", "open-v1"));
      await openDocument(WS, "notes.txt");
      return savedAs("notes.txt", "draft", "saved-v1");
    });
    const result = await saveUntitledDocumentAs(doc, "notes.txt");
    expect(result).toMatchObject({ status: "conflict", conflict: "target-open" });
    expect(result.disk?.version).toBe("saved-v1");
    expect(isUntitledDocument(doc)).toBe(true);
    expect(doc.path).not.toBe("notes.txt");
    expect(doc.raw).toBe("draft");
    expect(doc.dirty).toBe(true);
    expect(doc.saving).toBe(false);
    expect(doc.pending).toBeUndefined();
    expect(getDocument(WS, "notes.txt")?.raw).toBe("opened during save");
    // 原临时文档仍可继续编辑并另存到其他位置。
    typeText(doc, "!", 5, 5);
    vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("other.txt", "draft!", "v2"));
    const retried = await saveUntitledDocumentAs(doc, "other.txt");
    expect(retried.status).toBe("saved");
    expect(doc.path).toBe("other.txt");
  });

  it("validates workspace-relative targets and converts dialog paths", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    const invalid = [
      "", "   ", "../outside.txt", "src/../../outside.txt", "/etc/passwd", "C:/outside.txt", "C:\\outside.txt",
      "src//file.ts", "src/", "src/./file.ts", ".git/config", ".GIT/hooks/pre-commit", ".git./config", ".git /config",
      "src/ /file.ts", "src/a:stream.ts", "a:b.txt", "untitled:2", "src/\u0000x.ts",
    ];
    for (const target of invalid) {
      await expect(saveUntitledDocumentAs(doc, target), target).rejects.toThrow();
    }
    expect(documentIO.saveAs).not.toHaveBeenCalled();
    expect(isUntitledDocument(doc)).toBe(true);
    expect(doc.raw).toBe("draft");
    expect(doc.dirty).toBe(true);
    expect(doc.error).toBeNull();

    expect(normalizeUntitledTargetPath("src\\nested\\file name.ts")).toBe("src/nested/file name.ts");
    expect(normalizeUntitledTargetPath("README.md")).toBe("README.md");
    expect(toWorkspaceRelativePath("C:/Repo", "C:\\repo\\src\\a.ts")).toBe("src/a.ts");
    expect(toWorkspaceRelativePath("C:/Repo", "c:/REPO/deep/file.ts")).toBe("deep/file.ts");
    expect(toWorkspaceRelativePath("C:/Repo", "C:/Repo2/a.ts")).toBeNull();
    expect(toWorkspaceRelativePath("C:/Repo", "C:/Repo")).toBeNull();
    expect(toWorkspaceRelativePath("C:/Repo", "C:/Repo/.git/config")).toBeNull();
    expect(toWorkspaceRelativePath("C:/Repo", "C:/Repo/src/../a.ts")).toBeNull();
    expect(toWorkspaceRelativePath("C:/Repo", "relative/a.ts")).toBeNull();
    expect(toWorkspaceRelativePath("/home/me/repo", "/home/me/repo/src/a.ts")).toBe("src/a.ts");
    expect(toWorkspaceRelativePath("/home/me/repo", "/home/me/repo2/a.ts")).toBeNull();

    vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("src/nested/file name.ts", "draft", "v1"));
    const result = await saveUntitledDocumentAs(doc, "src\\nested\\file name.ts");
    expect(result.status).toBe("saved");
    expect(doc.path).toBe("src/nested/file name.ts");
    expect(documentIO.saveAs).toHaveBeenCalledWith(WS, "src/nested/file name.ts", "draft", false);
  });
});

describe("saving and guarding untitled documents", () => {
  it("routes saveDocument through the registered save-as handler and never writes the virtual path", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    const handler = vi.fn(async (target: DocumentModel) => {
      vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("saved.txt", target.raw, "v1"));
      return (await saveUntitledDocumentAs(target, "saved.txt")).status === "saved";
    });
    registerUntitledSaveHandler(handler);
    await saveDocument(doc);
    expect(handler).toHaveBeenCalledExactlyOnceWith(doc);
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).toHaveBeenCalledExactlyOnceWith(WS, "saved.txt", "draft", false);
    expect(doc.path).toBe("saved.txt");
    expect(doc.dirty).toBe(false);

    // 另存后同一对象走普通保存，不再调用另存处理器。
    typeText(doc, "!", 5, 5);
    vi.mocked(documentIO.save).mockResolvedValueOnce({ saved: true, document: disk("saved.txt", "draft!", "v2") });
    await saveDocument(doc);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(documentIO.save).toHaveBeenCalledExactlyOnceWith(WS, "saved.txt", "draft!", "v1", false);
    expect(doc.dirty).toBe(false);
  });

  it("refuses to save untitled documents silently when no save-as handler is registered", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    await expect(saveDocument(doc)).rejects.toThrow("未命名文档需要先另存到工作区");
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).not.toHaveBeenCalled();
    expect(doc.path).toMatch(/^untitled:/);
    expect(doc.raw).toBe("draft");
    expect(doc.dirty).toBe(true);
  });

  it("saves real documents in parallel and untitled documents in order during Save All", async () => {
    vi.mocked(documentIO.read).mockResolvedValueOnce(disk("a.ts", "base", "base"));
    const real = await openDocument(WS, "a.ts");
    typeText(real, "!", 4, 4);
    vi.mocked(documentIO.save).mockResolvedValueOnce({ saved: true, document: disk("a.ts", "base!", "v2") });
    const first = createUntitledDocument(WS);
    const second = createUntitledDocument(WS);
    typeText(first, "one");
    typeText(second, "two");
    const order: string[] = [];
    registerUntitledSaveHandler(async target => {
      order.push(target.raw);
      const path = target.raw === "one" ? "one.txt" : "two.txt";
      vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs(path, target.raw, "v1"));
      return (await saveUntitledDocumentAs(target, path)).status === "saved";
    });
    await saveAllDocuments(WS);
    expect(documentIO.save).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["one", "two"]);
    expect(real.dirty).toBe(false);
    expect(first.path).toBe("one.txt");
    expect(second.path).toBe("two.txt");
    expect(first.dirty).toBe(false);
    expect(second.dirty).toBe(false);
    expect(documentIO.saveAs).toHaveBeenCalledTimes(2);
  });

  it("reports a cancelled untitled save in Save All without writing virtual paths", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    registerUntitledSaveHandler(async () => false);
    await expect(saveAllDocuments(WS)).rejects.toThrow("1 个文件保存失败");
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).not.toHaveBeenCalled();
    expect(getDocument(WS, doc.path)).toBe(doc);
    expect(doc.dirty).toBe(true);
    expect(isUntitledDocument(doc)).toBe(true);
  });

  it("guardDocuments asks before saving untitled docs and keeps them on cancel", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    const handler = vi.fn(async () => true);
    registerUntitledSaveHandler(handler);
    const questions: DocumentQuestion[] = [];
    registerDocumentQuestions(question => { questions.push(question); question.resolve("cancel"); });
    expect(await guardDocuments(dirtyDocuments())).toBe(false);
    expect(questions).toHaveLength(1);
    expect(questions[0].title).toBe("保存对以下文件的修改？");
    expect(questions[0].paths).toEqual([untitledDocumentLabel(doc.path)]);
    expect(questions[0].allowDiscard).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).not.toHaveBeenCalled();
    expect(getDocument(WS, doc.path)).toBe(doc);
    expect(doc.dirty).toBe(true);
    expect(doc.raw).toBe("draft");
  });

  it("guardDocuments discard disposes untitled docs without reading or writing disk", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    const questions: DocumentQuestion[] = [];
    registerDocumentQuestions(question => { questions.push(question); question.resolve("discard"); });
    expect(await guardDocuments(dirtyDocuments())).toBe(true);
    expect(questions).toHaveLength(1);
    expect(getDocument(WS, doc.path)).toBeUndefined();
    expect(dirtyDocuments(WS)).toEqual([]);
    expect(documentIO.read).not.toHaveBeenCalled();
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).not.toHaveBeenCalled();
  });

  it("guardDocuments saves untitled docs through the registered flow only after the user chooses save", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    const questions: DocumentQuestion[] = [];
    let handlerSawQuestion = false;
    registerUntitledSaveHandler(async target => {
      handlerSawQuestion = questions.length === 1;
      vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("draft.txt", target.raw, "v1"));
      return (await saveUntitledDocumentAs(target, "draft.txt")).status === "saved";
    });
    registerDocumentQuestions(question => { questions.push(question); question.resolve("save"); });
    expect(await guardDocuments(dirtyDocuments())).toBe(true);
    expect(handlerSawQuestion).toBe(true);
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).toHaveBeenCalledExactlyOnceWith(WS, "draft.txt", "draft", false);
    expect(doc.path).toBe("draft.txt");
    expect(isUntitledDocument(doc)).toBe(false);
    expect(doc.dirty).toBe(false);
    expect(getDocument(WS, "draft.txt")).toBe(doc);
  });

  it("guardDocuments aborts and preserves untitled docs when the save-as flow is cancelled", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    const handler = vi.fn(async () => false);
    registerUntitledSaveHandler(handler);
    registerDocumentQuestions(question => question.resolve("save"));
    expect(await guardDocuments(dirtyDocuments())).toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).not.toHaveBeenCalled();
    expect(getDocument(WS, doc.path)).toBe(doc);
    expect(doc.path).toMatch(/^untitled:/);
    expect(doc.dirty).toBe(true);
    expect(doc.raw).toBe("draft");
  });

  it("guardDocuments reports an error and keeps the draft when no save-as flow is registered", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    registerDocumentQuestions(question => question.resolve("save"));
    await expect(guardDocuments(dirtyDocuments())).rejects.toThrow("未命名文档");
    expect(getDocument(WS, doc.path)).toBe(doc);
    expect(doc.raw).toBe("draft");
    expect(doc.dirty).toBe(true);
    expect(documentIO.save).not.toHaveBeenCalled();
  });

  it("silently saves real drafts while asking only for untitled docs", async () => {
    vi.mocked(documentIO.read).mockResolvedValueOnce(disk("a.ts", "base", "base"));
    const real = await openDocument(WS, "a.ts");
    typeText(real, "!", 4, 4);
    vi.mocked(documentIO.save).mockResolvedValueOnce({ saved: true, document: disk("a.ts", "base!", "v2") });
    const untitled = createUntitledDocument(WS);
    typeText(untitled, "draft");
    const questions: DocumentQuestion[] = [];
    registerDocumentQuestions(question => { questions.push(question); question.resolve("cancel"); });
    registerUntitledSaveHandler(async () => false);
    expect(await guardDocuments(dirtyDocuments())).toBe(false);
    expect(documentIO.save).toHaveBeenCalledExactlyOnceWith(WS, "a.ts", "base!", "base", false);
    expect(real.dirty).toBe(false);
    expect(questions).toHaveLength(1);
    expect(questions[0].paths).toEqual([untitledDocumentLabel(untitled.path)]);
    expect(untitled.dirty).toBe(true);
    expect(documentIO.saveAs).not.toHaveBeenCalled();
  });

  it("blocks git-style guarded operations when an untitled save-as is cancelled", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    const handler = vi.fn(async () => false);
    registerUntitledSaveHandler(handler);
    await expect(guardGitDocuments(WS, "repo_branch_checkout", {})).rejects.toThrow("已取消另存");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).not.toHaveBeenCalled();
    expect(getDocument(WS, doc.path)).toBe(doc);
    expect(doc.dirty).toBe(true);
    expect(doc.raw).toBe("draft");
  });

  it("lets git-style guarded operations continue after a successful untitled save-as", async () => {
    const doc = createUntitledDocument(WS);
    typeText(doc, "draft");
    registerUntitledSaveHandler(async target => {
      vi.mocked(documentIO.saveAs).mockResolvedValueOnce(savedAs("branch.txt", target.raw, "v1"));
      return (await saveUntitledDocumentAs(target, "branch.txt")).status === "saved";
    });
    await expect(guardGitDocuments(WS, "repo_branch_checkout", {})).resolves.toBeUndefined();
    expect(documentIO.save).not.toHaveBeenCalled();
    expect(documentIO.saveAs).toHaveBeenCalledExactlyOnceWith(WS, "branch.txt", "draft", false);
    expect(doc.path).toBe("branch.txt");
    expect(doc.dirty).toBe(false);
    expect(isUntitledDocument(doc)).toBe(false);
  });
});
