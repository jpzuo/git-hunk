/**
 * Source Control 面板（VS Code Dark Modern 100% 原子化复刻）
 */

import React, { useCallback, useMemo, useState } from "react";
import {
  RefreshCw,
  Plus,
  Minus,
  Undo2,
  FolderTree,
  List,
  ChevronRight,
  ChevronDown,
  GitMerge,
} from "lucide-react";
import type { ChangedFile, FileStatus, RepoStatus, StageArea } from "../types";
import type { MenuEntry } from "../commands/menus";
import { buildFileTree, type TreeNode } from "./FileTree";
import { ConventionalCommitForm } from "./ConventionalCommitForm";
import { FileContextMenu, type ContextMenuTarget } from "./FileContextMenu";
import { IconButton } from "./IconButton";
import { conflictSummaryLabel } from "../utils/conflictStatus";

interface Props {
  noVerify?: boolean;
  onNoVerifyChange?: (value: boolean) => void;
  commitMessage?: string;
  onCommitMessageChange?: (message: string) => void;
  /** 提交区「更多提交操作」菜单条目。 */
  commitMenuEntries?: MenuEntry[];
  onMenuCommand?: (id: string) => void;
  status: RepoStatus | null;
  loading: boolean;
  selectedPath: string | null;
  onSelect: (path: string, area: StageArea) => void;
  onResolveConflicts: (path?: string) => void;
  onStageFile: (path: string) => void;
  onUnstageFile: (path: string) => void;
  onDiscardFile: (path: string, area: StageArea) => void;
  onStagePaths: (paths: string[]) => Promise<void>;
  onUnstagePaths: (paths: string[]) => Promise<void>;
  onDiscardPaths: (paths: string[]) => Promise<void>;
  onCleanUntrackedPaths: (paths: string[]) => Promise<void>;
  onDiscardAllUnstaged: () => Promise<void>;
  onUnstageAll: () => Promise<void>;
  onCleanAllUntracked: () => Promise<void>;
  onCommit: (message: string) => void | boolean | Promise<void | boolean>;
  onCommitAndPush: (message: string) => void | boolean | Promise<void | boolean>;
  onAmend: (message: string) => void;
  onStageAllAndCommit?: (message: string) => void;
  onStageAll: () => void;
  onRefresh: () => void;
  operationRunning: boolean;
  onCancelOperation?: () => void;
  onContinueOperation?: () => void;
  onAbortOperation?: () => void;
  onPush?: () => void | Promise<void>;
  syncLoading?: boolean;
  onOpenFolder: () => void;
  onOpenFile: (path: string) => void;
  onRevealInExplorer: (path: string) => void;
  onOpenTerminal: (path: string) => void;
  onAddToGitignore: (pattern: string) => void;
  onCopyPath: (text: string) => void;
}

interface ConfirmDialogChoice {
  label: string;
  description: string;
  disabled?: boolean;
  onConfirm: () => Promise<void>;
}

interface ConfirmDialogState {
  title: string;
  description: string;
  onConfirm?: () => Promise<void>;
  choices?: ConfirmDialogChoice[];
}

const STATUS_LABEL: Record<FileStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflicted: "!",
  type_change: "T",
};

const STATUS_COLOR: Record<FileStatus, string> = {
  added: "text-vsc-git-added",
  untracked: "text-vsc-git-added",
  modified: "text-vsc-git-modified",
  deleted: "text-vsc-git-deleted",
  renamed: "text-vsc-git-added",
  conflicted: "text-vsc-git-modified",
  type_change: "text-vsc-git-modified",
};

