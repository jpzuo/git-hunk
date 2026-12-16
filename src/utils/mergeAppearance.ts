import type { MergeChange } from "./mergeModel";
import { diffColors } from "./diffAppearance";

export type MergeChangeKind = "modified" | "inserted" | "deleted" | "conflict";

// Opaque colors keep editor rows, gutters and connector bands the same shade.
export const mergeColors = {
  modified: diffColors.modified,
  inserted: diffColors.added,
  deleted: diffColors.deleted,
  conflict: diffColors.conflict,
};

export function mergeChangeKind(change: MergeChange): MergeChangeKind {
  if (change.conflict) return "conflict";
  if (!change.baseText) return "inserted";
  if ((change.oursChanged && !change.oursText) || (change.theirsChanged && !change.theirsText)) return "deleted";
  return "modified";
}
