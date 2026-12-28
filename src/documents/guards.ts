import { dirtyDocuments, discardDocument, getDocument, isUntitledDocument, notifyDocuments, saveDocument, saveUntitledDocument, untitledDocumentLabel, type DocumentModel } from "./store";
export interface DocumentQuestion { title: string; paths: string[]; discardLabel?: string; saveLabel: string; allowDiscard: boolean; resolve: (choice: "save" | "discard" | "cancel") => void }
export interface DocumentGuard {
  /** 写操作失败时恢复被提前清理的草稿，避免失败后内容不可恢复。 */
  rollback?: () => void;
}
let handler: ((question: DocumentQuestion) => void) | undefined;
let queue: Promise<unknown> = Promise.resolve();
export function registerDocumentQuestions(next: typeof handler) { handler = next; }
export function askDocuments(title: string, docs: DocumentModel[], allowDiscard = true, saveLabel = "保存", discardLabel = "不保存") {
  const run = () => new Promise<"save" | "discard" | "cancel">(resolve => {
    if (!handler) { resolve("cancel"); return; }
    handler({ title, paths: docs.map(doc => isUntitledDocument(doc) ? untitledDocumentLabel(doc.path) : `${doc.workspace}/${doc.path}`), allowDiscard, saveLabel, discardLabel, resolve });
  });
  const result = queue.then(run, run); queue = result; return result;
}
export async function guardDocuments(docs: DocumentModel[], title = "保存对以下文件的修改？", allowDiscard = true) {
  docs = docs.filter(doc => doc.dirty || doc.saving);
  if (!docs.length) return true;
  // 能保存就先静默保存：保存不会丢失修改，成功后直接继续，不再打断用户。
  // 未命名文档必须先由用户选择保存位置：这里跳过，不能尝试写虚拟路径，也不能绕过“保存/不保存/取消”的确认。
  for (const doc of docs) {
    if (!doc.dirty && !doc.saving) continue;
    if (isUntitledDocument(doc)) continue;
    try { await saveDocument(doc); } catch { /* 保存失败时保留草稿，下面按失败原因处理。 */ }
  }
  if (!docs.some(doc => doc.dirty || doc.saving)) return true;
  // 必须保存后继续的操作（切分支、暂存、进入冲突合并等）：保存失败直接报错，不再弹没有选择的保存确认。
  if (!allowDiscard) {
    // 临时文档没有可静默保存的磁盘版本：尝试触发 App 的另存流程；取消另存则中止此操作，不丢草稿。
    for (const doc of docs) {
      if (!isUntitledDocument(doc) || (!doc.dirty && !doc.saving)) continue;
      let saved = false;
      try { saved = await saveUntitledDocument(doc); } catch (cause) { throw new Error(`未命名文档保存失败，操作已停止：${String(cause)}`); }
      if (!saved) throw new Error("未命名文档已取消另存，操作已停止");
    }
    if (!docs.some(doc => doc.dirty || doc.saving)) return true;
    const failed = docs.find(doc => doc.dirty || doc.saving || doc.error);
    throw new Error(failed?.error ?? "保存未完成，请先处理文件保存错误");
  }
  // 关闭/退出等可以放弃草稿的场景：仅在自动保存失败时才询问是否保存、放弃或取消。
  const pending = docs.filter(doc => doc.dirty || doc.saving);
  const choice = await askDocuments(title, pending, true, "保存");
  if (choice === "cancel") return false;
  for (const doc of pending) {
    if (choice === "save") {
      if (isUntitledDocument(doc)) {
        // 用户取消另存（或另存未完成）时保留临时文档并中止关闭/危险操作。
        if (!await saveUntitledDocument(doc)) return false;
      } else await saveDocument(doc);
    } else await discardDocument(doc);
  }
  // 已被丢弃/处置的临时文档不再存在于 store 中，不应被误判为“保存期间又有修改”。
  if (docs.some(doc => doc.dirty && getDocument(doc.workspace, doc.path) === doc)) throw new Error("保存期间文件又有修改，操作已停止，请保存后重试");
  return true;
}
const overwrites = new Set(["repo_sync", "repo_pull", "repo_pull_apply", "repo_merge_branch", "repo_branch_checkout", "repo_branch_create", "repo_tag_checkout", "repo_stash_save", "repo_stash_apply", "repo_stash_pop", "repo_stash_branch", "repo_abort_operation", "repo_abort_merge", "repo_abort_rebase", "repo_abort_cherry_pick", "repo_continue_operation", "repo_resolve_conflict", "repo_conflict_merge_apply"]);
/** 批量丢弃/清理没有显式路径：由调用方按执行前的真实状态传入受影响文件，未受影响的草稿必须保留。 */
export async function discardDrafts(workspace: string, paths: string[]): Promise<DocumentGuard | void> {
  const docs = dirtyDocuments(workspace, paths);
  if (!docs.length) return;
  const snapshots = docs.map(doc => ({
    doc,
    disk: doc.disk,
    rawText: doc.rawText,
    normalized: doc.normalized,
    baselineText: doc.baselineText,
    baselineBom: doc.baselineBom,
    bom: doc.bom,
    eol: doc.eol,
    dirty: doc.dirty,
    external: doc.external,
    error: doc.error,
  }));
  for (const doc of docs) await discardDocument(doc);
  return {
    rollback: () => {
      for (const snap of snapshots) {
        const doc = snap.doc;
        doc.disk = snap.disk;
        doc.rawText = snap.rawText;
        doc.normalized = snap.normalized;
        doc.baselineText = snap.baselineText;
        doc.baselineBom = snap.baselineBom;
        doc.bom = snap.bom;
        doc.eol = snap.eol;
        doc.dirty = snap.dirty;
        doc.external = snap.external;
        doc.error = snap.error;
      }
      notifyDocuments();
    },
  };
}
export function guardGitDocuments(workspace: string, command: string, args?: Record<string, unknown>): Promise<DocumentGuard | void> | undefined {
  const hunk = /repo_(stage|unstage|discard)_hunk/.test(command);
  const discard = /repo_(discard_|clean_untracked)/.test(command);
  const stage = command === "repo_stage_file" || command === "repo_stage_paths";
  const fsDelete = command === "repo_fs_delete";
  // 移动/重命名会改变路径，先在原路径保存草稿；删除在成功后由调用方丢弃对应文档，失败时保留草稿。
  const fsMove = command === "repo_fs_move" || command === "repo_fs_rename"
    || (command === "repo_fs_import" && (args?.mode ?? "copy") === "move");
  if (!hunk && !discard && !stage && !fsDelete && !fsMove && !overwrites.has(command)) return;
  // 批量命令的真实范围在 api 调用前读取，避免把未受影响的草稿一并丢弃。
  if (command === "repo_discard_all_unstaged" || command === "repo_discard_all_changes" || command === "repo_clean_untracked") return;
  const path = typeof args?.path === "string" ? args.path : typeof (args?.input as {path?: string})?.path === "string" ? (args!.input as {path: string}).path : undefined;
  const rawPaths = path ? [path]
    : Array.isArray(args?.sources) ? args.sources as string[]
      : Array.isArray(args?.paths) ? args.paths as string[] : undefined;
  // `paths` 里可能混有以 `rel:` / `abs:` 前缀标识的外部来源，脏文档只按工作区相对路径匹配。
  const paths = rawPaths?.filter(entry => !entry.startsWith("abs:")).map(entry => entry.replace(/^rel:/, ""));
  const docs = dirtyDocuments(workspace, paths);
  if (!docs.length) return;
  return (async () => {
  if (hunk) throw new Error("文件有未保存修改，请先保存并刷新差异后再操作变更块");
  if (fsDelete) return;
  if (discard) return discardDrafts(workspace, paths ?? []);
  if (fsMove) {
    // 移动/重命名会改变路径，先自动保存草稿，避免丢失。
    await guardDocuments(docs, "移动或重命名前的以下文件有未保存修改", false);
  } else {
    // 其余会覆盖或使用磁盘内容的操作：先自动保存，保存失败直接返回明确错误。
    await guardDocuments(docs, "此操作会使用或修改磁盘文件", false);
  }
  })();
}