const FileRow = React.memo(function FileRow({
  file,
  area,
  selected,
  onSelect,
  actions,
  onContextMenu,
}: {
  file: ChangedFile;
  area: StageArea;
  selected: boolean;
  onSelect: () => void;
  actions: React.ReactNode;
  onContextMenu: (e: React.MouseEvent, target: ContextMenuTarget) => void;
}) {
  const name = file.path.split("/").pop() ?? file.path;
  const dir = file.path.slice(0, file.path.length - name.length);

  return (
    <div
      className={`group mx-1.5 flex items-center gap-1.5 rounded-lg pl-3.5 pr-2 py-1 min-h-[26px] text-[12px] cursor-pointer select-none transition-colors ${
        selected ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg hover:bg-vsc-hover"
      }`}
      onClick={onSelect}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(e, {
          x: e.clientX,
          y: e.clientY,
          path: file.path,
          isDir: false,
          area,
          allFilePaths: [file.path],
        });
      }}
      title={file.path}
    >
      <span
        className={`truncate shrink-0 max-w-[55%] ${
          selected
            ? "text-vsc-fg-bright"
            : file.status === "deleted"
              ? "line-through text-vsc-git-deleted"
              : STATUS_COLOR[file.status]
        }`}
      >
        {name}
      </span>
      {dir && (
        <span className={`text-[11px] truncate flex-1 ${selected ? "text-vsc-fg-bright/70" : "text-vsc-fg-dim"}`}>
          {dir}
        </span>
      )}
      {!dir && <span className="flex-1" />}
      <span
        className="hidden group-hover:inline-flex items-center gap-0.5 shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        {actions}
      </span>
      <span
        className={`w-3.5 text-center font-mono text-[11px] font-semibold shrink-0 ${
          selected ? "text-vsc-fg-bright" : STATUS_COLOR[file.status]
        }`}
      >
        {STATUS_LABEL[file.status]}
      </span>
    </div>
  );
});

interface FileTreeSectionProps {
  files: ChangedFile[];
  area: StageArea;
  selectedPath: string | null;
  onSelect: (path: string, area?: StageArea) => void;
  renderFileActions: (file: ChangedFile) => React.ReactNode;
  renderDirActions?: (node: TreeNode) => React.ReactNode;
  onContextMenu: (e: React.MouseEvent, target: ContextMenuTarget) => void;
}

