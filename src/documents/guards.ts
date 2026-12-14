import { ActionCancelledError } from "../utils/actionErrors";
import { dirtyDocuments, discardDocument, saveDocument, type DocumentModel } from "./store";
export interface DocumentQuestion { title: string; paths: string[]; discardLabel?: string; saveLabel: string; allowDiscard: boolean; resolve: (choice: "save" | "discard" | "cancel") => void }
let handler: ((question: DocumentQuestion) => void) | undefined;
let queue: Promise<unknown> = Promise.resolve();
export function registerDocumentQuestions(next: typeof handler) { handler = next; }
export function askDocuments(title: string, docs: DocumentModel[], allowDiscard = true, saveLabel = "保存", discardLabel = "不保存") {
  const run = () => new Promise<"save" | "discard" | "cancel">(resolve => {
    if (!handler) { resolve("cancel"); return; }
    handler({ title, paths: docs.map(doc => `${doc.workspace}/${doc.path}`), allowDiscard, saveLabel, discardLabel, resolve });
  });
  const result = queue.then(run, run); queue = result; return result;
}
export async function guardDocuments(docs: DocumentModel[], title = "保存对以下文件的修改？", allowDiscard = true) {
  docs = docs.filter(doc => doc.dirty || doc.saving);
  if (!docs.length) return true;
  const choice = await askDocuments(title, docs, allowDiscard, allowDiscard ? "保存" : "保存并继续");
  if (choice === "cancel") return false;
  for (const doc of docs) {
    if (choice === "save") await saveDocument(doc); else await discardDocument(doc);
  }
  if (docs.some(doc => doc.dirty)) throw new Error("保存期间文件又有修改，操作已停止，请保存后重试");
  return true;
}
const overwrites = new Set(["repo_sync", "repo_pull", "repo_pull_apply", "repo_merge_branch", "repo_branch_checkout", "repo_branch_create", "repo_tag_checkout", "repo_stash_save", "repo_stash_apply", "repo_stash_pop", "repo_stash_branch", "repo_abort_operation", "repo_abort_merge", "repo_abort_rebase", "repo_abort_cherry_pick", "repo_continue_operation", "repo_resolve_conflict", "repo_conflict_merge_apply", "repo_add_to_gitignore"]);
export function guardGitDocuments(workspace: string, command: string, args?: Record<string, unknown>): Promise<void> | undefined {
  const hunk = /repo_(stage|unstage|discard)_hunk/.test(command);
  const discard = /repo_(discard_|clean_untracked)/.test(command);
  const stage = command === "repo_stage_file" || command === "repo_stage_paths";
  // 删除/移动会直接作用在磁盘上，必须先处理这些路径的未保存修改。
  const fsDestructive = command === "repo_fs_delete" || command === "repo_fs_move"
    || (command === "repo_fs_import" && (args?.mode ?? "copy") === "move");
  if (!hunk && !discard && !stage && !fsDestructive && !overwrites.has(command)) return;
  const path = typeof args?.path === "string" ? args.path : typeof (args?.input as {path?: string})?.path === "string" ? (args!.input as {path: string}).path : undefined;
  const rawPaths = path ? [path] : Array.isArray(args?.paths) ? args.paths as string[] : undefined;
  // `paths` 里可能混有以 `rel:` / `abs:` 前缀标识的外部来源，脏文档只按工作区相对路径匹配。
  const paths = rawPaths?.filter(entry => !entry.startsWith("abs:")).map(entry => entry.replace(/^rel:/, ""));
  const docs = dirtyDocuments(workspace, paths);
  if (!docs.length) return;
  return (async () => {
  if (hunk) throw new Error("文件有未保存修改，请先保存并刷新差异后再操作变更块");
  if (discard || command === "repo_fs_delete" || command === "repo_fs_move") {
    const choice = await askDocuments("丢弃操作同时包含以下未保存修改，是否继续？", docs, true, "保存并继续丢弃", "丢弃未保存修改并继续");
    if (choice === "cancel") throw new ActionCancelledError();
    // The disk action is already confirmed; remove the in-memory draft as well.
    for (const doc of docs) { if (choice === "save") await saveDocument(doc); else await discardDocument(doc); }
  } else if (fsDestructive) {
    // 移动/导入会改变路径，磁盘上的草稿无处可落，只能要求先保存。
    if (!await guardDocuments(docs, "移动前的以下文件有未保存修改，请先保存", false)) throw new ActionCancelledError();
  } else if (!await guardDocuments(docs, "此操作会使用或修改磁盘文件，请先保存以下修改", false)) throw new ActionCancelledError();
  })();
}
