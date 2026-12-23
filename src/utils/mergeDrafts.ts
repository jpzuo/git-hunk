import type { ConflictMergeData } from "../historyTypes";

export interface MergeDraft {
  schema: 3;
  content: string;
  exists: boolean;
  version: string;
  worktree: string;
  updated: number;
}

const memory = new Map<string, MergeDraft>();
const prefix = "git-hunk.merge-draft.v3:";
const legacyPrefix = "git-hunk.merge-draft.v1:";

export function mergeDraftKey(
  workspace: string,
  file: Pick<ConflictMergeData, "path" | "version_token" | "worktree_token">,
): string {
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

function isMergeDraft(value: unknown): value is MergeDraft {
  if (typeof value !== "object" || value === null) return false;
  const draft = value as Record<string, unknown>;
  return (
    draft.schema === 3 &&
    typeof draft.content === "string" &&
    typeof draft.exists === "boolean" &&
    typeof draft.version === "string" &&
    typeof draft.worktree === "string" &&
    typeof draft.updated === "number" &&
    Number.isFinite(draft.updated)
  );
}

export function readMergeDraft(key: string): MergeDraft | null {
  if (memory.has(key)) return memory.get(key)!;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const draft: unknown = JSON.parse(raw);
    if (!isMergeDraft(draft)) return null;
    memory.set(key, draft);
    return draft;
  } catch {
    return null;
  }
}

/** A failed persistent write keeps the draft in memory and is reported to the UI. */
export function saveMergeDraft(
  key: string,
  draft: Omit<MergeDraft, "schema">,
): boolean {
  const stored: MergeDraft = { ...draft, schema: 3 };
  memory.set(key, stored);
  try {
    localStorage.setItem(key, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

export function removeMergeDraft(key: string): void {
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

function legacyMergeDraftKey(
  workspace: string,
  file: ConflictMergeData,
): string {
  return (
    legacyPrefix +
    JSON.stringify([
      workspace,
      file.path,
      file.version_token,
      file.worktree_token,
    ])
  );
}

export function legacyMergeDraftExists(
  workspace: string,
  file: ConflictMergeData,
): boolean {
  try {
    return localStorage.getItem(legacyMergeDraftKey(workspace, file)) !== null;
  } catch {
    return false;
  }
}

export function removeLegacyMergeDraft(
  workspace: string,
  file: ConflictMergeData,
): void {
  try {
    localStorage.removeItem(legacyMergeDraftKey(workspace, file));
  } catch {
    /* ignore legacy cleanup failures */
  }
}