const FileTreeSection = React.memo(function FileTreeSection({
  files,
  area,
  selectedPath,
  onSelect,
  renderFileActions,
  renderDirActions,
  onContextMenu,
}: FileTreeSectionProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const tree = useMemo(() => buildFileTree(files, true), [files]);

  const toggleDir = useCallback((path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    const isCollapsed = collapsed.has(node.path);
    const indent = 8 + depth * 12;

    if (node.isDir) {
      const slashIdx = node.name.lastIndexOf("/");
      const prefix = slashIdx >= 0 ? node.name.slice(0, slashIdx + 1) : "";
      const base = slashIdx >= 0 ? node.name.slice(slashIdx + 1) : node.name;

      return (
        <React.Fragment key={node.path}>
          <div
            className="group mx-1.5 flex items-center gap-1 rounded-lg pr-2 py-1 min-h-[26px] text-[12px] text-vsc-fg transition-colors hover:bg-vsc-hover cursor-pointer select-none"
            style={{ paddingLeft: Math.max(indent - 6, 2) }}
            onClick={() => toggleDir(node.path)}
            onContextMenu={(e) => {
              e.preventDefault();
              onContextMenu(e, {
                x: e.clientX,
                y: e.clientY,
                path: node.path,
                isDir: true,
                area,
                allFilePaths: node.allFilePaths,
              });
            }}
            title={node.path}
          >
            <span className="flex items-center justify-center text-vsc-fg-muted shrink-0">
              {isCollapsed ? (
                <ChevronRight size={13} strokeWidth={1.75} />
              ) : (
                <ChevronDown size={13} strokeWidth={1.75} />
              )}
            </span>
            <span className="flex-1 truncate">
              {prefix && <span className="text-vsc-fg-dim">{prefix}</span>}
              <span className="text-vsc-fg font-medium">{base}</span>
            </span>
            {renderDirActions && (
              <span
                className="hidden group-hover:inline-flex items-center gap-0.5 shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                {renderDirActions(node)}
              </span>
            )}
          </div>
          {!isCollapsed &&
            node.children.map((child) => renderNode(child, depth + 1))}
        </React.Fragment>
      );
    }

    const file = node.file!;
    const fileArea: StageArea = file.status === "untracked" ? "untracked" : area;
    const isSelected = selectedPath === node.path;

    return (
      <div
        key={node.path}
        className={`group mx-1.5 flex items-center gap-1.5 rounded-lg pr-2 py-1 min-h-[26px] text-[12px] cursor-pointer select-none transition-colors ${
          isSelected ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg hover:bg-vsc-hover"
        }`}
        style={{ paddingLeft: indent + 8 }}
        onClick={() => onSelect(node.path, fileArea)}
        onContextMenu={(e) => {
          e.preventDefault();
          onContextMenu(e, {
            x: e.clientX,
            y: e.clientY,
            path: node.path,
            isDir: false,
            area: fileArea,
            allFilePaths: [node.path],
          });
        }}
        title={node.path}
      >
        <span
          className={`flex-1 truncate ${
            isSelected
              ? "text-vsc-fg-bright"
              : file.status === "deleted"
                ? "line-through text-vsc-git-deleted"
                : STATUS_COLOR[file.status]
          }`}
        >
          {node.name}
        </span>
        <span
          className="hidden group-hover:inline-flex items-center gap-0.5 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {renderFileActions(file)}
        </span>
        <span
          className={`w-3.5 text-center font-mono text-[11px] font-semibold shrink-0 ${
            isSelected ? "text-vsc-fg-bright" : STATUS_COLOR[file.status]
          }`}
        >
          {STATUS_LABEL[file.status]}
        </span>
      </div>
    );
  };

  if (files.length === 0) {
    return <div className="px-4 py-2 text-[12px] text-vsc-fg-dim">无</div>;
  }

  return <div className="py-0.5">{tree.map((node) => renderNode(node, 0))}</div>;
});

function Group({
  title,
  count,
  children,
  action,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="flex flex-col">
      <header
        className="group mx-1.5 flex items-center gap-1.5 px-2 h-[26px] rounded-lg text-[11px] font-semibold uppercase tracking-wide text-vsc-fg-muted cursor-pointer select-none transition-colors hover:bg-vsc-hover hover:text-vsc-fg"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="text-vsc-fg-muted shrink-0">
          {open ? (
            <ChevronDown size={13} strokeWidth={1.75} />
          ) : (
            <ChevronRight size={13} strokeWidth={1.75} />
          )}
        </span>
        <span className="flex-1 truncate">{title}</span>
        {action && (
          <span
            className="inline-flex items-center gap-0.5 mr-1 opacity-0 group-hover:opacity-100 transition-opacity"
            onClick={(e) => e.stopPropagation()}
          >
            {action}
          </span>
        )}
        <span className="px-1.5 py-0.5 rounded-full bg-vsc-fg-bright/5 text-vsc-fg-muted text-[10px] leading-none font-semibold">
          {count}
        </span>
      </header>
      {open && <div className="pb-1">{children}</div>}
    </section>
  );
}

export const SourceControlPanel = React.memo(function SourceControlPanel(props: Props) {
  const { status, loading, selectedPath } = props;

  const [viewMode, setViewMode] = useState<"tree" | "list">(() => {
    try {
      return (
        (localStorage.getItem("git-hunk.sc-view-mode") as "tree" | "list") ||
        "tree"
      );
    } catch {
      return "tree";
    }
  });

  const [contextMenuTarget, setContextMenuTarget] = useState<ContextMenuTarget | null>(null);

  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  const handleContextMenu = useCallback((_e: React.MouseEvent, target: ContextMenuTarget) => {
    setContextMenuTarget(target);
  }, []);

  const conflictedFiles = useMemo(
    () => (status ? status.unstaged.filter((f) => f.status === "conflicted") : []),
    [status],
  );
  const conflictBlockCount = useMemo(
    () => conflictedFiles.reduce((total, file) => total + file.conflict_count, 0),
    [conflictedFiles],
  );
  const normalUnstagedFiles = useMemo(
    () => (status ? status.unstaged.filter((f) => f.status !== "conflicted") : []),
    [status],
  );
  const allChangesFiles = useMemo(() => {
    if (!status) return [];
    return [...normalUnstagedFiles, ...status.untracked].sort((a, b) =>
      a.path.localeCompare(b.path),
    );
  }, [status, normalUnstagedFiles]);

  if (!status) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 p-4 bg-vsc-inset text-vsc-fg-dim">
        <p className="m-0 text-[13px]">尚未打开仓库</p>
        <button
          className="px-3 py-1.5 text-[12px] rounded-lg bg-vsc-accent hover:bg-vsc-accent-hover text-vsc-fg-on-accent border-none cursor-pointer transition-colors"
          onClick={props.onOpenFolder}
        >
          打开仓库…
        </button>
      </div>
    );
  }

  const totalChanges = new Set(
    [...status.staged, ...status.unstaged, ...status.untracked].map((file) => file.path),
  ).size;

  const renderChangeFileActions = (f: ChangedFile) => {
    if (f.status === "untracked") {
      return (
        <>
          <IconButton
            size="xs"
            variant="danger"
            tooltip="删除未跟踪文件"
            icon={<Undo2 size={12} strokeWidth={1.75} />}
            onClick={() => {
              setConfirmDialog({
                title: "删除未跟踪文件？",
                description: `确定要永久删除 ${f.path} 吗？此操作无法撤销！`,
                onConfirm: async () => {
                  await props.onCleanUntrackedPaths([f.path]);
                },
              });
            }}
          />
          <IconButton
            size="xs"
            tooltip="暂存 (加入版本控制)"
            icon={<Plus size={12} strokeWidth={2} />}
            onClick={() => props.onStageFile(f.path)}
          />
        </>
      );
    }
    return (
      <>
        <IconButton
          size="xs"
          variant="danger"
          tooltip="丢弃改动"
          icon={<Undo2 size={12} strokeWidth={1.85} />}
          onClick={() => props.onDiscardFile(f.path, "unstaged")}
        />
        <IconButton
          size="xs"
          tooltip="暂存"
          icon={<Plus size={12} strokeWidth={2} />}
          onClick={() => props.onStageFile(f.path)}
        />
      </>
    );
  };

  const renderChangeDirActions = (node: TreeNode) => {
    return (
      <>
        <IconButton
          size="xs"
          tooltip={`暂存整目录 (${node.allFilePaths.length} 个文件)`}
          icon={<Plus size={12} strokeWidth={2} />}
          onClick={() => void props.onStagePaths(node.allFilePaths)}
        />
        <IconButton
          size="xs"
          variant="danger"
          align="right"
          tooltip={`放弃整目录修改 (${node.allFilePaths.length} 个文件)`}
          icon={<Undo2 size={12} strokeWidth={1.85} />}
          onClick={() => {
            setConfirmDialog({
              title: `放弃目录 ${node.name} 的修改？`,
              description: `确定放弃 ${node.allFilePaths.length} 个文件的所有修改吗？未跟踪文件将被直接删除，此操作不可撤销。`,
              onConfirm: async () => {
                const untrackedSet = new Set(status.untracked.map((u) => u.path));
                const untracked = node.allFilePaths.filter((p) => untrackedSet.has(p));
                const tracked = node.allFilePaths.filter((p) => !untrackedSet.has(p));
                if (tracked.length > 0) {
                  await props.onDiscardPaths(tracked);
                }
                if (untracked.length > 0) {
                  await props.onCleanUntrackedPaths(untracked);
                }
              },
            });
          }}
        />
      </>
    );
  };

  const openDiscardAllDialog = () => {
    const trackedCount = normalUnstagedFiles.length;
    const untrackedCount = status.untracked.length;
    const onlyTrackedDescription = trackedCount === 0
      ? "当前没有已跟踪文件的未暂存修改。"
      : untrackedCount > 0
        ? `还原 ${trackedCount} 个已跟踪文件的未暂存修改，保留 ${untrackedCount} 个未跟踪的新增文件。`
        : `还原 ${trackedCount} 个已跟踪文件的未暂存修改。`;
    const combinedDescription = trackedCount > 0 && untrackedCount > 0
      ? `还原 ${trackedCount} 个已跟踪文件的未暂存修改，并永久删除 ${untrackedCount} 个未跟踪的新增文件。新增文件删除后不可恢复。`
      : trackedCount > 0
        ? `还原 ${trackedCount} 个已跟踪文件的未暂存修改。当前没有未跟踪的新增文件。`
        : untrackedCount > 0
          ? `永久删除 ${untrackedCount} 个未跟踪的新增文件。新增文件删除后不可恢复。`
          : "当前没有可放弃的更改。";

    setConfirmDialog({
      title: "放弃所有修改？",
      description: "已暂存的更改不会受影响。请选择放弃范围：",
      choices: [
        {
          label: "只放弃变更的文件",
          description: onlyTrackedDescription,
          disabled: trackedCount === 0,
          onConfirm: async () => {
            if (trackedCount > 0) await props.onDiscardAllUnstaged();
          },
        },
        {
          label: "放弃变更 + 新增",
          description: combinedDescription,
          disabled: trackedCount === 0 && untrackedCount === 0,
          onConfirm: async () => {
            if (trackedCount > 0) await props.onDiscardAllUnstaged();
            if (untrackedCount > 0) await props.onCleanAllUntracked();
          },
        },
      ],
    });
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-vsc-inset relative">
      {/* 顶栏 */}
      <div className="flex items-center justify-between px-3 h-[35px] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-vsc-fg">
            源代码管理
          </span>
          {totalChanges > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-vsc-fg-bright/10 text-vsc-fg-bright text-[10px] leading-none font-semibold">
              {totalChanges}
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <IconButton
            tooltip="刷新状态"
            icon={<RefreshCw size={13} strokeWidth={1.8} />}
            onClick={props.onRefresh}
          />
          <IconButton
            tooltip="放弃所有未暂存的更改"
            variant="danger"
            disabled={normalUnstagedFiles.length === 0}
            icon={<Undo2 size={13} strokeWidth={1.85} />}
            onClick={() => {
              setConfirmDialog({
                title: "放弃所有更改？",
                description: `确定要放弃所有未暂存的修改吗？共 ${normalUnstagedFiles.length} 个文件，此操作不可撤销。`,
                onConfirm: async () => {
                  await props.onDiscardAllUnstaged();
                },
              });
            }}
          />
          <IconButton
            tooltip="暂存所有更改"
            icon={<Plus size={14} strokeWidth={2} />}
            onClick={props.onStageAll}
          />
          <IconButton
            tooltip={
              viewMode === "tree"
                ? "当前为树状视图，点击切换为列表视图"
                : "当前为列表视图，点击切换为树状视图"
            }
            icon={viewMode === "tree" ? <FolderTree size={13} strokeWidth={1.75} /> : <List size={13} strokeWidth={1.75} />}
            onClick={() => {
              const next = viewMode === "tree" ? "list" : "tree";
              setViewMode(next);
              try {
                localStorage.setItem("git-hunk.sc-view-mode", next);
              } catch {}
            }}
          />
        </div>
      </div>

      <ConventionalCommitForm
        noVerify={props.noVerify}
        onNoVerifyChange={props.onNoVerifyChange}
        key={status.workdir}
        initialMessage={props.commitMessage}
        onMessageChange={props.onCommitMessageChange}
        branch={status.branch}
        stagedCount={status.staged.length}
        totalChangesCount={allChangesFiles.length}
        hasConflicts={conflictedFiles.length > 0}
        onCommit={props.onCommit}
        onCommitAndPush={props.onCommitAndPush}
        onAmend={props.onAmend}
        aiContext={{ workspace: status.workdir }}
        needsPublish={!status.detached && (status.needs_publish ?? status.upstream === null)}
        canPublish={status.has_head !== false}
        ahead={status.ahead}
        behind={status.behind}
        onPush={props.onPush}
        syncLoading={props.syncLoading}
        menuEntries={props.commitMenuEntries}
        onMenuCommand={props.onMenuCommand}
      />
      {props.syncLoading && <div className="mx-3 mb-2 flex items-center justify-between text-xs text-vsc-fg-muted"><span>正在执行 Git 操作…</span><button type="button" className="rounded-lg text-vsc-accent-fg hover:text-vsc-fg-bright" onClick={props.onCancelOperation}>取消操作</button></div>}
      {status.operation && <div className="mx-3 mb-2 rounded-xl border border-vsc-git-modified/20 bg-vsc-warning/10 p-2.5 text-xs text-vsc-git-modified">
        <div>正在进行 {status.operation}，解决冲突并暂存后继续。</div>
        <div className="mt-2 flex gap-2">
          <button type="button" disabled={loading || conflictedFiles.length > 0} onClick={props.onContinueOperation} className="rounded-lg bg-vsc-accent px-2.5 py-1 text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover disabled:opacity-40">继续操作</button>
          <button type="button" disabled={loading} onClick={props.onAbortOperation} className="rounded-lg bg-vsc-active-inactive px-2.5 py-1 transition-colors hover:bg-vsc-selection">中止操作</button>
        </div>
      </div>}
      {conflictedFiles.length > 0 && (
        <div className="px-3 py-1.5 text-[11px] text-vsc-fg-muted">
          {conflictSummaryLabel(conflictedFiles.length, conflictBlockCount, status.details_loaded !== false)}
        </div>
      )}

      <div className="flex-1 overflow-y-auto min-h-0">
        {conflictedFiles.length > 0 && (
          <Group
            title="未解决的冲突"
            count={conflictedFiles.length}
            action={
              <button
                type="button"
                className="mr-1 rounded-lg px-1.5 py-0.5 text-[10px] text-vsc-accent-fg opacity-100 transition-colors hover:bg-vsc-hover"
                onClick={() => props.onResolveConflicts()}
              >
                解决冲突…
              </button>
            }
          >
            {viewMode === "tree" ? (
              <FileTreeSection
                files={conflictedFiles}
                area="unstaged"
                selectedPath={selectedPath}
                onSelect={(p) => props.onResolveConflicts(p)}
                onContextMenu={handleContextMenu}
                renderFileActions={(f) => (
                  <>
                    <IconButton
                      size="xs"
                      tooltip="在合并工作区中打开"
                      icon={<GitMerge size={12} strokeWidth={2} />}
                      onClick={() => props.onResolveConflicts(f.path)}
                    />
                    <IconButton
                      size="xs"
                      variant="danger"
                      align="right"
                      tooltip="丢弃此冲突改动 (还原至 HEAD)"
                      icon={<Undo2 size={12} strokeWidth={1.85} />}
                      onClick={() => props.onDiscardFile(f.path, "unstaged")}
                    />
                  </>
                )}
              />
            ) : (
              conflictedFiles.map((f) => (
                <FileRow
                  key={`c-${f.path}`}
                  file={f}
                  area="unstaged"
                  selected={selectedPath === f.path}
                  onSelect={() => props.onResolveConflicts(f.path)}
                  onContextMenu={handleContextMenu}
                  actions={
                    <>
                      <IconButton
                        size="xs"
                        tooltip="在合并工作区中打开"
                        icon={<GitMerge size={12} strokeWidth={2} />}
                        onClick={() => props.onResolveConflicts(f.path)}
                      />
                      <IconButton
                        size="xs"
                        variant="danger"
                        align="right"
                        tooltip="丢弃此冲突改动 (还原至 HEAD)"
                        icon={<Undo2 size={12} strokeWidth={1.85} />}
                        onClick={() => props.onDiscardFile(f.path, "unstaged")}
                      />
                    </>
                  }
                />
              ))
            )}
          </Group>
        )}

        {status.staged.length > 0 && (
          <Group
            title="已暂存的更改"
            count={status.staged.length}
            action={
              <IconButton
                size="xs"
                align="right"
                tooltip="取消暂存所有更改 (Unstage All)"
                icon={<Minus size={12} strokeWidth={2} />}
                onClick={props.onUnstageAll}
              />
            }
          >
            {viewMode === "tree" ? (
              <FileTreeSection
                files={status.staged}
                area="staged"
                selectedPath={selectedPath}
                onSelect={(p) => props.onSelect(p, "staged")}
                onContextMenu={handleContextMenu}
                renderFileActions={(f) => (
                  <IconButton
                    size="xs"
                    align="right"
                    tooltip="取消暂存"
                    icon={<Minus size={12} strokeWidth={2} />}
                    onClick={() => props.onUnstageFile(f.path)}
                  />
                )}
                renderDirActions={(node) => (
                  <IconButton
                    size="xs"
                    align="right"
                    tooltip={`取消暂存整目录 (${node.allFilePaths.length} 个文件)`}
                    icon={<Minus size={12} strokeWidth={2} />}
                    onClick={() => void props.onUnstagePaths(node.allFilePaths)}
                  />
                )}
              />
            ) : (
              status.staged.map((f) => (
                <FileRow
                  key={`s-${f.path}`}
                  file={f}
                  area="staged"
                  selected={selectedPath === f.path}
                  onSelect={() => props.onSelect(f.path, "staged")}
                  onContextMenu={handleContextMenu}
                  actions={
                    <IconButton
                      size="xs"
                      align="right"
                      tooltip="取消暂存"
                      icon={<Minus size={12} strokeWidth={2} />}
                      onClick={() => props.onUnstageFile(f.path)}
                    />
                  }
                />
              ))
            )}
          </Group>
        )}

        {allChangesFiles.length > 0 && (
          <Group
            title="更改"
            count={allChangesFiles.length}
            action={
              <>
                <IconButton
                  size="xs"
                  variant="danger"
                  align="right"
                  tooltip="放弃所有修改…"
                  icon={<Undo2 size={12} strokeWidth={1.85} />}
                  onClick={openDiscardAllDialog}
                />
                <IconButton
                  size="xs"
                  tooltip="暂存所有更改"
                  icon={<Plus size={12} strokeWidth={2} />}
                  onClick={props.onStageAll}
                />
              </>
            }
          >
            {viewMode === "tree" ? (
              <FileTreeSection
                files={allChangesFiles}
                area="unstaged"
                selectedPath={selectedPath}
                onSelect={(p, a) =>
                  props.onSelect(
                    p,
                    a ?? (status.untracked.some((u) => u.path === p) ? "untracked" : "unstaged"),
                  )
                }
                onContextMenu={handleContextMenu}
                renderFileActions={renderChangeFileActions}
                renderDirActions={renderChangeDirActions}
              />
            ) : (
              allChangesFiles.map((f) => {
                const isUntracked = f.status === "untracked";
                const fileArea: StageArea = isUntracked ? "untracked" : "unstaged";
                return (
                  <FileRow
                    key={`change-${f.path}`}
                    file={f}
                    area={fileArea}
                    selected={selectedPath === f.path}
                    onSelect={() => props.onSelect(f.path, fileArea)}
                    onContextMenu={handleContextMenu}
                    actions={renderChangeFileActions(f)}
                  />
                );
              })
            )}
          </Group>
        )}

        {totalChanges === 0 && (
          <div className="text-center py-10 px-4 text-vsc-fg-dim text-[12px]">
            没有检测到更改
          </div>
        )}
      </div>

      {loading && (
        <div className="px-3 py-1 bg-vsc-inset text-[11px] text-vsc-fg-muted shrink-0">
          刷新中…
        </div>
      )}

      <FileContextMenu
        target={contextMenuTarget}
        workdir={status.workdir}
        onClose={() => setContextMenuTarget(null)}
        onOpenFile={props.onOpenFile}
        onRevealInExplorer={props.onRevealInExplorer}
        onOpenTerminal={props.onOpenTerminal}
        onStage={(paths) => void props.onStagePaths(paths)}
        onUnstage={(paths) => void props.onUnstagePaths(paths)}
        onDiscard={(paths) => {
          const untrackedSet = new Set(status.untracked.map(item => item.path));
          const untracked = paths.filter(path => untrackedSet.has(path));
          const tracked = paths.filter(path => !untrackedSet.has(path));
          setConfirmDialog({
            title: `放弃 ${paths.length} 个文件的修改？`,
            description: `将丢弃 ${tracked.length} 个已跟踪文件的未暂存修改${untracked.length ? `，并永久删除 ${untracked.length} 个未跟踪文件` : ""}；已暂存内容保持不变，此操作不可撤销。`,
            onConfirm: async () => {
              if (tracked.length) await props.onDiscardPaths(tracked);
              if (untracked.length) await props.onCleanUntrackedPaths(untracked);
            },
          });
        }}
        onCleanUntracked={(paths) => {
          setConfirmDialog({
            title: `删除 ${paths.length} 个未跟踪项？`,
            description: "此操作将永久从磁盘删除文件，不可恢复。",
            onConfirm: async () => {
              await props.onCleanUntrackedPaths(paths);
            },
          });
        }}
        onAddToGitignore={props.onAddToGitignore}
        onCopyPath={props.onCopyPath}
      />

      {confirmDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-vsc-backdrop"
          onClick={() => setConfirmDialog(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="source-control-confirm-title"
            className="w-[420px] max-w-[90vw] bg-vsc-elevated rounded-2xl p-5 shadow-vsc-dialog ring-1 ring-inset ring-vsc-fg-bright/5"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") setConfirmDialog(null);
            }}
          >
            <div id="source-control-confirm-title" className="text-[14px] font-semibold text-vsc-fg-bright mb-2">{confirmDialog.title}</div>
            <p className="text-[12.5px] text-vsc-fg leading-relaxed mb-4 mt-0">
              {confirmDialog.description}
            </p>
            {confirmDialog.choices ? (
              <>
                <div className="flex flex-col gap-2">
                  {confirmDialog.choices.map((choice, index, choices) => (
                    <button
                      key={choice.label}
                      type="button"
                      disabled={choice.disabled}
                      className={`flex w-full flex-col gap-0.5 rounded-xl border px-3.5 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:border-vsc-border-strong disabled:bg-vsc-input disabled:text-vsc-fg-dim ${
                        index === choices.length - 1
                          ? "border-vsc-git-deleted bg-vsc-git-deleted text-vsc-fg-on-danger hover:bg-vsc-danger-hover"
                          : "border-vsc-git-deleted/40 bg-vsc-git-deleted/10 text-vsc-danger-fg hover:bg-vsc-git-deleted/20"
                      }`}
                      onClick={async () => {
                        const fn = choice.onConfirm;
                        setConfirmDialog(null);
                        await fn();
                      }}
                    >
                      <span className="text-[12.5px] font-medium">{choice.label}</span>
                      <span className="text-[11.5px] leading-relaxed opacity-85">{choice.description}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-3 flex justify-end">
                  <button
                    type="button"
                    className="px-3 py-1.5 text-[12px] rounded-lg bg-vsc-input hover:bg-vsc-active-inactive text-vsc-fg border-none cursor-pointer transition-colors"
                    onClick={() => setConfirmDialog(null)}
                  >
                    取消
                  </button>
                </div>
              </>
            ) : (
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="px-3 py-1.5 text-[12px] rounded-lg bg-vsc-input hover:bg-vsc-active-inactive text-vsc-fg border-none cursor-pointer transition-colors"
                  onClick={() => setConfirmDialog(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="px-3 py-1.5 text-[12px] rounded-lg bg-vsc-git-deleted hover:bg-vsc-danger-hover text-vsc-fg-on-danger border-none cursor-pointer font-medium transition-colors"
                  onClick={async () => {
                    const fn = confirmDialog.onConfirm;
                    setConfirmDialog(null);
                    if (fn) await fn();
                  }}
                >
                  确定执行
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
