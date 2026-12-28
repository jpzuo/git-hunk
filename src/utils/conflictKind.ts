import type { ConflictKind } from "../historyTypes";

const CONFLICT_KIND_LABEL: Record<ConflictKind, string> = {
  both_modified: "双方都修改了此文件",
  both_added: "双方都新增了此文件",
  deleted_by_us: "本地版本删除了此文件（传入版本的修改仍保留）",
  deleted_by_them: "传入版本删除了此文件（本地版本的修改仍保留）",
  added_by_us: "此路径只有本地版本（新增或重命名）",
  added_by_them: "此路径只有传入版本（新增或重命名）",
  both_deleted: "双方都删除了此路径（重命名或删除冲突）",
};

/** Human-readable description of the conflict kind reported by the index stages. */
export function conflictKindLabel(kind: ConflictKind | null | undefined): string {
  return (kind && CONFLICT_KIND_LABEL[kind]) || "合并冲突";
}
