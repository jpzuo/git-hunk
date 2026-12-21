/**
 * 命令面板参数层：把现有表单/选择器原样嵌进面板 body。
 * 这里只做适配（读取当前状态、把成功/失败交回面板），不复制表单逻辑。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { BranchActionMode, BranchInfo, CommitResult, FileAction, GitFileTarget, RemoteAction, RepoStatus, StashInfo } from "../types";
import type { RepositoryApi } from "../api";
import type { ConfirmHandler } from "../commands/confirmation";
import type { ActionLayerApi } from "./CommandPalette";
import { BranchQuickPick } from "./BranchQuickPick";
import { ConventionalCommitForm } from "./ConventionalCommitForm";
import { GitFileActionPicker } from "./GitFileActionPicker";
import { RemoteWorkflowDialog } from "./RemoteWorkflowDialog";
import { StashSaveForm } from "./StashSaveForm";

const branchModes: Record<string, BranchActionMode> = {
  "git.viewBranches": "manage",
  "git.checkout": "checkout",
  "git.branch": "create",
  "git.renameBranch": "rename",
  "git.deleteBranch": "delete",
};

export function branchModeForCommand(commandId: string): BranchActionMode | null {
  return branchModes[commandId] ?? null;
}

export interface PaletteBranchLayerProps {
  mode: BranchActionMode;
  api: ActionLayerApi;
  branches: BranchInfo[];
  currentBranch: string | null;
  loading: boolean;
  refresh: () => Promise<unknown>;
  onCheckout: (name: string) => Promise<void>;
  onCreateBranch: (name: string, checkoutImmediately: boolean) => Promise<void>;
  onCreateAndCheckout: (name: string) => Promise<void>;
  onRenameBranch: (oldName: string, newName: string) => Promise<void>;
  onDeleteBranch: (name: string, force: boolean, deleteRemote?: boolean) => Promise<void>;
  onMergeBranch: (sourceRef: string) => void;
  mergeDisabledReason?: string;
  onShowHistory?: () => void;
}

export function PaletteBranchLayer(props: PaletteBranchLayerProps) {
  const { api, mode, refresh } = props;
  useEffect(() => { void Promise.resolve(refresh()).catch(() => {}); }, [refresh]);
  return <BranchQuickPick
    open
    embedded
    mode={mode}
    branches={props.branches}
    currentBranch={props.currentBranch}
    loading={props.loading}
    onClose={api.back}
    onRefresh={async () => { await refresh(); }}
    onCheckout={props.onCheckout}
    onCreateBranch={props.onCreateBranch}
    onCreateAndCheckout={props.onCreateAndCheckout}
    onRenameBranch={props.onRenameBranch}
    onDeleteBranch={props.onDeleteBranch}
    onMergeBranch={props.onMergeBranch}
    mergeDisabledReason={props.mergeDisabledReason}
    onDone={message => api.finish(
      message,
      props.onShowHistory ? [{ label: "查看提交历史", primary: true, run: props.onShowHistory }] : undefined,
    )}
  />;
}

export function commitPresetForCommand(commandId: string): { scope: "staged" | "all"; amend: boolean } | null {
  switch (commandId) {
    case "git.commit": return { scope: "staged", amend: false };
    case "git.commitAmend": return { scope: "staged", amend: true };
    case "git.commitAll": return { scope: "all", amend: false };
    case "git.commitAllAmend": return { scope: "all", amend: true };
    default: return null;
  }
}

export interface PaletteCommitInput {
  message: string;
  scope: "staged" | "all";
  amend: boolean;
  noVerify: boolean;
}

export interface PaletteCommitLayerProps {
  commandId: string;
  api: ActionLayerApi;
  status: RepoStatus;
  commitMessage: string;
  onMessageChange: (message: string) => void;
  noVerify: boolean;
  onNoVerifyChange: (value: boolean) => void;
  runCommit: (input: PaletteCommitInput) => Promise<CommitResult>;
  /** AI 多提交计划执行完成后的刷新回调（由 App 传入 reloadAfterCommit）。 */
  onPlanCommitted?: () => void | Promise<void>;
  onShowHistory?: () => void;
}

