import type { RepoStatus } from "../types";

/** Whether the path is still an unmerged entry after applying a conflict result. */
export function isStillConflicted(
  status: Pick<RepoStatus, "staged" | "unstaged">,
  path: string,
): boolean {
  return [...status.staged, ...status.unstaged].some(
    (file) => file.path === path && file.status === "conflicted",
  );
}

/** Header copy for the unresolved-conflict list; the block count is optional detail. */
export function conflictSummaryLabel(
  fileCount: number,
  blockCount: number,
  detailsLoaded: boolean,
): string {
  if (fileCount <= 0) return "";
  const files = `${fileCount} 个未解决的冲突文件`;
  return detailsLoaded && blockCount > 0 ? `${files}，${blockCount} 个文本冲突块` : files;
}
