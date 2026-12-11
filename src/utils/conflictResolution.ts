/**
 * 冲突解决的纯函数层。
 *
 * 之前「三栏合并工作区」和「差异视图里的块级按钮」各自解析冲突标记，
 * 边界行为（某侧不存在、接受双方）容易走偏。这里把「接受哪一侧就得到什么内容」
 * 收敛成一组无副作用函数，两边共用同一份判断。
 */

import type { ConflictBlock, ConflictMergeData } from "../historyTypes";
import { isMergeMarkerLine } from "./mergeMarkers";

/** 整文件接受的方向。 */
export type WholeFileSide = "ours" | "theirs" | "both" | "base";

export interface WholeFileResult {
  /** 要写入工作区的内容；`null` 表示应当删除该文件。 */
  content: string | null;
  /** 该动作在当前文件上是否可用（例如没有基版本时不能用 base）。 */
  available: boolean;
  /** 不可用原因，直接展示给用户。 */
  reason?: string;
}

/** 文件级冲突标记检测：与后端 `parse_conflict_blocks` 的起始标记规则对齐。 */
export function containsConflictMarker(text: string): boolean {
  return text
    .split(/\r?\n/)
    .some(isMergeMarkerLine);
}

/**
 * 计算「整文件接受某一侧」的结果。
 *
 * 语义与 VS Code 一致：
 * - 接受当前/传入：写入对应侧内容；该侧不存在说明是「对方删除」，即删除文件；
 * - 接受双方：本地在前、传入在后拼接；任一侧不存在时退化为另一侧；
 * - 使用基版本：回退到共同祖先。
 */
export function resolveWholeFile(
  data: Pick<
    ConflictMergeData,
    "ours_content" | "theirs_content" | "base_content" | "ours_exists" | "theirs_exists"
  >,
  side: WholeFileSide,
): WholeFileResult {
  switch (side) {
    case "ours":
      return data.ours_exists
        ? { content: data.ours_content ?? "", available: true }
        : { content: null, available: true };
    case "theirs":
      return data.theirs_exists
        ? { content: data.theirs_content ?? "", available: true }
        : { content: null, available: true };
    case "both": {
      // 一侧被删除时「接受双方」就是保留另一侧，而不是拼接一个不存在的空串。
      if (!data.ours_exists) return { content: data.theirs_content ?? null, available: data.theirs_exists };
      if (!data.theirs_exists) return { content: data.ours_content ?? null, available: data.ours_exists };
      return {
        content: `${data.ours_content ?? ""}${data.theirs_content ?? ""}`,
        available: true,
      };
    }
    case "base":
      return data.base_content === null
        ? { content: null, available: false, reason: "该文件没有共同祖先版本" }
        : { content: data.base_content, available: true };
  }
}

/** 该文件是否还残留未解决的冲突块。 */
export function hasUnresolvedBlocks(text: string): boolean {
  return containsConflictMarker(text);
}

/**
 * 把块级解决应用到文本上（用于差异视图的块内按钮，避免每次都回后端读文件）。
 *
 * `block` 的偏移来自冲突标记文本，因此替换后其余块仍需按最新文本重新解析。
 */
export function resolveBlockInText(
  text: string,
  block: ConflictBlock,
  side: "current" | "incoming" | "both",
): string {
  const lines = text.split(/(?<=\n)/);
  const start = block.start_line - 1;
  // `end_line` 是 1-based 的结束标记行，替换范围不含它之后的内容。
  const end = Math.min(block.end_line, lines.length);
  if (start < 0 || start >= lines.length || end < start) return text;
  const replacement =
    side === "current"
      ? block.current_content
      : side === "incoming"
        ? block.incoming_content
        : `${block.current_content}${block.incoming_content}`;
  return [...lines.slice(0, start), replacement, ...lines.slice(end)].join("");
}

/** 所有文件是否都已解决（用于「继续操作」按钮的可用性）。 */
export function allConflictsResolved(
  files: Pick<ConflictMergeData, "path">[],
  resolvedPaths: ReadonlySet<string>,
): boolean {
  return files.every((file) => resolvedPaths.has(file.path));
}
