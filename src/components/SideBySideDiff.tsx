import type { ConflictResolution, EditorTab, StageArea } from "../types";
import type { FilePair } from "../historyTypes";
import { EditableWorkdirDiff } from "./EditableWorkdirDiff";
import { ReadOnlyMergeDiff } from "./ReadOnlyMergeDiff";

export interface SideBySideDiffProps {
  pair: FilePair | null;
  loading: boolean;
  area?: StageArea;
  activeTab?: EditorTab | null;
  workdir?: string | null;
  /** False when the pane is mounted but not the visible tab. */
  isActive?: boolean;
  onStageHunk?: (hunkIndex: number) => void | Promise<void>;
  onUnstageHunk?: (hunkIndex: number) => void | Promise<void>;
  onDiscardHunk?: (hunkIndex: number) => void | Promise<void>;
  selectedHunkIndex?: number;
  onSelectHunk?: (hunkIndex: number, expectedVersion: string) => void;
  onStageFile?: () => void;
  onResolveConflict?: (
    blockIndex: number | null,
    expectedStartLine: number | null,
    resolution: ConflictResolution,
  ) => Promise<void>;
  onOpenConflictWorkspace?: () => void;
  onUnstageFile?: () => void;
  onDiscardFile?: () => void;
  onPrevFile?: () => void;
  onNextFile?: () => void;
  hasPrevFile?: boolean;
  hasNextFile?: boolean;
  onOpenFile?: () => void;
  onOpenImport?: (path: string) => void;
  onShowToast?: (kind: "info" | "error", text: string) => void;
  onCopyPath?: () => void;
}

/**
 * A working file is editable only while it actually exists on disk. Every
 * other text diff uses the same MergeView in read-only mode, including whole
 * file deletions, staged changes, commits, version comparisons and stashes.
 */
export function SideBySideDiff(props: SideBySideDiffProps) {
  const pair = props.pair;
  if (props.workdir && (props.area === "unstaged" || props.area === "untracked")
    && pair && pair.new_exists && !pair.binary && !pair.truncated && pair.status !== "conflicted") {
    return <EditableWorkdirDiff {...props} />;
  }
  return <ReadOnlyMergeDiff {...props} />;
}