export function PaletteCommitLayer(props: PaletteCommitLayerProps) {
  const preset = commitPresetForCommand(props.commandId) ?? { scope: "staged" as const, amend: false };
  const [scope, setScope] = useState<"staged" | "all">(preset.scope);
  const [amend, setAmend] = useState(preset.amend);
  const { api, status } = props;
  const stagedCount = status.staged.length;
  const totalChanges = stagedCount + status.unstaged.length + status.untracked.length;
  const hasConflicts = [...status.staged, ...status.unstaged].some(file => file.status === "conflicted");
  // 已推送到远端且本地没有领先提交时，Amend 会改写已发布历史；仅做非阻塞提示，真正的远端改写由后续强推确认保护。
  const pushedHead = Boolean(status.upstream) && (status.ahead ?? 0) === 0;
  const effectiveCount = amend
    ? Math.max(scope === "all" ? Math.max(stagedCount, totalChanges) : stagedCount, 1)
    : scope === "all" ? Math.max(stagedCount, totalChanges) : stagedCount;

  const handleCommit = async (message: string) => {
    const result = await props.runCommit({ message, scope, amend, noVerify: props.noVerify });
    api.finish(
      amend ? `已修改上次提交为 ${result.short_oid} ${result.summary}` : `已提交 ${result.short_oid} ${result.summary}`,
      props.onShowHistory ? [{ label: "查看提交历史", primary: true, run: props.onShowHistory }] : undefined,
    );
  };

  return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-commit-layer>
    <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2 text-[11.5px] text-[#b4bcc7]">
      <span>提交范围</span>
      {(["staged", "all"] as const).map(value => <button key={value} type="button" aria-pressed={scope === value}
        className={"rounded-lg border-0 px-2 py-0.5 text-[11.5px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-[#7db696] " + (scope === value ? "bg-[#3a424c] text-[#f4f6f8]" : "bg-white/5 text-[#b4bcc7] hover:bg-white/10")}
        onClick={() => setScope(value)}>
        {value === "staged" ? `仅已暂存 (${stagedCount})` : `全部更改 (${totalChanges})`}
      </button>)}
      <label className="ml-auto flex items-center gap-1.5">
        <input type="checkbox" className="accent-[#3f8f68]" checked={amend} onChange={event => setAmend(event.target.checked)} />
        修改上次提交 (Amend)
      </label>
    </div>
    {scope === "all" && <div className="px-3 pt-1 text-[11px] text-[#9ba4af]">将先暂存全部未暂存与未跟踪文件，再完成提交。</div>}
    {amend && pushedHead && <div role="status" className="mx-3 mt-2 rounded-xl bg-[#3a3324] px-2 py-1 text-[11.5px] text-[#e2c08d]">
      当前 HEAD 已推送到 {status.upstream}；Amend 只改写本地提交，推送时需要使用强推（force-with-lease）。
    </div>}
    {!amend && effectiveCount === 0 && <div role="status" className="px-3 pt-2 text-[11.5px] text-[#e2c08d]">
      暂存区为空，请先暂存更改，或改选「全部更改」。
    </div>}
    {hasConflicts && <div role="alert" className="px-3 pt-2 text-[11.5px] text-[#f48771]">存在未解决的冲突文件，请先解决并暂存。</div>}
    <ConventionalCommitForm
      embedded
      autoFocus
      branch={status.branch ?? null}
      noVerify={props.noVerify}
      onNoVerifyChange={props.onNoVerifyChange}
      initialMessage={props.commitMessage}
      onMessageChange={props.onMessageChange}
      stagedCount={effectiveCount}
      hasConflicts={hasConflicts}
      onCommit={handleCommit}
      onCommitAndPush={async () => false}
      aiContext={{
        workspace: status.workdir,
        scope,
        amend,
        operationInProgress: status.operation != null,
        onPlanCommitted: props.onPlanCommitted,
      }}
    />
  </div>;
}

export function fileActionForCommand(commandId: string): FileAction | null {
  if (commandId === "git.stageFiles") return "stage";
  if (commandId === "git.unstageFiles") return "unstage";
  if (commandId === "git.discardFiles") return "discard";
  return null;
}

const fileActionNames: Record<FileAction, string> = { stage: "暂存", unstage: "取消暂存", discard: "丢弃" };

export interface PaletteFilePickerLayerProps {
  action: FileAction;
  api: ActionLayerApi;
  files: GitFileTarget[];
  onApply: (files: GitFileTarget[], confirm: ConfirmHandler) => Promise<void>;
}

export function PaletteFilePickerLayer({ action, api, files, onApply }: PaletteFilePickerLayerProps) {
  return <GitFileActionPicker
    embedded
    action={action}
    files={files}
    onClose={api.back}
    onApply={chosen => onApply(chosen, api.confirm)}
    onDone={count => api.finish(`已${fileActionNames[action]} ${count} 个文件`)}
  />;
}

export function stashSaveDefaults(commandId: string): { includeUntracked: boolean; keepIndex: boolean } | null {
  if (commandId === "git.stash") return { includeUntracked: false, keepIndex: false };
  if (commandId === "git.stashIncludeUntracked") return { includeUntracked: true, keepIndex: false };
  if (commandId === "git.stashKeepIndex") return { includeUntracked: false, keepIndex: true };
  return null;
}

export interface PaletteStashSaveLayerProps {
  commandId: string;
  api: ActionLayerApi;
  hasChanges: boolean;
  hasTrackedChanges?: boolean;
  onSave: (message: string, includeUntracked: boolean, keepIndex: boolean) => Promise<boolean>;
  onShowStashes?: () => void;
}

export function PaletteStashSaveLayer({ commandId, api, hasChanges, hasTrackedChanges, onSave, onShowStashes }: PaletteStashSaveLayerProps) {
  const defaults = stashSaveDefaults(commandId) ?? { includeUntracked: false, keepIndex: false };
  // 只有未跟踪文件时自动包含未跟踪文件，避免用户进入空可用状态后再手动勾选。
  const includeUntracked = defaults.includeUntracked || (commandId === "git.stash" && hasTrackedChanges === false);
  return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <div className="px-3 pt-2 text-[11.5px] text-[#b4bcc7]">储藏当前工作区变更（说明可留空直接保存）</div>
    <StashSaveForm
      embedded
      autoFocus
      hasChanges={hasChanges}
      disabled={false}
      defaultIncludeUntracked={includeUntracked}
      defaultKeepIndex={defaults.keepIndex}
      onSave={async (message, includeUntracked, keepIndex) => {
        const saved = await onSave(message || "stashed from command palette", includeUntracked, keepIndex);
        if (saved) {
          api.finish(
            message ? `已储藏：${message}` : "已储藏当前更改",
            onShowStashes ? [{ label: "查看储藏列表", primary: true, run: onShowStashes }] : undefined,
          );
        }
        return saved;
      }}
    />
  </div>;
}

export interface PaletteStashApplyLayerProps {
  commandId: "git.stashApply" | "git.stashDrop";
  api: ActionLayerApi;
  stashes: StashInfo[];
  loading: boolean;
  refresh: () => Promise<unknown>;
  onAction: (index: number, action: "apply" | "pop" | "drop") => Promise<void>;
  onShowChanges?: () => void;
}

export function PaletteStashApplyLayer(props: PaletteStashApplyLayerProps) {
  const { api, refresh, stashes, loading, commandId } = props;
  const dropOnly = commandId === "git.stashDrop";
  const [mode, setMode] = useState<"apply" | "pop" | "drop">(dropOnly ? "drop" : "apply");
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const selection = Math.min(active, Math.max(0, stashes.length - 1));

  useEffect(() => { void Promise.resolve(refresh()).catch(() => {}); }, [refresh]);
  useEffect(() => { rootRef.current?.focus(); }, [loading, stashes.length]);

  const execute = async (stash: StashInfo | undefined) => {
    if (!stash || busy) return;
    if (mode === "drop") {
      const accepted = await api.confirm({
        title: "删除这条储藏？",
        workspace: stash.name,
        paths: [`${stash.name}: ${stash.message || stash.oid.slice(0, 8)}`],
        detail: "将永久删除该储藏记录，无法通过 Git 恢复。",
        itemLabel: "储藏记录",
      });
      if (!accepted) return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onAction(stash.index, mode);
      api.finish(
        `${mode === "drop" ? "已删除" : mode === "pop" ? "已弹出" : "已应用"} ${stash.name}${stash.message ? ` · ${stash.message}` : ""}`,
        props.onShowChanges ? [{ label: "查看变更", primary: true, run: props.onShowChanges }] : undefined,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const title = dropOnly ? "删除储藏" : "应用储藏";

  return <div ref={rootRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden px-3 py-2 text-[12px] outline-none"
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!stashes.length) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((selection + step + stashes.length) % stashes.length);
      } else if (event.key === "Enter" && document.activeElement === rootRef.current) {
        event.preventDefault();
        void execute(stashes[selection]);
      }
    }}>
    <div className="flex flex-wrap items-center gap-2">
      <strong className="text-[#e5e9ee]">{title}</strong>
      {!dropOnly && <div className="flex gap-1">
        {(["apply", "pop"] as const).map(value => <button key={value} type="button" aria-pressed={mode === value}
          className={"rounded-lg border-0 px-2 py-0.5 text-[11.5px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-[#7db696] " + (mode === value ? "bg-[#3a424c] text-[#f4f6f8]" : "bg-white/5 text-[#b4bcc7] hover:bg-white/10")}
          onClick={() => setMode(value)}>
          {value === "apply" ? "应用（保留记录）" : "弹出（应用后移除）"}
        </button>)}
      </div>}
      <span className="ml-auto text-[11px] text-[#9ba4af]">↑↓ 选择 · Enter {mode === "drop" ? "确认删除" : mode === "pop" ? "弹出" : "应用"}</span>
    </div>
    {error && <div role="alert" className="text-[11.5px] text-[#f48771] whitespace-pre-wrap">{error}</div>}
    {loading && !stashes.length ? <div role="status" className="py-6 text-center text-[#9ba4af]">正在读取储藏列表…</div>
      : stashes.length ? <div role="listbox" aria-label="储藏列表" className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-white/10 p-1">
        {stashes.map((stash, index) => <button key={stash.oid || stash.name} type="button" role="option" aria-selected={index === selection} disabled={busy}
          className={"flex w-full items-center gap-2 rounded-lg border-0 px-2 py-1.5 text-left text-[12px] outline-none " + (index === selection ? "bg-[#3a424c] text-[#f4f6f8]" : "bg-transparent text-[#e5e9ee] hover:bg-[#2d3239]")}
          onMouseEnter={() => setActive(index)} onClick={() => { setActive(index); void execute(stash); }}>
          <span className="min-w-0 flex-1 truncate">{stash.message || stash.name}</span>
          <span className="shrink-0 text-[11px] text-[#b4bcc7]">{stash.name}</span>
        </button>)}
      </div> : <div role="status" className="py-6 text-center text-[#9ba4af]">当前没有 Stash 储藏记录</div>}
  </div>;
}

const remoteActions: Record<string, RemoteAction> = {
  "git.pull": "pull",
  "git.pullRebase": "pullRebase",
  "git.pullFastForward": "pullFastForward",
  "git.pullAdvanced": "pull",
  "git.push": "push",
  "git.pushForce": "pushForce",
  "git.pushAdvanced": "push",
};

export function remoteActionForCommand(commandId: string): RemoteAction | null {
  return remoteActions[commandId] ?? null;
}

export interface PaletteRemoteLayerProps {
  api: ActionLayerApi;
  action: RemoteAction;
  workspace: string;
  targetBranch: string;
  client: RepositoryApi;
  activeWorkspace: string | null;
  onUpdated: () => void;
  onResolve: () => void;
  onShowChanges: () => void;
  onOpenOrigin: () => Promise<void>;
}

export function PaletteRemoteLayer(props: PaletteRemoteLayerProps) {
  const action = useMemo(() => props.action, [props.action]);
  return <RemoteWorkflowDialog
    embedded
    action={action}
    workspace={props.workspace}
    targetBranch={props.targetBranch}
    client={props.client}
    activeWorkspace={props.activeWorkspace}
    onClose={props.api.back}
    onUpdated={props.onUpdated}
    onResolve={props.onResolve}
    onShowChanges={props.onShowChanges}
    onOpenOrigin={props.onOpenOrigin}
  />;
}
