import type { WorkspaceSummary } from "../types";
import { sameWorkspace, workspaceIdentity } from "./workspaceIdentity";

export const SESSION_PATHS = "git-hunk.open-workspaces";
export const SESSION_ACTIVE = "git-hunk.active-workspace";
export const SESSION_RECENT = "git-hunk.recent-repo";
export const SESSION_LABELS = "git-hunk.workspace-labels";

export function readWorkspaceSession() {
  let paths: string[] = [];
  const raw = localStorage.getItem(SESSION_PATHS);
  try { paths = JSON.parse(raw ?? "[]"); } catch { /* previous invalid JSON */ }
  if (!Array.isArray(paths)) paths = [];
  paths = [...new Map(paths.filter(path => typeof path === "string").map(path => [workspaceIdentity(path), path])).values()];
  if (raw === null) { const recent = localStorage.getItem(SESSION_RECENT); if (recent) paths = [recent]; }
  const active = localStorage.getItem(SESSION_ACTIVE) ?? paths[0] ?? null;
  if (active && !paths.some(path => sameWorkspace(path, active))) paths.push(active);
  let labels: WorkspaceSummary[] = [];
  try { labels = JSON.parse(localStorage.getItem(SESSION_LABELS) ?? "[]"); } catch { /* labels are optional display metadata */ }
  return { paths, active, labels };
}
export function pendingWorkspace(path: string): WorkspaceSummary {
  return { path, name: path.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? path,
    branch: null, detached: false, is_active: false, has_changes: null, restore_state: "pending" };
}
export function mergeWorkspaceLabels(current: WorkspaceSummary[], loaded: WorkspaceSummary[], active: string | null) {
  const remaining = new Map(loaded.map(item => [workspaceIdentity(item.path), item]));
  const result = current.map(item => {
    const update = remaining.get(workspaceIdentity(item.path));
    remaining.delete(workspaceIdentity(item.path));
    return update ? { ...update, restore_state: update.restore_state ?? "ready" as const } : item;
  });
  result.push(...[...remaining.values()].map(item => ({ ...item, restore_state: item.restore_state ?? "ready" as const })));
  return result.map(item => ({ ...item, is_active: !!active && sameWorkspace(item.path, active) }));
}
