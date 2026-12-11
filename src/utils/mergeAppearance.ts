import type { MergeChange } from "./mergeModel";

export type MergeChangeKind = "modified" | "inserted" | "deleted" | "conflict";

// Opaque colors keep editor rows, gutters and connector bands the same shade.
export const mergeColors = {
  modified: { background: "#293844", word: "#36566f", border: "#50708d" },
  inserted: { background: "#293d30", word: "#365b40", border: "#537b5b" },
  deleted: { background: "#36373b", word: "#505156", border: "#696b70" },
  conflict: { background: "#45302e", word: "#70413b", border: "#a26359" },
};

export function mergeChangeKind(change: MergeChange): MergeChangeKind {
  if (change.conflict) return "conflict";
  if (!change.baseText) return "inserted";
  if ((change.oursChanged && !change.oursText) || (change.theirsChanged && !change.theirsText)) return "deleted";
  return "modified";
}
