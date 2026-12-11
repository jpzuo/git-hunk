import type { ConflictMergeData } from "../historyTypes";
import type { MergeSession } from "./mergeModel";

export interface MergeDraft {
  content: string;
  exists: boolean;
  version: string;
  worktree: string;
  updated: number;
  mergeSession?: MergeSession;
}
const memory = new Map<string, MergeDraft>();
const prefix = "git-hunk.merge-draft.v1:";

export function mergeDraftKey(
  workspace: string,
  file: Pick<ConflictMergeData, "path" | "version_token" | "worktree_token">,
) {
  return (
    prefix +
    JSON.stringify([
      workspace,
      file.path,
      file.version_token,
      file.worktree_token,
    ])
  );
}

export function readMergeDraft(key: string): MergeDraft | null {
  if (memory.has(key)) return memory.get(key)!;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const draft = JSON.parse(raw) as MergeDraft;
    if (
      typeof draft.content !== "string" ||
      typeof draft.exists !== "boolean" ||
      typeof draft.version !== "string" ||
      typeof draft.worktree !== "string"
    )
      return null;
    memory.set(key, draft);
    return draft;
  } catch {
    return null;
  }
}

/** A failed persistent write keeps the draft in memory and is reported to the UI. */
export function saveMergeDraft(key: string, draft: MergeDraft): boolean {
  memory.set(key, draft);
  try {
    localStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function removeMergeDraft(key: string) {
  memory.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    /* memory still cleared */
  }
}

export function previousMergeDraft(
  workspace: string,
  file: ConflictMergeData,
): MergeDraft | null {
  const current = mergeDraftKey(workspace, file);
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) readMergeDraft(key);
    }
  } catch {
    /* memory fallback */
  }
  let previous: MergeDraft | null = null;
  for (const [key, draft] of memory) {
    if (key === current || !key.startsWith(prefix)) continue;
    try {
      const [repo, path, version] = JSON.parse(
        key.slice(prefix.length),
      ) as string[];
      if (
        repo === workspace &&
        path === file.path &&
        version === file.version_token &&
        (!previous || draft.updated > previous.updated)
      )
        previous = draft;
    } catch {
      /* Ignore malformed keys from damaged local storage. */
    }
  }
  return previous;
}
