/**
 * 隙光 · Hunklight 主应用壳。
 *
 * 布局取向：**以 Git 为中心，而不是以编辑器为中心**。
 * - 提交历史以紧凑列表展示，点击记录查看提交详情。
 * - 左栏是带文字的功能导航（提交 / 变更 / 分支 / Stash / 标签 / 远程），
 *   不再需要用户猜图标含义
 * - 提交列表、侧栏详情与文件预览形成「历史 → 变更 → 内容」的阅读动线。
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  FolderGit2,
  History,
  FileDiff,
  FolderTree,
  GitBranch,
  Archive,
  FolderOpen,
  Folder,
  GitFork,
  Command as CommandIcon,
  RefreshCw,
  ChevronDown,
  Search,
  Settings as SettingsIcon,
  X,
  Check,
  Globe,
  Play,
} from "lucide-react";
import "./index.css";

import { useScriptRuns } from "./hooks/useScriptRuns";
import { useTerminals } from "./hooks/useTerminals";
import { useRepositoryLists } from "./hooks/useRepositoryLists";
import { useRepositoryWatcher } from "./hooks/useRepositoryWatcher";
import { useExternalDrop, type ExternalDropEvent } from "./files/useExternalDrop";
import { allowExternal, revokeExternal } from "./files/externalScope";
import type { ExplorerActions } from "./components/FileExplorerPanel";
import { useStartupRestore } from "./hooks/useStartupRestore";
import { useNotifications } from "./hooks/useNotifications";
import { APP_NAME, APP_TAGLINE } from "./brand";
import { useRemoteActions, type RemoteActionApi } from "./hooks/useRemoteActions";
import { mergeWorkspaceLabels, pendingWorkspace, SESSION_LABELS } from "./utils/workspaceSession";
import { isGitOperationRunning, subscribeGitOperations } from "./utils/gitOperationState";
import { createApi, GitHunkError, type RepositoryApi } from "./api";
import { confirmGitAction, type ConfirmHandler } from "./commands/confirmation";
import { ActionCancelledError, isCancelledAction } from "./utils/actionErrors";
import { sameWorkspace } from "./utils/workspaceIdentity";
import { isStillConflicted } from "./utils/conflictStatus";
import { requestFind } from "./utils/findBridge";
import type { Command } from "./commands/registry";
import type { CommandContext, PickRequest } from "./commands/registry";
import { CommandRegistry } from "./commands/registry";
import { buildCommands } from "./commands/builtin";
import { useCommandKeybindings } from "./commands/keybindings";
import { buildMenuEntries } from "./commands/menus";
import { CommandPalette, type ActionLayerApi } from "./components/CommandPalette";
import {
  PaletteBranchLayer,
  PaletteCommitLayer,
  PaletteFilePickerLayer,
  PaletteRemoteLayer,
  PaletteStashApplyLayer,
  PaletteStashSaveLayer,
  branchModeForCommand,
  commitPresetForCommand,
  fileActionForCommand,
  remoteActionForCommand,
  stashSaveDefaults,
} from "./components/PaletteActionLayers";
import { NotificationCenter } from "./components/NotificationCenter";
import { GitOutputDialog } from "./components/GitOutputDialog";
import { QuickPick } from "./components/QuickPick";
import { GitFileActionPicker } from "./components/GitFileActionPicker";
import { fileActionCandidates } from "./commands/fileActions";
import { SideBySideDiff, CommitList, BranchQuickPick, CreateWorktreeDialog, MergeBranchDialog, PullDialog, PushDialog, RepositoriesPanel, ScriptsPanel, ScriptRunnerConsole, StashReviewPage, UpdateDialog } from "./components/DeferredPanels";
import { WorkdirDiffTabs } from "./components/WorkdirDiffTabs";
import { createRefreshCounters, createRefreshScheduler, type RefreshDomain } from "./hooks/refreshScheduler";
import { gitCommandAvailability } from "./commands/availability";
import { SourceControlPanel } from "./components/SourceControlPanel";
import { SystemSettingsDialog } from "./components/SystemSettingsDialog";
import { IconButton } from "./components/IconButton";
import { CommitStatistics } from "./components/CommitStatistics";
import { StashPanel } from "./components/StashPanel";
import { ResizableSplit } from "./components/ResizableSplit";
import { TagManagerDialog } from "./components/TagManagerDialog";
import { WorkspaceTabs } from "./components/WorkspaceTabs";
import { WindowControls } from "./components/WindowControls";
import { FileExplorerPanel } from "./components/FileExplorerPanel";
import {
  GlobalSearchPanel,
  createDefaultGlobalSearchState,
  type GlobalSearchState,
} from "./components/GlobalSearchPanel";
import { FilePreviewPage } from "./components/DeferredFilePreview";
import { DocumentQuestionDialog } from "./components/DocumentQuestionDialog";
import { createUntitledDocument, dirtyDocuments, documentKey, documentRevision, forgetDocuments, forgetWorkspace, getDocument, refreshDocuments, registerUntitledSaveHandler, saveAllDocuments, saveDocument, saveUntitledDocumentAs, setDocumentReferences, subscribeDocuments, untitledDocumentLabel, type DocumentModel } from "./documents/store";
import { guardDocuments } from "./documents/guards";
import { useTauriEvent } from "./hooks/useTauriEvent";
import { invoke } from "@tauri-apps/api/core";
import { EditorTabBar } from "./components/EditorTabBar";
import { SaveAsDialog } from "./components/SaveAsDialog";
import { UpdateBanner } from "./components/UpdateBanner";
import { useUpdater } from "./updater/useUpdater";
import { useZoom } from "./zoom/useZoom";
import { formatZoom, isDefaultZoom } from "./zoom/zoomUtils";
import { useResolvedTheme } from "./theme/themeStore";
import { CommitDetailSidebar } from "./components/CommitDetailSidebar";
import { FileHistoryPanel } from "./components/FileHistoryPanel";
import type { SnapshotTreeState } from "./components/CommitSnapshotTree";
import type {
  BranchActionMode,
  RemoteAction,
  CatalogItemSummary,
  EditorTab,
  FileEntry,
  FileAction,
  FileStatus,
  GitFileTarget,
  GitHunkTarget,
  RepoStatus,
  SearchHighlightSpec,
  BranchInfo,
  StageArea,
  StashInfo,
  TagInfo,
  WorkspaceSummary,
  WorkspaceInfo,
  ChangedFile,
} from "./types";
import type {
  CommitDetail,
  ConflictMergeApply,
  ConflictMergeData,
  FilePair,
  HistoryCommit,
  CommitPage,
} from "./historyTypes";

const ConflictWorkspace = lazy(() =>
  import("./components/ConflictWorkspace").then((module) => ({ default: module.ConflictWorkspace })),
);

const RECENT_REPO_KEY = "git-hunk.recent-repo";
const RECENT_WORKSPACES_KEY = "git-hunk.open-workspaces";
const ACTIVE_WORKSPACE_KEY = "git-hunk.active-workspace";

interface WorkspaceViewCache {
  nav: NavView;
  commitMessage: string;
  selectedOid: string | null;
  reviewingOid: string | null;
  selectedFile: string | null;
  workdirSelection: { path: string; area: StageArea } | null;
  selectedPreviewFile: string | null;
  tabs: EditorTab[];
  activeTabId: string | null;
  /** 文件目录视图最后一次激活的标签；离开后 activeTabId 会被清空。 */
  lastFileTabId?: string | null;
  graphScrollTop?: number;
  historyBranchScope?: string;
  historyFilterQuery?: string;
  globalSearchState?: GlobalSearchState;
}

interface UntitledSaveRequest {
  doc: DocumentModel;
  oldPath: string;
  resolve: (saved: boolean) => void;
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

function getWorkdirFileStatus(st: RepoStatus | null, path: string): FileStatus | undefined {
  if (!st) return undefined;
  const norm = path.replace(/\\/g, "/");
  const unstaged = st.unstaged.find((f) => f.path === norm);
  if (unstaged) return unstaged.status;
  const untracked = st.untracked.find((f) => f.path === norm);
  if (untracked) return untracked.status;
  const staged = st.staged.find((f) => f.path === norm);
  if (staged) return staged.status;
  return undefined;
}

const PAGE_SIZE = 200;

/** 左栏导航项。 */
type NavView = "files" | "search" | "changes" | "history" | "stash" | "scripts";

interface NavItem {
  id: NavView;
  label: string;
  icon: React.ReactNode;
  /** 是否已实现；未实现的给出提示。 */
  ready: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { id: "files", label: "文件目录", icon: <FolderTree size={18} strokeWidth={1.75} />, ready: true },
  { id: "search", label: "搜索 (Ctrl+Shift+F)", icon: <Search size={18} strokeWidth={1.75} />, ready: true },
  { id: "changes", label: "工作区", icon: <FileDiff size={18} strokeWidth={1.75} />, ready: true },
  { id: "history", label: "提交历史", icon: <History size={18} strokeWidth={1.75} />, ready: true },
  { id: "stash", label: "Stash", icon: <Archive size={18} strokeWidth={1.75} />, ready: true },
  { id: "scripts", label: "脚本", icon: <Play size={18} strokeWidth={1.75} />, ready: true },
];

export default function App() {
  // 主题偏好是应用级外观：启动时读取并同步根节点，同时监听系统外观变化。
  useResolvedTheme();
  useEffect(() => {
    // 仅阻止 WebView 默认菜单，不拦截事件传播，保留各区域的自定义菜单。
    const preventDefaultContextMenu = (event: MouseEvent) => event.preventDefault();
    window.addEventListener("contextmenu", preventDefaultContextMenu);
    return () => window.removeEventListener("contextmenu", preventDefaultContextMenu);
  }, []);

  const registryRef = useRef<CommandRegistry | null>(null);
  if (!registryRef.current) registryRef.current = new CommandRegistry();
  const registry = registryRef.current;

  // ---------------- 仓库与变更状态 ----------------
  const startup = useStartupRestore();
  const [activeWorkspacePath, setActiveWorkspacePath] = useState<string | null>(null);
  const activePathRef = useRef<string | null>(null);
  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceInfo | null>(null);
  const [status, setRepoStatus] = useState<RepoStatus | null>(null);
  const api = useMemo(() => createApi(activeWorkspacePath), [activeWorkspacePath]);
  const [workspaces, setSessionWorkspaces] = useState<WorkspaceSummary[]>(() => startup.session.paths.map(path => {
    const meta = startup.session.labels.find(item => sameWorkspace(item.path, path));
    return { ...meta, ...pendingWorkspace(path), name: meta?.name ?? pendingWorkspace(path).name };
  }));
  const workspacesRef = useRef(workspaces);
  const replaceWorkspaceLabels = useCallback((list: WorkspaceSummary[]) => {
    workspacesRef.current = list; setSessionWorkspaces(list);
  }, []);
  const setWorkspaces = useCallback((loaded: WorkspaceSummary[]) => {
    replaceWorkspaceLabels(mergeWorkspaceLabels(workspacesRef.current, loaded, activePathRef.current));
  }, [replaceWorkspaceLabels]);
  const setStatus = useCallback((next: RepoStatus | null) => {
    setRepoStatus(next);
    activePathRef.current = next?.workdir ?? null;
    setActiveWorkspacePath(next?.workdir ?? null);
    if (!next) setWorkspaceInfo(null);
    if (next) {
      const old = workspacesRef.current.find(item => sameWorkspace(item.path, next.workdir)) ?? pendingWorkspace(next.workdir);
      setWorkspaces([{ ...old, branch: next.branch, detached: next.detached, has_changes: next.staged.length + next.unstaged.length + next.untracked.length > 0, restore_state: "ready" }]);
    }
  }, [setWorkspaces]);
  const activationRequest = useRef(0);
  const workspaceCacheRef = useRef<Map<string, WorkspaceViewCache>>(new Map());
  const [catalog, setCatalog] = useState<CatalogItemSummary[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [reposDropdownOpen, setReposDropdownOpen] = useState(false);
  const reposDropdownOpenRef = useRef(false);
  reposDropdownOpenRef.current = reposDropdownOpen;
  const reposDropdownRef = useRef<HTMLDivElement>(null);
  const [tabRenameModal, setTabRenameModal] = useState<{
    path: string;
    alias: string;
    originalName: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const [noVerify, setNoVerify] = useState(false);
  const noVerifyRef = useRef(false);
  noVerifyRef.current = noVerify;
  // 通知栈：进度 + 动作按钮，替代原来只能显示一句话的 toast。
  const { notifications, notify, showToast, dismiss: dismissNotification } = useNotifications();
  const [gitOutputOpen, setGitOutputOpen] = useState(false);
  // 自动更新：检查 / 下载 / 安装状态机 + 关于弹窗开关
  const updater = useUpdater();
  const [updaterOpen, setUpdaterOpen] = useState(false);
  const [systemSettingsOpen, setSystemSettingsOpen] = useState(false);
  // 界面缩放（Ctrl+= / Ctrl+- / Ctrl+0）
  const {
    zoom: zoomLevel,
    zoomIn,
    zoomOut,
    reset: resetZoom,
  } = useZoom();
  const [explorerRefreshNonce, setExplorerRefreshNonce] = useState(0);
  const [explorerSearchFocusNonce, setExplorerSearchFocusNonce] = useState(0);
  const clearExplorerSearchFocus = useCallback(() => setExplorerSearchFocusNonce(0), []);
  // 原生拖放事件需要一个状态承载，才能触发资源面板重新计算落点。
  const [externalDrop, setExternalDrop] = useState<ExternalDropEvent | null>(null);
  const explorerActionsRef = useRef<ExplorerActions | null>(null);
  const tabPairReqRef = useRef<Map<string, number>>(new Map());

  // ---------------- 导航 ----------------
  const [nav, setNav] = useState<NavView>("files");
  const [fileHistory, setFileHistory] = useState<{ path: string; workspace: string } | null>(null);
  const fileHistoryWorkspace = useRef<string | null>(null);
  useEffect(() => {
    if (fileHistoryWorkspace.current !== (status?.workdir ?? null)) {
      fileHistoryWorkspace.current = status?.workdir ?? null;
      setFileHistory(null);
    }
  }, [status?.workdir]);
  const openFileHistory = useCallback((path: string) => {
    if (!status?.workdir) return;
    setNav("files");
    setFileHistory({ path, workspace: status.workdir });
  }, [status?.workdir]);

  // ---------------- 提交历史 ----------------
  const [commits, setCommits] = useState<HistoryCommit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [snapshotOid, setSnapshotOid] = useState<string | null>(null);
  const snapshotTrees = useRef(new Map<string, SnapshotTreeState>());
  /** 正在审查的提交 oid；非空表示侧栏展示提交详情与变更树。 */
  const [reviewingOid, setReviewingOid] = useState<string | null>(null);
  const graphScrollTopRef = useRef<number>(0);
  const [historyBranchScope, setHistoryBranchScope] = useState<string>("HEAD");
  const [historyFilterQuery, setHistoryFilterQuery] = useState("");
  const [appliedHistoryQuery, setAppliedHistoryQuery] = useState("");
  const appliedHistoryQueryRef = useRef("");
  const historyDebounceRef = useRef<number | null>(null);
  const historyReqSeqRef = useRef(0);
  const [historyScopeOpen, setHistoryScopeOpen] = useState(false);
  const [historyScopeQuery, setHistoryScopeQuery] = useState("");
  const historyScopeRef = useRef<HTMLDivElement>(null);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);

  // ---------------- diff 查看 ----------------
  const [workdirPair, setWorkdirPair] = useState<FilePair | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileActionPicker, setFileActionPicker] = useState<FileAction | null>(null);
  const [currentHunk, setCurrentHunk] = useState<(GitHunkTarget & { tabId: string }) | null>(null);
  const [workdirSelection, setWorkdirSelection] = useState<{
    path: string;
    area: StageArea;
  } | null>(null);
  const [conflictWorkspaceOpen, setConflictWorkspaceOpen] = useState(false);
  const conflictCloseGuard = useRef<() => Promise<boolean>>(async () => true);
  const conflictLoadedFor = useRef<string | null>(null);
  const [conflictWorkspacePath, setConflictWorkspacePath] = useState<string | undefined>();
  const [conflictMergeData, setConflictMergeData] = useState<ConflictMergeData[]>([]);
  const [conflictMergeLoading, setConflictMergeLoading] = useState(false);
  const [conflictMergeError, setConflictMergeError] = useState<string | null>(null);
  const conflictRequest = useRef(0);
  const commitDetailRequest = useRef(0);
  const stashDetailRequest = useRef(0);
  const statusRequest = useRef(0);

  // ---------------- 文件目录预览 & 全局搜索 ----------------
  const [selectedPreviewFile, setSelectedPreviewFile] = useState<string | null>(null);
  const [globalSearchState, setGlobalSearchState] = useState<GlobalSearchState>(() =>
    createDefaultGlobalSearchState(),
  );
  const [globalSearchFocusNonce, setGlobalSearchFocusNonce] = useState(0);
  const previewJumpSeqRef = useRef(0);

  // ---------------- 全局多标签页系统 (VS Code 风格) ----------------
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const documentsVersion = useSyncExternalStore(subscribeDocuments, documentRevision);
  const tabDocuments = useRef({ tabs, workspace: status?.workdir ?? null });
  tabDocuments.current = { tabs, workspace: status?.workdir ?? null };
  useEffect(() => {
    const keys = new Set<string>();
    const add = (workspace: string, items: EditorTab[]) => {
      for (const tab of items) if (tab.kind === "preview" || tab.kind === "workdir-diff" && tab.workdirArea !== "staged") keys.add(documentKey(workspace, tab.path));
    };
    for (const [workspace, cached] of workspaceCacheRef.current) if (!sameWorkspace(workspace, status?.workdir ?? "")) add(workspace, cached.tabs ?? []);
    if (status?.workdir) add(status.workdir, tabs);
    setDocumentReferences(keys);
  }, [tabs, status?.workdir, workspaces]);
  const guardClosingTabs = useCallback(async (ids: string[]) => {
    const {tabs: current, workspace} = tabDocuments.current;
    if (!workspace) return true;
    const editable = (tab: EditorTab) => tab.kind === "preview" || (tab.kind === "workdir-diff" && tab.workdirArea !== "staged");
    const remaining = new Set(current.filter(tab => !ids.includes(tab.id) && editable(tab)).map(tab => documentKey(workspace, tab.path)));
    const closing = new Set(current.filter(tab => ids.includes(tab.id) && editable(tab)).map(tab => documentKey(workspace, tab.path)));
    try { return await guardDocuments(dirtyDocuments(workspace).filter(doc => closing.has(doc.key) && !remaining.has(doc.key))); }
    catch (cause) { showToast("error", String(cause)); return false; }
  }, [showToast]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  // 临时文件另存流程：一次只展示一个位置选择框，Save All 等批量请求按队列依次确认。
  const [saveAsRequest, setSaveAsRequest] = useState<UntitledSaveRequest | null>(null);
  const activeSaveAsRef = useRef<UntitledSaveRequest | null>(null);
  const saveAsQueueRef = useRef<UntitledSaveRequest[]>([]);
  /** 临时标签另存后 ID 变化；关闭流程在保存守卫返回后据此找到已经迁移的标签。 */
  const migratedTabIdsRef = useRef(new Map<string, string>());
  const [tabPairs, setTabPairs] = useState<Record<string, FilePair>>({});
  const [tabLoadingMap, setTabLoadingMap] = useState<Record<string, boolean>>({});
  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? null,
    [tabs, activeTabId],
  );
  // 脚本/历史/Stash 会清空 activeTabId 并隐藏文件内容。文件目录视图单独记住
  // 最后激活的标签，切回来时若没有有效活动标签就恢复它（仅限 files 视图）。
  const lastFileTabIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (nav === "files" && activeTab) lastFileTabIdRef.current = activeTab.id;
  }, [nav, activeTab]);
  useEffect(() => {
    if (nav !== "files" || activeTab) return;
    const lastId = lastFileTabIdRef.current;
    if (lastId && tabs.some((tab) => tab.id === lastId)) setActiveTabId(lastId);
  }, [nav, activeTab, tabs]);
  const snapshot = useMemo(() => {
    if (!status?.workdir || !snapshotOid || detail?.oid !== snapshotOid) return null;
    const key = JSON.stringify([status.workdir, snapshotOid]);
    let state = snapshotTrees.current.get(key);
    if (!state) {
      state = { directories: new Map(), expanded: new Set() };
      snapshotTrees.current.set(key, state);
    }
    return { workdir: status.workdir, state };
  }, [status?.workdir, snapshotOid, detail?.oid]);

  // ---------------- 扩展能力状态 ----------------
  const [selectedStash, setSelectedStash] = useState<StashInfo | null>(null);
  const [stashDetail, setStashDetail] = useState<CommitDetail | null>(null);
  const [stashDetailLoading, setStashDetailLoading] = useState(false);
  const [stashDetailError, setStashDetailError] = useState<string | null>(null);
  const [selectedStashFile, setSelectedStashFile] = useState<string | null>(null);
  const [branchingStash, setBranchingStash] = useState<StashInfo | null>(null);
  const [stashBranchInput, setStashBranchInput] = useState("");
  const [deletingStashModal, setDeletingStashModal] = useState<StashInfo | null>(null);
  const [creatingTagModal, setCreatingTagModal] = useState<{
    open: boolean;
    targetOid?: string;
  }>({ open: false });
  const [newTagName, setNewTagName] = useState("");
  const [newTagMessage, setNewTagMessage] = useState("");
  const [newTagTargetOid, setNewTagTargetOid] = useState("");
  const [newTagPushRemote, setNewTagPushRemote] = useState(false);
  const [newTagForce, setNewTagForce] = useState(false);
  const [deletingTagModal, setDeletingTagModal] = useState<TagInfo | null>(null);
  const [deleteTagRemote, setDeleteTagRemote] = useState(false);
  const [branchingTagModal, setBranchingTagModal] = useState<TagInfo | null>(null);
  const [branchFromTagInput, setBranchFromTagInput] = useState("");
  const [branchQuickPickOpen, setBranchQuickPickOpen] = useState(false);
  const [worktreeDialog, setWorktreeDialog] = useState<{ workspace: string; client: RepositoryApi } | null>(null);
  const [mergeDialog, setMergeDialog] = useState<{ workspace: string; client: RepositoryApi; targetBranch: string; sourceRef?: string } | null>(null);
  const [branchQuickPickMode, setBranchQuickPickMode] = useState<BranchActionMode>("manage");
  const [remoteDialog, setRemoteDialog] = useState<{ workspace: string; client: RepositoryApi; action: RemoteAction; targetBranch: string } | null>(null);
  // QuickPick 请求栈：多远端选择、选择文件、选择 Stash、新建标签都复用同一个选择器。
  const [picker, setPicker] = useState<(PickRequest & { resolve: (value: string | null) => void }) | null>(null);
  const requestPick = useCallback(
    (request: PickRequest) =>
      new Promise<string | null>((resolve) => setPicker({ ...request, resolve })),
    [],
  );
  const finishPick = useCallback(
    (value: string | null) => {
      setPicker((current) => {
        current?.resolve(value);
        return null;
      });
    },
    [],
  );
  const pickRemote = useCallback(
    (names: string[]) =>
      requestPick({
        title: "选择远端",
        placeholder: "输入以筛选远端…",
        items: names.map((name) => ({ id: name, label: name })),
      }),
    [requestPick],
  );
  // 远端动作层在组件靠后的位置创建（依赖冲突工作区等回调），命令面板通过 ref 调用。
  const remoteActionsRef = useRef<RemoteActionApi | null>(null);

  // ---------------- 项目可执行脚本与并发控制台 ----------------

  // ---------------- 其他 ----------------
  const [paletteOpen, setPaletteOpen] = useState(false);
  const busyRef = useRef(false);
  const refreshLoaders = useRef<Record<RefreshDomain, () => Promise<unknown>> | null>(null);
  const refreshError = useRef((error: unknown) => { void error; });
  const refreshCounts = useMemo(() => createRefreshCounters(), []);
  const refreshScheduler = useMemo(() => createRefreshScheduler<RefreshDomain, Record<RefreshDomain, () => Promise<unknown>>>({
    status: () => refreshLoaders.current!.status(),
    history: () => refreshLoaders.current!.history(),
    branches: () => refreshLoaders.current!.branches(),
    stashes: () => refreshLoaders.current!.stashes(),
    tags: () => refreshLoaders.current!.tags(),
  }, {
    onError: (_domain, error) => refreshError.current(error),
    onLoaded: domain => refreshCounts.hit(domain),
  }), []);

  const repoPath = activeWorkspacePath;
  // 退出时可能要为非当前工作区的临时草稿另存；位置选择框需展示/读取该草稿自己的工作区。
  const saveAsWorkspace = saveAsRequest?.doc.workspace ?? null;
  const saveAsApi = useMemo(
    () => saveAsWorkspace
      ? (repoPath && sameWorkspace(saveAsWorkspace, repoPath) ? api : createApi(saveAsWorkspace))
      : null,
    [saveAsWorkspace, repoPath, api],
  );
  const operationRunning = useSyncExternalStore(
    subscribeGitOperations, () => isGitOperationRunning(repoPath),
  );
  const hasChanges = useMemo(
    () =>
      !!status &&
      status.staged.length + status.unstaged.length + status.untracked.length > 0,
    [status],
  );

  const handleError = useCallback(
    (e: unknown) => {
      if (isCancelledAction(e)) return;
      let msg =
        e instanceof GitHunkError
          ? e.message
          : e instanceof Error
            ? e.message
            : String(e);
      msg = msg.replace(/^(state error:\s*|git error:\s*)/i, "");

      // 智能识别高频 Git 异常，并转换为精准的中文说明与操作指引
      if (/you need to resolve your current index first/i.test(msg) || /needs merge/i.test(msg)) {
        msg = "切换分支失败：当前工作区存在未解决的代码冲突（如合并、储藏还原或变基留下的冲突文件）。请先在“变更”面板中解决冲突并暂存（或放弃修改），再切换分支。";
      } else if (/local changes to the following files would be overwritten/i.test(msg)) {
        msg = "切换分支失败：当前未提交的本地修改与目标分支存在文件冲突。请先提交（Commit）或储藏（Stash）当前修改后再切换。";
      } else if (/already exists/i.test(msg)) {
        msg = `操作失败：同名的分支或标签已经存在 (${msg})`;
      } else if (/not a valid object name/i.test(msg)) {
        msg = `操作失败：指定的目标提交或引用对象不存在 (${msg})`;
      } else if (/no merge in progress/i.test(msg)) {
        msg = "当前并没有正在进行的合并操作 (No merge in progress)";
      } else if (/no rebase in progress/i.test(msg)) {
        msg = "当前并没有正在进行的变基操作 (No rebase in progress)";
      } else if (/no cherry-pick or revert in progress/i.test(msg)) {
        msg = "当前并没有正在进行的拣选或还原操作";
      }

      showToast("error", msg);
    },
    [showToast],
  );

  const { ensureBranches, ensureStashes, ensureTags, ensureScripts, invalidateLists, branches, setBranches, branchesLoading, loadBranches, stashes, setStashes, stashesLoading, stashesLoaded, loadStashes, tags, setTags, tagsLoading, loadTags, scriptGroups, setScriptGroups, scriptsLoading, loadScripts } = useRepositoryLists(api, handleError);
  const onRunStarted = useCallback(() => { if (nav === "scripts") setActiveTabId(null); }, [nav]);
  const { runsForWorkspace, activeRunForWorkspace, setActiveRunForWorkspace, handleRunScript, handleStopRun, handleRestartScript, handleClearScriptLogs, handleCloseScriptRunTab } = useScriptRuns(api, handleError, onRunStarted);
  const terminals = useTerminals(api, repoPath, handleError);
  const workspaceScriptRuns = runsForWorkspace(repoPath);
  const activeRunId = activeRunForWorkspace(repoPath);
  useEffect(() => {
    if (activeRunId) terminals.selectScriptRun();
  }, [activeRunId, terminals.selectScriptRun]);

  // ---------------- 数据加载 ----------------

  const loadHistory = useCallback(
    async (
      skip: number,
      append: boolean,
      scopeOverride?: string,
      queryOverride?: string,
    ) => {
      const scope = scopeOverride ?? historyBranchScope;
      const queryText = (queryOverride ?? appliedHistoryQueryRef.current).trim();
      const reqSeq = ++historyReqSeqRef.current;
      setHistoryLoading(true);
      try {
        const page = await api.history(
          PAGE_SIZE,
          skip,
          scope,
          queryText || null,
        );
        if (reqSeq !== historyReqSeqRef.current) {
          return null;
        }
        setCommits((prev) => (append ? [...prev, ...page.commits] : page.commits));
        setHasMore(page.has_more);
        return page;
      } catch (e) {
        if (reqSeq !== historyReqSeqRef.current) {
          return null;
        }
        handleError(e);
        return null;
      } finally {
        if (reqSeq === historyReqSeqRef.current) {
          setHistoryLoading(false);
        }
      }
    },
    [api, handleError, historyBranchScope],
  );

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const list = await api.catalogList();
      setCatalog(list);
      const warning = await api.takeCatalogWarning();
      if (warning) showToast("error", warning);
      return list;
    } catch (e) {
      handleError(e);
      return [];
    } finally {
      setCatalogLoading(false);
    }
  }, [api, handleError]);

  const putBoundedTabPair = useCallback(
    (key: string, pair: FilePair, currentTabs: EditorTab[]) => {
      const MAX_TAB_PAIR_CACHE = 24;
      setTabPairs((prev) => {
        const next: Record<string, FilePair> = {};
        const openIds = new Set(currentTabs.map((t) => t.id));
        const keys = Object.keys(prev).filter((k) => k !== key);
        const keptOpen = keys.filter((k) => openIds.has(k));
        const keptClosed = keys.filter((k) => !openIds.has(k));
        const allowedClosed = Math.max(0, MAX_TAB_PAIR_CACHE - 1 - keptOpen.length);
        for (const k of keptOpen) {
          next[k] = prev[k];
        }
        for (const k of allowedClosed > 0 ? keptClosed.slice(-allowedClosed) : []) {
          next[k] = prev[k];
        }
        next[key] = pair;
        return next;
      });
    },
    [],
  );

  const refresh = useCallback(async () => {
    const request = ++statusRequest.current;
    setLoading(true);
    try {
      const st = await api.sharedStatus();
      if (request !== statusRequest.current) throw new ActionCancelledError();
      setStatus(st);
      void api.listWorkspaces().then(setWorkspaces).catch(() => {});
      if (reposDropdownOpenRef.current) {
        void api.catalogList().then(setCatalog).catch(() => {});
      }
      return st;
    } finally {
      if (api.isCurrent() && request === statusRequest.current) setLoading(false);
    }
  }, [api]);

  /** 命令上下文要求的 `Promise<void>` 版本。 */
  const refreshCtx = useCallback(async () => {
    await refresh();
  }, [refresh]);

  const loadFilePair = useCallback(
    async (oid: string, path: string, tabId?: string) => {
      const cacheKey = tabId ?? `commit:${oid}:${path}`;
      const reqSeq = (tabPairReqRef.current.get(cacheKey) ?? 0) + 1;
      tabPairReqRef.current.set(cacheKey, reqSeq);
      setTabLoadingMap((prev) => ({ ...prev, [cacheKey]: true }));
      setSelectedFile(path);
      try {
        const p = await api.commitFilePair(oid, path);
        if (tabPairReqRef.current.get(cacheKey) !== reqSeq) return;
        putBoundedTabPair(cacheKey, p, tabs);
      } catch (e) {
        if (!api.isCurrent()) return;
        if (tabPairReqRef.current.get(cacheKey) !== reqSeq) return;
        handleError(e);
      } finally {
        if (api.isCurrent() && tabPairReqRef.current.get(cacheKey) === reqSeq) {
          setTabLoadingMap((prev) => ({ ...prev, [cacheKey]: false }));
        }
      }
    },
    [api, handleError, putBoundedTabPair, tabs],
  );

  const loadStashFilePair = useCallback(
    async (oid: string, path: string, tabId: string) => {
      const request = (tabPairReqRef.current.get(tabId) ?? 0) + 1;
      const isCurrent = () => api.isCurrent() && tabPairReqRef.current.get(tabId) === request;
      tabPairReqRef.current.set(tabId, request);
      setTabLoadingMap((prev) => ({ ...prev, [tabId]: true }));
      try {
        const p = await api.stashFilePair(oid, path);
        if (!isCurrent()) return;
        putBoundedTabPair(tabId, p, tabs);
      } catch (e) {
        if (!isCurrent()) return;
        handleError(e);
      } finally {
        if (isCurrent()) setTabLoadingMap((prev) => ({ ...prev, [tabId]: false }));
      }
    },
    [api, handleError, putBoundedTabPair, tabs],
  );

  const loadVersionComparePair = useCallback(async (tab: EditorTab) => {
    if (!tab.commitOldOid || !tab.commitOid) return;
    const request = (tabPairReqRef.current.get(tab.id) ?? 0) + 1;
    tabPairReqRef.current.set(tab.id, request);
    setTabLoadingMap(previous => ({...previous, [tab.id]: true}));
    try {
      const pair = await api.compareFileVersions(tab.commitOldOid, tab.compareOldPath ?? tab.path, tab.commitOid, tab.path);
      if (!api.isCurrent() || tabPairReqRef.current.get(tab.id) !== request) return;
      putBoundedTabPair(tab.id, pair, tabs);
    } catch (cause) {
      if (!api.isCurrent() || tabPairReqRef.current.get(tab.id) !== request) return;
      handleError(cause);
    } finally {
      if (api.isCurrent() && tabPairReqRef.current.get(tab.id) === request) setTabLoadingMap(previous => ({...previous, [tab.id]: false}));
    }
  }, [api, handleError, putBoundedTabPair, tabs]);

  const openStashDiffTab = useCallback(
    (stash: StashInfo, path: string, fileStatus?: FileStatus) => {
      const id = `stash:${stash.oid}:${path}`;
      setTabs(previous => previous.some(tab => tab.id === id) ? previous : [...previous, {
        id, kind: "stash-diff", title: path.split("/").pop() ?? path,
        subtitle: `(储藏 · ${stash.oid.slice(0, 7)})`, path,
        stashOid: stash.oid, stashIndex: stash.index, isReadOnly: true,
        statusKind: fileStatus, statusLabel: fileStatus ? STATUS_LABEL[fileStatus] : undefined,
      }]);
      setSelectedStashFile(path);
      setActiveTabId(id);
      if (!tabPairs[id] && !tabLoadingMap[id]) void loadStashFilePair(stash.oid, path, id);
    },
    [loadStashFilePair, tabPairs, tabLoadingMap],
  );

  const loadStashDetail = useCallback(
    async (s: StashInfo, openFirstFile = true) => {
      const request = ++stashDetailRequest.current;
      setSelectedStash(s);
      setStashDetailLoading(true);
      setStashDetailError(null);
      setStashDetail(null);
      setSelectedStashFile(null);
      try {
        const d = await api.stashDetail(s.oid);
        if (!api.isCurrent() || request !== stashDetailRequest.current) return;
        setStashDetail(d);
        const first = d.files[0];
        if (openFirstFile && first) {
          openStashDiffTab(s, first.path, first.status);
        }
      } catch (e) {
        if (!api.isCurrent() || request !== stashDetailRequest.current) return;
        handleError(e);
        setStashDetail(null);
        setStashDetailError(e instanceof Error ? e.message : String(e));
      } finally {
        if (api.isCurrent() && request === stashDetailRequest.current) setStashDetailLoading(false);
      }
    },
    [api, handleError, openStashDiffTab],
  );

  const openWorkdirDiff = useCallback(
    async (path: string, area: StageArea, tabId?: string) => {
      const cacheKey = tabId ?? `workdir:${area}:${path}`;
      const reqSeq = (tabPairReqRef.current.get(cacheKey) ?? 0) + 1;
      tabPairReqRef.current.set(cacheKey, reqSeq);
      setDiffLoading(true);
      setTabLoadingMap((prev) => ({ ...prev, [cacheKey]: true }));
      setWorkdirSelection({ path, area });
      setSelectedFile(path);
      try {
        const p = await api.workdirFilePair(path, area);
        if (tabPairReqRef.current.get(cacheKey) !== reqSeq) return;
        setWorkdirPair(p);
        putBoundedTabPair(cacheKey, p, tabs);
      } catch (e) {
        if (!api.isCurrent()) return;
        if (tabPairReqRef.current.get(cacheKey) !== reqSeq) return;
        handleError(e);
        setWorkdirPair(null);
      } finally {
        if (api.isCurrent() && tabPairReqRef.current.get(cacheKey) === reqSeq) {
          setDiffLoading(false);
          setTabLoadingMap((prev) => ({ ...prev, [cacheKey]: false }));
        }
      }
    },
    [api, handleError, putBoundedTabPair, tabs],
  );

  // ---------------- 全局多标签页动作 ----------------

  const openPreviewTab = useCallback(
    (
      path: string,
      options?: {
        targetLine?: number;
        targetColumn?: number;
        searchHighlight?: SearchHighlightSpec;
      },
    ) => {
      const id = `preview:${path}`;
      const filename = path.split("/").pop() ?? path;
      const fileStatus = getWorkdirFileStatus(status, path);
      const statusLabel = fileStatus ? STATUS_LABEL[fileStatus] : undefined;
      const hasJump = options?.targetLine !== undefined;
      const nextJumpNonce = hasJump ? ++previewJumpSeqRef.current : undefined;
      setTabs((prev) => {
        const existing = prev.find((t) => t.id === id);
        if (existing) {
          if (
            !hasJump &&
            existing.statusKind === fileStatus &&
            existing.statusLabel === statusLabel &&
            !existing.targetLine &&
            !existing.searchHighlight
          ) {
            return prev;
          }
          return prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  statusKind: fileStatus,
                  statusLabel,
                  targetLine: hasJump ? options?.targetLine : undefined,
                  targetColumn: hasJump ? options?.targetColumn : undefined,
                  jumpNonce: hasJump ? nextJumpNonce : undefined,
                  searchHighlight: hasJump ? options?.searchHighlight : undefined,
                }
              : t,
          );
        }
        return [
          ...prev,
          {
            id,
            kind: "preview",
            title: filename,
            path,
            isReadOnly: true,
            statusKind: fileStatus,
            statusLabel,
            targetLine: options?.targetLine,
            targetColumn: options?.targetColumn,
            jumpNonce: nextJumpNonce,
            searchHighlight: options?.searchHighlight,
          },
        ];
      });
      setActiveTabId(id);
      setSelectedPreviewFile(path);
    },
    [status],
  );

  const openWorkdirDiffTab = useCallback(
    (path: string, area: StageArea, fileStatus?: FileStatus) => {
      const id = `workdir:${area}:${path}`;
      const filename = path.split("/").pop() ?? path;
      const subtitle =
        area === "staged"
          ? "(暂存区)"
          : area === "unstaged"
            ? "(工作区)"
            : "(未跟踪)";
      const resolvedStatus = fileStatus ?? getWorkdirFileStatus(status, path);
      const statusLabel = resolvedStatus ? STATUS_LABEL[resolvedStatus] : undefined;

      setTabs((prev) => {
        if (prev.some((t) => t.id === id)) return prev;
        return [
          ...prev,
          {
            id,
            kind: "workdir-diff",
            title: filename,
            subtitle,
            path,
            workdirArea: area,
            statusKind: resolvedStatus,
            statusLabel,
          },
        ];
      });
      setActiveTabId(id);
      void openWorkdirDiff(path, area, id);
    },
    [openWorkdirDiff, status],
  );

  const openCommitDiffTab = useCallback(
    (oid: string, path: string, status?: FileStatus, parentOid?: string) => {
      const id = `commit:${oid}:${path}`;
      const filename = path.split("/").pop() ?? path;
      const shortOid = oid.slice(0, 7);
      const shortParent = parentOid ? parentOid.slice(0, 7) : null;
      let subtitle = "";
      if (status === "added") {
        subtitle = `(在 ${shortOid} 中添加)`;
      } else if (status === "deleted") {
        subtitle = `(在 ${shortOid} 中删除)`;
      } else if (shortParent) {
        subtitle = `(${shortParent} ↔ ${shortOid})`;
      } else {
        subtitle = `(${shortOid})`;
      }

      setTabs((prev) => {
        if (prev.some((t) => t.id === id)) return prev;
        return [
          ...prev,
          {
            id,
            kind: "commit-diff",
            title: filename,
            subtitle,
            path,
            commitOid: oid,
            commitOldOid: parentOid,
            isReadOnly: true,
            statusKind: status,
            statusLabel: status ? STATUS_LABEL[status] : undefined,
          },
        ];
      });
      setActiveTabId(id);
      void loadFilePair(oid, path, id);
    },
    [loadFilePair],
  );

  const openCommitPreviewTab = useCallback((oid: string, path: string) => {
    const id = `commit-preview:${oid}:${path}`;
    setTabs(previous => previous.some(tab => tab.id === id) ? previous : [...previous, {
      id, kind: "commit-preview", title: path.split("/").pop() ?? path,
      subtitle: `(项目快照 · ${oid.slice(0, 7)})`, path, commitOid: oid, isReadOnly: true,
    }]);
    setActiveTabId(id);
  }, []);

  const openFileVersionCompareTab = useCallback((older: {commit: HistoryCommit; path: string}, newer: {commit: HistoryCommit; path: string}) => {
    const id = `file-versions:${older.commit.oid}:${newer.commit.oid}:${older.path}:${newer.path}`;
    setTabs(previous => previous.some(tab => tab.id === id) ? previous : [...previous, {
      id, kind: "commit-version-diff", title: newer.path.split("/").pop() ?? newer.path,
      subtitle: `(${older.commit.short_oid} ↔ ${newer.commit.short_oid})`, path: newer.path,
      commitOid: newer.commit.oid, commitOldOid: older.commit.oid, compareOldPath: older.path, isReadOnly: true,
    }]);
    setActiveTabId(id);
  }, []);

  const loadCommitDetail = useCallback(
    async (oid: string, openFirstTab = false) => {
      const request = ++commitDetailRequest.current;
      setSnapshotOid(current => current === oid ? current : null);
      setDetailLoading(true);
      setDetail(previous => previous?.oid === oid ? previous : null);
      setSelectedOid(oid);
      setReviewingOid(oid);
      setSelectedFile(null);
      setWorkdirPair(null);
      try {
        const d = await api.commitDetail(oid);
        if (!api.isCurrent() || request !== commitDetailRequest.current) return;
        setDetail(d);
        const first = d.files[0];
        if (openFirstTab && first) {
          openCommitDiffTab(oid, first.path, first.status, d.parents?.[0]);
        }
      } catch (e) {
        if (!api.isCurrent() || request !== commitDetailRequest.current) return;
        handleError(e);
        setDetail(null);
      } finally {
        if (api.isCurrent() && request === commitDetailRequest.current) setDetailLoading(false);
      }
    },
    [api, handleError, openCommitDiffTab],
  );
  const openBlameCommit = useCallback((oid: string) => {
    setFileHistory(null);
    setNav("history");
    setActiveTabId(null);
    void loadCommitDetail(oid, false);
  }, [loadCommitDetail]);

  // 打开或切换仓库加载提交历史后，默认选中第一条提交展示详情
  useEffect(() => {
    if (!status || commits.length === 0) return;
    if (!reviewingOid) {
      void loadCommitDetail(commits[0].oid, false);
    }
  }, [status?.workdir, commits, reviewingOid, loadCommitDetail]);

  const closeTab = useCallback(async (id: string, returnToHistory = false) => {
    if (!await guardClosingTabs([id])) return;
    // “保存后关闭”期间临时标签可能已迁移为真实文件标签，关闭动作必须作用到新 ID。
    const resolvedId = migratedTabIdsRef.current.get(id) ?? id;
    migratedTabIdsRef.current.delete(id);
    if (resolvedId === "conflict-workspace" && !await conflictCloseGuard.current()) return;
    if (resolvedId === "conflict-workspace") setConflictWorkspaceOpen(false);
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === resolvedId);
      if (idx === -1) return prev;
      const next = prev.filter((t) => t.id !== resolvedId);
      setActiveTabId((currentActive) => {
        if (returnToHistory) return null;
        if (currentActive !== resolvedId) return currentActive;
        const nextActive = next[idx] || next[idx - 1] || null;
        return nextActive ? nextActive.id : null;
      });
      return next;
    });
    setTabPairs((prev) => {
      if (!(resolvedId in prev)) return prev;
      const copy = { ...prev };
      delete copy[resolvedId];
      return copy;
    });
  }, [guardClosingTabs]);

  const closeOtherTabs = useCallback(async (id: string) => {
    if (!await guardClosingTabs(tabDocuments.current.tabs.filter(tab => tab.id !== id).map(tab => tab.id))) return;
    if (id !== "conflict-workspace" && !await conflictCloseGuard.current()) return;
    if (id !== "conflict-workspace") setConflictWorkspaceOpen(false);
    setTabs((prev) => prev.filter((t) => t.id === id));
    setActiveTabId(id);
    setTabPairs((prev) => (prev[id] ? { [id]: prev[id] } : {}));
  }, [guardClosingTabs]);

  const closeTabsToRight = useCallback(async (id: string) => {
    const index = tabs.findIndex(tab => tab.id === id);
    if (!await guardClosingTabs(tabs.slice(index + 1).map(tab => tab.id))) return;
    const removesConflict = tabs.slice(index + 1).some(tab => tab.kind === "conflict-workspace");
    if (removesConflict && !await conflictCloseGuard.current()) return;
    if (removesConflict) setConflictWorkspaceOpen(false);
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      if (idx === -1) return prev;
      const next = prev.slice(0, idx + 1);
      setActiveTabId((currentActive) => {
        if (next.some((t) => t.id === currentActive)) return currentActive;
        return id;
      });
      return next;
    });
  }, [tabs, guardClosingTabs]);

  const closeAllTabs = useCallback(async () => {
    if (!await guardClosingTabs(tabDocuments.current.tabs.map(tab => tab.id))) return;
    if (!await conflictCloseGuard.current()) return;
    setConflictWorkspaceOpen(false);
    setTabs([]);
    setActiveTabId(null);
    setTabPairs({});
    setTabLoadingMap({});
  }, [guardClosingTabs]);

  // 监听激活标签切换并同步加载数据（若命中缓存则直接展示并在必要时静默刷新工作区对比）
  useEffect(() => {
    if (!activeTab) return;
    if (activeTab.kind === "preview") {
      setSelectedPreviewFile(activeTab.path);
    } else if (activeTab.kind === "workdir-diff" && activeTab.workdirArea) {
      void openWorkdirDiff(activeTab.path, activeTab.workdirArea, activeTab.id);
    } else if (activeTab.kind === "commit-diff" && activeTab.commitOid) {
      setSelectedFile(activeTab.path);
      if (!tabPairs[activeTab.id]) {
        void loadFilePair(activeTab.commitOid, activeTab.path, activeTab.id);
      }
    } else if (activeTab.kind === "stash-diff" && activeTab.stashOid) {
      if (!tabPairs[activeTab.id] && !tabLoadingMap[activeTab.id]) {
        void loadStashFilePair(activeTab.stashOid, activeTab.path, activeTab.id);
      }
    } else if (activeTab.kind === "commit-version-diff" && activeTab.commitOldOid && activeTab.commitOid) {
      if (!tabPairs[activeTab.id] && !tabLoadingMap[activeTab.id]) void loadVersionComparePair(activeTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // ---------------- 多工作区管理与状态隔离 ----------------

  const saveCurrentWorkspaceState = useCallback(() => {
    if (!status?.workdir) return;
    workspaceCacheRef.current.set(status.workdir, {
      nav,
      commitMessage,
      selectedOid,
      reviewingOid,
      selectedFile,
      workdirSelection,
      selectedPreviewFile,
      tabs,
      activeTabId,
      lastFileTabId: lastFileTabIdRef.current,
      graphScrollTop: graphScrollTopRef.current,
      historyBranchScope,
      historyFilterQuery: appliedHistoryQueryRef.current,
      globalSearchState,
    });
  }, [
    status?.workdir,
    nav,
    commitMessage,
    selectedOid,
    reviewingOid,
    selectedFile,
    workdirSelection,
    selectedPreviewFile,
    tabs,
    activeTabId,
    historyBranchScope,
    globalSearchState,
  ]);

  const restoreWorkspaceState = useCallback(
    (targetPath: string): { scope: string; query: string } => {
      conflictRequest.current++;
      setSnapshotOid(null);
      commitDetailRequest.current++;
      stashDetailRequest.current++;
      statusRequest.current++;
      setStashDetailError(null);
      setConflictWorkspaceOpen(false);
      conflictCloseGuard.current = async () => true;
      conflictLoadedFor.current = null;
      setConflictWorkspacePath(undefined);
      setNoVerify(false);
      setConflictMergeData([]);
      setConflictMergeError(null);
      setConflictMergeLoading(false);
      if (historyDebounceRef.current !== null) {
        window.clearTimeout(historyDebounceRef.current);
        historyDebounceRef.current = null;
      }
      historyReqSeqRef.current += 1;
      void api.cancelHistorySearch().catch(() => {});
      setTabPairs({});
      setTabLoadingMap({});
      setBranches([]);
      setStashes([]);
      setSelectedStash(null);
      setStashDetail(null);
      setStashDetailLoading(false);
      setSelectedStashFile(null);
      setTags([]);
      setScriptGroups([]);
      setCommits([]);
      setHistoryScopeOpen(false);
      setHistoryScopeQuery("");
      setTagManagerOpen(false);
      const cached = workspaceCacheRef.current.get(targetPath);
      if (cached) {
        const safeNav: NavView =
          cached.nav === "history" ||
          cached.nav === "changes" ||
          cached.nav === "files" ||
          cached.nav === "search" ||
          cached.nav === "stash" ||
          cached.nav === "scripts"
            ? cached.nav
            : "files";
        const restoredScope = cached.historyBranchScope ?? "HEAD";
        const restoredQuery = (cached.historyFilterQuery ?? "").trim();
        setNav(safeNav);
        setCommitMessage(cached.commitMessage);
        setSelectedOid(cached.selectedOid);
        setReviewingOid(cached.reviewingOid);
        setSelectedFile(cached.selectedFile);
        setWorkdirSelection(cached.workdirSelection);
        setSelectedPreviewFile(cached.selectedPreviewFile ?? null);
        setTabs(cached.tabs || []);
        setConflictWorkspaceOpen(cached.tabs?.some(tab => tab.kind === "conflict-workspace") ?? false);
        setActiveTabId(cached.activeTabId || null);
        lastFileTabIdRef.current = cached.lastFileTabId ?? null;
        graphScrollTopRef.current = cached.graphScrollTop ?? 0;
        setHistoryBranchScope(restoredScope);
        setHistoryFilterQuery(restoredQuery);
        setAppliedHistoryQuery(restoredQuery);
        appliedHistoryQueryRef.current = restoredQuery;
        setGlobalSearchState(
          cached.globalSearchState ?? createDefaultGlobalSearchState(),
        );
        setWorkdirPair(null);
        setDetail(null);
        return { scope: restoredScope, query: restoredQuery };
      } else {
        setNav("files");
        setCommitMessage("");
        setSelectedOid(null);
        setReviewingOid(null);
        setSelectedFile(null);
        setSelectedPreviewFile(null);
        setWorkdirSelection(null);
        setWorkdirPair(null);
        setDetail(null);
        setTabs([]);
        setActiveTabId(null);
        lastFileTabIdRef.current = null;
        graphScrollTopRef.current = 0;
        setHistoryBranchScope("HEAD");
        setHistoryFilterQuery("");
        setAppliedHistoryQuery("");
        appliedHistoryQueryRef.current = "";
        setGlobalSearchState(createDefaultGlobalSearchState());
        return { scope: "HEAD", query: "" };
      }
    },
    [api, loadCommitDetail],
  );

  const persistWorkspaces = useCallback(
    (list: WorkspaceSummary[], active: string | null) => {
      try {
        localStorage.setItem(
          RECENT_WORKSPACES_KEY,
          JSON.stringify(list.map((w) => w.path)),
        );
        localStorage.setItem(SESSION_LABELS, JSON.stringify(list.map(({ path, name, alias, group, original_name, project_name }) => ({ path, name, alias, group, original_name, project_name }))));
        if (active) {
          localStorage.setItem(ACTIVE_WORKSPACE_KEY, active);
          localStorage.setItem(RECENT_REPO_KEY, active);
        } else {
          localStorage.removeItem(ACTIVE_WORKSPACE_KEY);
        }
      } catch {
        /* ignore localStorage quota/disabled errors */
      }
    },
    [],
  );

  const adoptWorkspace = useCallback((info: WorkspaceInfo, requested: string) => {
    const current = workspacesRef.current;
    const labels = current.map(item => sameWorkspace(item.path, requested) ? { ...info.summary, restore_state: "ready" as const } : item);
    const unique = labels.filter((item, index) => labels.findIndex(other => sameWorkspace(other.path, item.path)) === index);
    activePathRef.current = info.workdir;
    replaceWorkspaceLabels(mergeWorkspaceLabels(unique, [info.summary], info.workdir));
    setActiveWorkspacePath(info.workdir);
    setWorkspaceInfo(info);
    setRepoStatus(null);
    restoreWorkspaceState(info.workdir);
    persistWorkspaces(workspacesRef.current, info.workdir);
    performance.mark("workspace-identity-ready");
  }, [replaceWorkspaceLabels, setWorkspaces, restoreWorkspaceState, persistWorkspaces]);

  const switchWorkspace = useCallback(async (path: string) => {
    if (status?.workdir && sameWorkspace(path, status.workdir)) return;
    startup.stop();
    const request = ++activationRequest.current;
    statusRequest.current++;
    saveCurrentWorkspaceState(); setLoading(true);
    const old = workspacesRef.current.find(item => sameWorkspace(item.path, path)) ?? pendingWorkspace(path);
    setWorkspaces([{ ...old, restore_state: "opening" }]);
    try {
      const info = await api.activateWorkspace(path);
      if (request === activationRequest.current) {
        adoptWorkspace(info, path);
      }
    } catch (error) {
      if (!isCancelledAction(error) && request === activationRequest.current) {
        replaceWorkspaceLabels(workspacesRef.current.map(item => sameWorkspace(item.path, path) ? { ...item, restore_state: "unavailable", restore_error: String(error) } : item));
        handleError(error);
      }
    } finally { if (request === activationRequest.current) setLoading(false); }
  }, [api, status?.workdir, startup.stop, saveCurrentWorkspaceState, setWorkspaces, adoptWorkspace, replaceWorkspaceLabels, handleError]);

  const closeWorkspace = useCallback(async (path: string) => {
    try { if (!await guardDocuments(dirtyDocuments(path))) return; } catch (cause) { handleError(cause); return; }
    const entry = workspacesRef.current.find(item => sameWorkspace(item.path, path));
    const isActive = !!activePathRef.current && sameWorkspace(path, activePathRef.current);
    const isStarting = startup.restoring && !!startup.attempting && sameWorkspace(path, startup.attempting);
    if (isActive || isStarting) { startup.stop(); activationRequest.current++; statusRequest.current++; }
    const remaining = workspacesRef.current.filter(item => !sameWorkspace(item.path, path));
    replaceWorkspaceLabels(remaining);
    workspaceCacheRef.current.delete(path);
    const preferred = activePathRef.current ?? startup.session.active;
    const keptActive = preferred && remaining.some(item => sameWorkspace(item.path, preferred)) ? preferred : remaining[0]?.path ?? null;
    persistWorkspaces(remaining, keptActive);
    if (entry?.restore_state !== "ready" && entry?.restore_state !== "opening" && !isStarting) return;
    try {
      const next = await api.closeWorkspace(path);
      if (isActive || isStarting) {
        if (next && remaining.some(item => sameWorkspace(item.path, next.workdir))) {
          restoreWorkspaceState(next.workdir); setStatus(next);
          persistWorkspaces(workspacesRef.current, next.workdir);
        } else if (remaining.length) {
          const info = await api.activateWorkspace(remaining[0].path);
          adoptWorkspace(info, remaining[0].path);
        } else {
          restoreWorkspaceState(""); setStatus(null); setLoading(false);
          persistWorkspaces([], null);
        }
      }
      setWorkspaces(await api.listWorkspaces());
      forgetWorkspace(path);
    } catch (error) { handleError(error); }
  }, [api, startup.restoring, startup.attempting, startup.stop, startup.session.active, replaceWorkspaceLabels, persistWorkspaces, restoreWorkspaceState, setStatus, adoptWorkspace, setWorkspaces, handleError]);

  const openWorkspace = useCallback(async (path: string, propagateError = false) => {
    startup.stop();
    const request = ++activationRequest.current;
    statusRequest.current++;
    saveCurrentWorkspaceState(); setLoading(true);
    try {
      const info = await api.activateWorkspace(path);
      if (request === activationRequest.current) adoptWorkspace(info, path);
    } catch (error) {
      if (propagateError) throw error;
      handleError(error);
    } finally { if (request === activationRequest.current) setLoading(false); }
  }, [api, startup.stop, saveCurrentWorkspaceState, adoptWorkspace, handleError]);

  const closeOtherWorkspaces = useCallback(async (keepPath: string) => {
    try { if (!await guardDocuments(dirtyDocuments().filter(doc => !sameWorkspace(doc.workspace, keepPath)))) return; } catch (cause) { handleError(cause); return; }
    startup.stop(); activationRequest.current++;
    const toClose = workspacesRef.current.filter(item => !sameWorkspace(item.path, keepPath));
    replaceWorkspaceLabels(workspacesRef.current.filter(item => sameWorkspace(item.path, keepPath)));
    for (const ws of toClose) {
      forgetWorkspace(ws.path);
      workspaceCacheRef.current.delete(ws.path);
      if (ws.restore_state === "ready" || ws.restore_state === "opening" || (startup.attempting && sameWorkspace(ws.path, startup.attempting))) await api.closeWorkspace(ws.path);
    }
    if (!activePathRef.current || !sameWorkspace(activePathRef.current, keepPath)) {
      const info = await api.activateWorkspace(keepPath); adoptWorkspace(info, keepPath);
    }
    setWorkspaces(await api.listWorkspaces());
    persistWorkspaces(workspacesRef.current, keepPath);
    showToast("info", "已关闭其他工作区");
  }, [api, startup.stop, startup.attempting, replaceWorkspaceLabels, adoptWorkspace, setWorkspaces, persistWorkspaces, showToast]);

  // ---------------- 仓库管理中心 CRUD 回调 ----------------

  const onRenameCatalogRepo = useCallback(
    async (path: string, alias: string | null) => {
      try {
        await api.renameCatalogRepo(path, alias);
        replaceWorkspaceLabels(workspacesRef.current.map(item => sameWorkspace(item.path, path)
          ? { ...item, alias, name: alias || item.original_name || pendingWorkspace(path).name } : item));
        persistWorkspaces(workspacesRef.current, activePathRef.current);
        await loadCatalog();
        const list = await api.listWorkspaces();
        setWorkspaces(list);
        showToast("info", "工作区别名已更新");
      } catch (e) {
        handleError(e);
      }
    },
    [api, loadCatalog, showToast, handleError],
  );

  const onRemoveCatalogRepo = useCallback(
    async (path: string, deleteDiskFiles: boolean) => {
      try {
        if (!await guardDocuments(dirtyDocuments(path))) return;
        await api.removeCatalogRepo(path, deleteDiskFiles);
        forgetWorkspace(path);
        replaceWorkspaceLabels(workspacesRef.current.filter(item => !sameWorkspace(item.path, path)));
        await loadCatalog();
        const list = await api.listWorkspaces();
        setWorkspaces(list);
        const remainingActive = activePathRef.current && workspacesRef.current.some(item => sameWorkspace(item.path, activePathRef.current!))
          ? activePathRef.current : workspacesRef.current[0]?.path ?? null;
        persistWorkspaces(workspacesRef.current, remainingActive);

        // 如果被删除的工作区是当前活跃工作区，则自动切换或清空状态
        if (activePathRef.current && sameWorkspace(path, activePathRef.current)) {
          if (remainingActive) {
            void switchWorkspace(remainingActive);
          } else {
            setStatus(null);
            setSelectedOid(null);
            setReviewingOid(null);
            setDetail(null);
            setWorkdirPair(null);
            setTabs([]);
            setActiveTabId(null);
            lastFileTabIdRef.current = null;
            setTabPairs({});
            setTabLoadingMap({});
          }
        }
        showToast(
          "info",
          deleteDiskFiles
            ? "已彻底删除工作区及硬盘物理文件"
            : "已从工作区列表中移除",
        );
      } catch (e) {
        handleError(e);
      }
    },
    [api,
      loadCatalog,
      persistWorkspaces,
      status?.workdir,
      switchWorkspace,
      showToast,
      handleError,
    ],
  );

  const onDeleteCatalogGroup = useCallback(
    async (name: string) => {
      try {
        await api.deleteCatalogGroup(name);
        await loadCatalog();
        showToast("info", `已删除分组 "${name}"`);
      } catch (e) {
        handleError(e);
      }
    },
    [api, loadCatalog, showToast, handleError],
  );

  const onImportWorktrees = useCallback(
    async (repoPath: string, targetGroup: string) => {
      try {
        const count = await api.importWorktrees(repoPath, targetGroup);
        await loadCatalog();
        showToast("info", `已成功发现并导入 ${count} 个关联工作树`);
      } catch (e) {
        handleError(e);
      }
    },
    [api, loadCatalog, showToast, handleError],
  );

  const nextWorkspace = useCallback(() => {
    if (workspaces.length <= 1) return;
    const idx = workspaces.findIndex((w) => w.path === activeWorkspacePath);
    const nextIdx = (idx + 1) % workspaces.length;
    void switchWorkspace(workspaces[nextIdx].path);
  }, [workspaces, activeWorkspacePath, switchWorkspace]);

  const prevWorkspace = useCallback(() => {
    if (workspaces.length <= 1) return;
    const idx = workspaces.findIndex((w) => w.path === activeWorkspacePath);
    const prevIdx = (idx - 1 + workspaces.length) % workspaces.length;
    void switchWorkspace(workspaces[prevIdx].path);
  }, [workspaces, activeWorkspacePath, switchWorkspace]);

  const closeCurrentWorkspace = useCallback(() => {
    if (activeWorkspacePath) {
      void closeWorkspace(activeWorkspacePath);
    }
  }, [activeWorkspacePath, closeWorkspace]);

  /** 轻量只读状态刷新：可选择是否显示 loading 遮罩（高频操作静默刷新以防掉帧） */
  const refreshStatus = useCallback(async (silent = true) => {
    const request = ++statusRequest.current;
    if (!silent) setLoading(true);
    try {
      const st = await api.sharedStatus();
      if (request !== statusRequest.current) throw new ActionCancelledError();
      setStatus(st);
      return st;
    } finally {
      if (!silent && api.isCurrent() && request === statusRequest.current) setLoading(false);
    }
  }, [api]);

  /** 当仓库 status 变化时，自动同步所有已打开只读预览标签页的 Git 修改/新增状态 (M/U/A/D) */
  useEffect(() => {
    if (!status) return;
    setTabs((prev) => {
      let changed = false;
      const next = prev.map((tab) => {
        if (tab.kind !== "preview") return tab;
        const fileStatus = getWorkdirFileStatus(status, tab.path);
        const nextLabel = fileStatus ? STATUS_LABEL[fileStatus] : undefined;
        if (tab.statusKind === fileStatus && tab.statusLabel === nextLabel) {
          return tab;
        }
        changed = true;
        return {
          ...tab,
          statusKind: fileStatus,
          statusLabel: nextLabel,
        };
      });
      return changed ? next : prev;
    });
  }, [status]);

  /** 暂存/取消暂存/丢弃专用极速局部刷新：同步更新工作区标签页状态并仅刷新必要对比 */
  const syncWorkdirTabs = useCallback(
    async (st: RepoStatus) => {
      const findEntry = (path: string, preferredArea?: StageArea) => {
        if (preferredArea === "staged") {
          const s = st.staged.find((f) => f.path === path);
          if (s) return { area: "staged" as StageArea, status: s.status };
        } else if (preferredArea === "unstaged") {
          const u = st.unstaged.find((f) => f.path === path);
          if (u) return { area: "unstaged" as StageArea, status: u.status };
        } else if (preferredArea === "untracked") {
          const ut = st.untracked.find((f) => f.path === path);
          if (ut) return { area: "untracked" as StageArea, status: ut.status };
        }
        const s = st.staged.find((f) => f.path === path);
        if (s) return { area: "staged" as StageArea, status: s.status };
        const u = st.unstaged.find((f) => f.path === path);
        if (u) return { area: "unstaged" as StageArea, status: u.status };
        const ut = st.untracked.find((f) => f.path === path);
        if (ut) return { area: "untracked" as StageArea, status: ut.status };
        return null;
      };

      const currentTabs = tabs;
      const workdirTabs = currentTabs.filter((t) => t.kind === "workdir-diff");
      if (workdirTabs.length > 0) {
        const remappedIds = new Map<string, string>();
        const updatedTabs: EditorTab[] = [];
        for (const tab of currentTabs) {
          if (tab.kind !== "workdir-diff") {
            updatedTabs.push(tab);
            continue;
          }
          const found = findEntry(tab.path, tab.workdirArea);
          if (st.workdir && getDocument(st.workdir, tab.path)?.dirty && tab.workdirArea !== "staged") {
            updatedTabs.push(tab);
            remappedIds.set(tab.id, tab.id);
            continue;
          }
          if (!found) continue;
          const newId = `workdir:${found.area}:${tab.path}`;
          if (updatedTabs.some((t) => t.id === newId)) {
            remappedIds.set(tab.id, newId);
            continue;
          }
          const subtitle =
            found.area === "staged"
              ? "(暂存区)"
              : found.area === "unstaged"
                ? "(工作区)"
                : "(未跟踪)";
          remappedIds.set(tab.id, newId);
          updatedTabs.push({
            ...tab,
            id: newId,
            workdirArea: found.area,
            subtitle,
            statusKind: found.status,
            statusLabel: STATUS_LABEL[found.status],
          });
        }
        setTabs(updatedTabs);

        const nextActiveId = activeTabId
          ? currentTabs.find((t) => t.id === activeTabId)?.kind === "workdir-diff"
            ? (remappedIds.get(activeTabId) ??
              updatedTabs[updatedTabs.length - 1]?.id ??
              null)
            : activeTabId
          : null;
        if (nextActiveId !== activeTabId) {
          setActiveTabId(nextActiveId);
        }

        const activeWorkdirTab = updatedTabs.find(
          (t) => t.id === nextActiveId && t.kind === "workdir-diff",
        );
        if (activeWorkdirTab?.workdirArea) {
          setWorkdirSelection({
            path: activeWorkdirTab.path,
            area: activeWorkdirTab.workdirArea,
          });
          try {
            const p = await api.workdirFilePair(
              activeWorkdirTab.path,
              activeWorkdirTab.workdirArea,
            );
            setWorkdirPair(p);
            setTabPairs((prev) => ({ ...prev, [activeWorkdirTab.id]: p }));
          } catch {
            setWorkdirPair(null);
          }
          return;
        }
      }

      if (workdirSelection) {
        const found = findEntry(workdirSelection.path, workdirSelection.area);
        if (!found) {
          setWorkdirSelection(null);
          setSelectedFile(null);
          setWorkdirPair(null);
        } else {
          setWorkdirSelection({ path: workdirSelection.path, area: found.area });
          try {
            const p = await api.workdirFilePair(workdirSelection.path, found.area);
            setWorkdirPair(p);
          } catch {
            setWorkdirPair(null);
          }
        }
      }
    },
    [api, tabs, activeTabId, workdirSelection],
  );

  // 写后刷新统一经过调度器：同一 tick 内的重复请求按领域合并，在途刷新会吸收
  // 期间的新失效（最多补跑一轮），避免一次操作触发多次 status/history 计算。
  refreshError.current = handleError;
  refreshLoaders.current = {
    status: async () => {
      const st = await refreshStatus(true);
      await syncWorkdirTabs(st);
      return st;
    },
    history: () => loadHistory(0, false),
    branches: () => loadBranches(),
    stashes: () => loadStashes(),
    tags: () => loadTags(),
  };

  /** 暂存/取消暂存/丢弃专用极速局部刷新：仅刷新 status 与当前文件对比，不打扰 history/branches/stashes/tags */
  const reloadAfterStaging = useCallback(
    async (_targetPath?: string) => {
      await refreshScheduler.invalidate("status");
    },
    [refreshScheduler],
  );

  /** 提交/修改提交/撤销提交后刷新：刷新 status + 当前对比 + history */
  const reloadAfterCommit = useCallback(async () => {
    const { history: page } = await refreshScheduler.invalidate("status", "history", "branches");
    const first = (page as CommitPage | null | undefined)?.commits[0];
    if (first) void loadCommitDetail(first.oid, false);
  }, [refreshScheduler, loadCommitDetail]);

  /** 分支切换/创建/重命名后刷新：刷新 status + branches + history */
  const reloadAfterBranchChange = useCallback(async () => {
    const { branches: branchList } = await refreshScheduler.invalidate("status", "branches");
    let effectiveScope = historyBranchScope;
    if (
      effectiveScope !== "HEAD" &&
      effectiveScope !== "__ALL__" &&
      !(branchList as BranchInfo[] | undefined)?.some((b) => b.name === effectiveScope)
    ) {
      effectiveScope = "HEAD";
      setHistoryBranchScope("HEAD");
    }
    const { history: page } = await refreshScheduler.invalidate("history");
    const first = (page as CommitPage | null | undefined)?.commits[0];
    if (first) void loadCommitDetail(first.oid, false);
  }, [refreshScheduler, loadCommitDetail, historyBranchScope]);

  /** Stash 保存/弹出/应用/丢弃后刷新：刷新 status（含当前文件对比）+ stashes */
  const reloadAfterStashChange = useCallback(async () => {
    await refreshScheduler.invalidate("status", "stashes");
  }, [refreshScheduler]);

  /** 标签创建/删除/推送后刷新：刷新 tags */
  const reloadAfterTagChange = useCallback(async () => {
    await refreshScheduler.invalidate("tags");
  }, [refreshScheduler]);

  /** 全量操作后刷新兜底：状态 + 当前 diff + 历史 + 分支/stash/tag。 */
  const reloadAfterWrite = useCallback(async () => {
    await refreshScheduler.invalidate("status", "history", "branches", "stashes", "tags");
  }, [refreshScheduler]);

  // Restore one identity only; the hook owns a single task across StrictMode subscriptions.
  const startupAccepted = useRef(false);
  useEffect(() => {
    if (!startup.restored || startupAccepted.current || !startup.isCurrent()) return;
    startupAccepted.current = true;
    adoptWorkspace(startup.restored.info, startup.restored.requested);
  }, [startup.restored, startup.isCurrent, adoptWorkspace]);
  useEffect(() => {
    if (!startup.failures.length) return;
    replaceWorkspaceLabels(workspacesRef.current.map(item => {
      const failed = startup.failures.find(failure => sameWorkspace(failure.path, item.path));
      return failed ? { ...item, restore_state: "unavailable", restore_error: failed.error } : item;
    }));
  }, [startup.failures, replaceWorkspaceLabels]);
  useEffect(() => {
    if (!workspaceInfo || workspaceInfo.workdir !== activeWorkspacePath || status?.workdir === activeWorkspacePath) return;
    const client = api;
    const request = ++statusRequest.current;
    setLoading(true);
    void client.sharedStatus().then(next => {
      if (!client.isCurrent() || request !== statusRequest.current) return;
      setStatus(next);
      performance.mark("workspace-status-ready");
      void client.recordWorkspaceVisit().catch(handleError);
    }).catch(handleError).finally(() => {
      if (client.isCurrent() && request === statusRequest.current) setLoading(false);
    });
  }, [api, workspaceInfo, activeWorkspacePath]);

  // 点击外部关闭仓库管理悬浮框
  useEffect(() => {
    if (!reposDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.(".modal-backdrop, .modal-card")) {
        return;
      }
      if (
        reposDropdownRef.current &&
        !reposDropdownRef.current.contains(e.target as Node)
      ) {
        setReposDropdownOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClickOutside);
    return () => window.removeEventListener("mousedown", handleClickOutside);
  }, [reposDropdownOpen]);

  // 点击外部关闭提交图分支范围
  useEffect(() => {
    if (!historyScopeOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        historyScopeOpen &&
        historyScopeRef.current &&
        !historyScopeRef.current.contains(target)
      ) {
        setHistoryScopeOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClickOutside);
    return () => window.removeEventListener("mousedown", handleClickOutside);
  }, [historyScopeOpen]);

  // Load only the visible view. Menus request their own candidates on demand.
  useEffect(() => {
    if (!status) return;
    if (nav === "history") {
      void loadHistory(0, false, historyBranchScope, appliedHistoryQueryRef.current);
      void ensureBranches();
      if (reviewingOid) void loadCommitDetail(reviewingOid, false);
    } else if (nav === "stash") void ensureStashes();
    else if (nav === "scripts") void ensureScripts();
  }, [nav, status?.workdir]);

  useEffect(() => {
    if (nav === "stash") {
      if (stashes.length > 0) {
        const tabStash = activeTab?.kind === "stash-diff"
          ? stashes.find(stash => stash.oid === activeTab.stashOid)
          : undefined;
        const target = tabStash ?? stashes.find(stash => stash.oid === selectedStash?.oid) ?? stashes[0];
        if (selectedStash?.oid !== target.oid) void loadStashDetail(target, !tabStash);
        if (tabStash && activeTab) setSelectedStashFile(activeTab.path);
      } else {
        stashDetailRequest.current++;
        setSelectedStash(null);
        setStashDetail(null);
        setStashDetailError(null);
        setStashDetailLoading(false);
        setSelectedStashFile(null);
      }
    }
  }, [nav, stashes, selectedStash, activeTab, loadStashDetail]);

  useRepositoryWatcher(status?.workdir ?? null, busyRef, async () => {
    await refreshDocuments(status?.workdir);
    invalidateLists();
    setExplorerRefreshNonce(n => n + 1);
    // 刚由写操作刷新过（以其完成时刻计）：写操作自己产生的文件事件不再触发第二次 status。
    const domains: RefreshDomain[] = Date.now() - refreshScheduler.lastCompleted("status") < 1500 ? [] : ["status"];
    if (nav === "history") domains.push("history", "branches", "tags");
    await refreshScheduler.invalidate(...domains);
    if (reposDropdownOpenRef.current) void loadCatalog();
  }, async () => {
    invalidateLists();
    setWorkspaces(await api.listWorkspaces());
    if (reposDropdownOpenRef.current) void loadCatalog();
  }, handleError);

  useTauriEvent("app://quit-requested", () => {
    void (async () => {
      if (await guardDocuments(dirtyDocuments(), "退出前保存所有工作区的修改？")) await invoke("app_quit_confirmed");
    })().catch(handleError);
  });
  useEffect(() => {
    const focus = () => { void refreshDocuments(); };
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirtyDocuments().length) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("focus", focus); window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("focus", focus); window.removeEventListener("beforeunload", beforeUnload); };
  }, []);
  useEffect(() => {
    const saved = (event: Event) => {
      const workspace = (event as CustomEvent<string>).detail;
      if (!repoPath || !sameWorkspace(workspace, repoPath)) return;
      setCurrentHunk(null); setExplorerRefreshNonce(n => n + 1);
      void reloadAfterStaging().catch(handleError);
    };
    window.addEventListener("documents:saved", saved);
    return () => window.removeEventListener("documents:saved", saved);
  }, [repoPath, reloadAfterStaging, handleError]);

  const openFolder = useCallback(async () => {
    try {
      const picked = await openDialog({ directory: true, multiple: false });
      if (typeof picked === "string") await openWorkspace(picked);
    } catch (e) {
      handleError(e);
    }
  }, [openWorkspace, handleError]);

  // ---------------- 资源管理器文件操作 ----------------

  /** 关闭被删除路径相关的标签页（含其子路径），并在必要时回退激活标签。 */
  const closeTabsUnder = useCallback((paths: string[]) => {
    if (!paths.length) return;
    const hits = (path: string) => paths.some(p => path === p || path.startsWith(`${p}/`));
    setTabs(prev => {
      const next = prev.filter(tab => !hits(tab.path));
      if (next.length === prev.length) return prev;
      setActiveTabId(current => {
        if (!current) return current;
        const active = prev.find(tab => tab.id === current);
        return active && hits(active.path) ? (next[next.length - 1]?.id ?? null) : current;
      });
      const keptIds = new Set(next.map(tab => tab.id));
      setTabPairs(prevPairs => {
        const entries = Object.entries(prevPairs).filter(([id]) => keptIds.has(id));
        return entries.length === Object.keys(prevPairs).length ? prevPairs : Object.fromEntries(entries);
      });
      return next;
    });
  }, []);

  // ---------------- 临时文件（未命名文档） ----------------

  const pumpUntitledSave = useCallback(() => {
    if (activeSaveAsRef.current) return;
    const next = saveAsQueueRef.current.shift();
    if (!next) return;
    activeSaveAsRef.current = next;
    setSaveAsRequest(next);
  }, []);

  /** 供文档 store 的保存/关闭守卫调用：打开位置选择器，保存成功后才算完成。 */
  const requestUntitledSave = useCallback((doc: DocumentModel) => {
    return new Promise<boolean>((resolve) => {
      saveAsQueueRef.current.push({ doc, oldPath: doc.path, resolve });
      pumpUntitledSave();
    });
  }, [pumpUntitledSave]);

  const finishUntitledSave = useCallback((saved: boolean) => {
    const active = activeSaveAsRef.current;
    if (!active) return;
    activeSaveAsRef.current = null;
    setSaveAsRequest(null);
    active.resolve(saved);
    queueMicrotask(() => pumpUntitledSave());
  }, [pumpUntitledSave]);

  useEffect(() => {
    registerUntitledSaveHandler(requestUntitledSave);
    return () => registerUntitledSaveHandler(undefined);
  }, [requestUntitledSave]);

  const migrateUntitledTab = useCallback((workspace: string, oldPath: string, newPath: string) => {
    const oldId = `preview:${oldPath}`;
    const newId = `preview:${newPath}`;
    const title = newPath.split("/").pop() ?? newPath;
    const migrateList = (list: EditorTab[]) => {
      const temporary = list.find((tab) => tab.untitled && (tab.id === oldId || tab.path === oldPath));
      if (!temporary) return list;
      const existing = list.find((tab) => tab.id === newId && tab.id !== temporary.id);
      if (existing) return list.filter((tab) => tab.id !== temporary.id);
      return list.map((tab) => tab.id === temporary.id ? {
        ...tab,
        id: newId,
        path: newPath,
        title,
        subtitle: undefined,
        untitled: false,
        isReadOnly: false,
        targetLine: undefined,
        targetColumn: undefined,
        jumpNonce: undefined,
        searchHighlight: undefined,
      } : tab);
    };
    if (repoPath && sameWorkspace(workspace, repoPath)) {
      setTabs(migrateList);
      setActiveTabId((current) => current === oldId ? newId : current);
      setSelectedPreviewFile((current) => current === oldPath ? newPath : current);
    } else {
      // 非当前工作区的临时草稿（例如退出时统一保存）只更新它自己的缓存状态。
      let cacheKey: string | undefined;
      for (const key of workspaceCacheRef.current.keys()) {
        if (sameWorkspace(key, workspace)) { cacheKey = key; break; }
      }
      const cached = cacheKey ? workspaceCacheRef.current.get(cacheKey) : undefined;
      if (cacheKey && cached) {
        workspaceCacheRef.current.set(cacheKey, {
          ...cached,
          tabs: migrateList(cached.tabs ?? []),
          activeTabId: cached.activeTabId === oldId ? newId : cached.activeTabId,
        });
      }
    }
    migratedTabIdsRef.current.set(oldId, newId);
  }, [repoPath]);

  const createUntitledTab = useCallback(() => {
    if (!repoPath) return;
    const doc = createUntitledDocument(repoPath);
    const id = `preview:${doc.path}`;
    setNav("files");
    setFileHistory(null);
    setTabs((prev) => prev.some((tab) => tab.id === id) ? prev : [...prev, {
      id,
      kind: "preview",
      title: untitledDocumentLabel(doc.path),
      subtitle: "临时",
      path: doc.path,
      untitled: true,
      isReadOnly: false,
    }]);
    setActiveTabId(id);
    setSelectedPreviewFile(null);
  }, [repoPath]);

  const handleSaveAsSubmit = useCallback(async (targetPath: string, overwrite: boolean) => {
    const active = activeSaveAsRef.current;
    if (!active) return "exists" as const;
    const result = await saveUntitledDocumentAs(active.doc, targetPath, { overwrite });
    if (result.status === "conflict") {
      if (result.conflict === "exists") return "exists" as const;
      if (result.conflict === "changed") {
        throw new Error("目标文件在保存期间被外部修改，请确认后重试。");
      }
      throw new Error("目标文件已在其他标签页中打开，请先关闭该标签或另存为其它文件名。");
    }
    migrateUntitledTab(active.doc.workspace, active.oldPath, result.path);
    setExplorerRefreshNonce((n) => n + 1);
    void reloadAfterStaging().catch(() => {});
    finishUntitledSave(true);
    return "saved" as const;
  }, [finishUntitledSave, migrateUntitledTab, reloadAfterStaging]);

  const explorerCreateFile = useCallback(async (path: string) => {
    await api.createFile(path);
    showToast("info", `已新建文件 ${path}`);
    setExplorerRefreshNonce(n => n + 1);
  }, [api, showToast]);

  const explorerCreateDir = useCallback(async (path: string) => {
    await api.createDir(path);
    showToast("info", `已新建文件夹 ${path}`);
    setExplorerRefreshNonce(n => n + 1);
  }, [api, showToast]);

  const explorerRename = useCallback(async (path: string, newName: string) => {
    const next = await api.renameEntry(path, newName);
    // 已打开的标签页跟随重命名，避免指向不存在的旧路径。
    forgetDocuments(repoPath ?? "", [path]);
    setTabs(prev => prev
      .map(tab => tab.path === path ? { ...tab, id: `${tab.kind}:${next}` } : tab)
      .filter((tab, index, all) => all.findIndex(t => t.id === tab.id) === index));
    showToast("info", `已重命名为 ${next}`);
    setExplorerRefreshNonce(n => n + 1);
    await reloadAfterStaging().catch(() => {});
  }, [api, reloadAfterStaging, repoPath, showToast]);

  /** 统一展示批量操作结果：成功条数与逐条失败原因。 */
  const reportFileOperation = useCallback((verb: string, report: { items: unknown[]; errors: string[] }) => {
    const done = report.items.length;
    if (report.errors.length === 0) {
      if (done) showToast("info", `已${verb} ${done} 项`);
    } else {
      showToast(
        "error",
        `${done ? `已${verb} ${done} 项，` : ""}${report.errors.length} 项失败：${report.errors.slice(0, 3).join("；")}${report.errors.length > 3 ? " …" : ""}`,
      );
    }
  }, [showToast]);

  const explorerCopy = useCallback(async (sources: string[], destDir: string) => {
    const report = await api.copyEntries(sources, destDir, "rename");
    reportFileOperation("复制", report);
    setExplorerRefreshNonce(n => n + 1);
  }, [api, reportFileOperation]);

  const explorerMove = useCallback(async (sources: string[], destDir: string) => {
    // 移动遇到同名条目时自动改名保留两者（与复制/导入一致），不再弹出容易误解的覆盖确认。
    const report = await api.moveEntries(sources, destDir, "rename");
    reportFileOperation("移动", report);
    setExplorerRefreshNonce(n => n + 1);
    await reloadAfterStaging().catch(() => {});
  }, [api, reloadAfterStaging, reportFileOperation]);

  const explorerImport = useCallback(async (paths: string[], destDir: string, mode: "copy" | "move") => {
    const { accepted, errors } = await allowExternal(paths.map(path => path.replace(/^abs:/, "")));
    if (accepted.length === 0) {
      showToast("error", errors[0] ?? "无法读取拖入的文件，请改用“在文件管理器中显示”后手动复制");
      return;
    }
    if (errors.length) showToast("error", `${errors.length} 项无法读取：${errors.slice(0, 3).join("；")}`);
    try {
      const report = await api.importPaths(
        accepted.map(path => `abs:${path}`),
        destDir,
        mode,
        "rename",
      );
      reportFileOperation("导入", report);
      setExplorerRefreshNonce(n => n + 1);
      await reloadAfterStaging().catch(() => {});
    } finally {
      void revokeExternal(accepted);
    }
  }, [api, reloadAfterStaging, reportFileOperation, showToast]);

  const explorerPasteExternal = useCallback(async (destDir: string) => {
    let paths: string[] = [];
    try {
      paths = await api.clipboardFiles();
    } catch (cause) {
      showToast("error", `读取系统剪贴板失败：${String(cause)}`);
      return;
    }
    if (!paths.length) return;
    await explorerImport(paths.map(path => `abs:${path}`), destDir, "copy");
  }, [api, explorerImport, showToast]);

  const explorerDelete = useCallback(async (entries: FileEntry[], permanent: boolean) => {
    const paths = entries.map(entry => entry.path);
    if (permanent) {
      if (!await confirmGitAction(
        repoPath ?? "",
        "永久删除",
        paths,
        "将永久删除以上条目，无法从回收站恢复。",
      )) return;
    } else {
      // 移入回收站本身可恢复，无需确认；先把受影响的未保存草稿静默保存，避免目录内的修改随删除丢失。
      if (repoPath) {
        const affected = dirtyDocuments(repoPath).filter(doc => paths.some(path =>
          doc.path === path || doc.path.startsWith(`${path}/`),
        ));
        for (const doc of affected) {
          try { await saveDocument(doc); }
          catch (error) { handleError(error); return; }
        }
      }
    }
    const report = await api.deleteEntries(paths, permanent);
    if (report.deleted.length) {
      closeTabsUnder(report.deleted);
      if (repoPath) forgetDocuments(repoPath, report.deleted);
      showToast("info", `已删除 ${report.deleted.length} 项${permanent ? "" : "（可在回收站恢复）"}`);
    }
    if (report.failed.length) {
      showToast("error", `${report.failed.length} 项删除失败：${report.failed.slice(0, 3).map(item => `${item.path}（${item.error}）`).join("；")}`);
    }
    setExplorerRefreshNonce(n => n + 1);
    await reloadAfterStaging().catch(() => {});
  }, [api, closeTabsUnder, handleError, reloadAfterStaging, repoPath, showToast]);

  // 拖入外部文件：仅在资源管理器可见时订阅原生拖放，避免抢占其它区域。
  useExternalDrop({
    enabled: nav === "files" && Boolean(activeWorkspacePath),
    onEvent: setExternalDrop,
  });

  const openCreateTagModal = useCallback((targetOid?: string) => {
    setCreatingTagModal({ open: true, targetOid });
    setNewTagName("");
    setNewTagMessage("");
    setNewTagTargetOid(targetOid || "");
    setNewTagPushRemote(false);
    setNewTagForce(false);
  }, []);

  const openGlobalSearch = useCallback(() => {
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (sel && !sel.includes("\n") && sel.length <= 120) {
      setGlobalSearchState((prev) => ({ ...prev, query: sel }));
    }
    setNav("search");
    setGlobalSearchFocusNonce((n) => n + 1);
  }, []);

  const openExplorerSearch = useCallback(() => {
    setFileHistory(null);
    setNav("files");
    setExplorerSearchFocusNonce((n) => n + 1);
  }, []);

  const openRemoteWorkflow = useCallback((action: RemoteAction) => {
    if (status?.workdir && status.branch) setRemoteDialog({ workspace: status.workdir, client: api, action, targetBranch: status.branch });
  }, [api, status?.workdir, status?.branch]);


  useEffect(() => {
    if (paletteOpen && repoPath) {
      void refreshCtx().catch(handleError);
    }
  }, [paletteOpen, repoPath, refreshCtx, handleError]);

  // ---------------- 命令注册 ----------------

  const applyFileAction = useCallback(async (action: FileAction, files: GitFileTarget[], confirm?: ConfirmHandler) => {
    const paths = files.map(file => file.path);
    if (action === "stage") await api.stagePaths(paths);
    else if (action === "unstage") await api.unstagePaths(paths);
    else {
      const accepted = confirm
        ? await confirm({
            title: "丢弃所选文件更改？",
            workspace: repoPath ?? "",
            paths,
            detail: "将丢弃所选文件的未暂存修改，并删除所选未跟踪文件；已暂存内容保留。",
          })
        : await confirmGitAction(repoPath!, "丢弃所选文件更改？", paths,
          "将丢弃所选文件的未暂存修改，并删除所选未跟踪文件；已暂存内容保留。");
      if (!accepted) throw new ActionCancelledError();
      const tracked = files.filter(file => file.area === "unstaged").map(file => file.path);
      const untracked = files.filter(file => file.area === "untracked").map(file => file.path);
      if (tracked.length) await api.discardPaths(tracked);
      if (untracked.length) await api.cleanUntrackedPaths(untracked);
    }
    await reloadAfterStaging();
  }, [api, repoPath, reloadAfterStaging]);

  const applyHunkAction = useCallback(async (action: FileAction, hunk: GitHunkTarget, confirm?: ConfirmHandler) => {
    if (action === "discard") {
      const detail = `仅丢弃当前显示的第 ${hunk.index + 1} 个变更块。此操作无法撤销。`;
      const accepted = confirm
        ? await confirm({ title: "丢弃此变更块？", workspace: repoPath ?? "", paths: [hunk.path], detail })
        : await confirmGitAction(repoPath!, "丢弃此变更块？", [hunk.path], detail);
      if (!accepted) throw new ActionCancelledError();
    }
    const actions = { stage: api.stageHunk, unstage: api.unstageHunk, discard: api.discardHunk };
    await actions[action](hunk.path, hunk.index, hunk.expectedVersion);
    setCurrentHunk(null);
    await reloadAfterStaging();
  }, [api, repoPath, reloadAfterStaging]);

  const commandFile: GitFileTarget | undefined = activeTab?.kind === "workdir-diff"
    ? { path: activeTab.path, area: activeTab.workdirArea! }
    : activeTab?.kind === "preview"
      ? [...(status?.unstaged ?? []), ...(status?.untracked ?? []), ...(status?.staged ?? [])].find(file => file.path === activeTab.path)
      : undefined;
  const commandPair = activeTabId ? tabPairs[activeTabId] ?? (workdirPair?.path === activeTab?.path ? workdirPair : null) : null;
  const activeDocument = repoPath && activeTab && (activeTab.kind === "preview" || activeTab.kind === "workdir-diff" && activeTab.workdirArea !== "staged") ? getDocument(repoPath, activeTab.path) : undefined;
  useEffect(() => { if (activeDocument?.dirty) setCurrentHunk(null); }, [documentsVersion, activeDocument]);
  const commandHunk = !activeDocument?.dirty && currentHunk && currentHunk.tabId === activeTabId && currentHunk.expectedVersion === commandPair?.version_token
    ? currentHunk : undefined;

  const openBranchPicker = useCallback((mode: BranchActionMode = "manage") => {
    setBranchQuickPickMode(mode);
    setBranchQuickPickOpen(true);
    void ensureBranches();
  }, [ensureBranches]);

  // 提交历史与远端动作层共用同一份「重新加载历史」实现。
  const reloadHistory = useCallback(async () => {
    await loadHistory(0, false);
  }, [loadHistory]);

  const ctx: CommandContext = useMemo(
    () => ({
      repoPath,
      status,
      // 保存命令需要在文档已保存后仍保持可用，这样重复按 Ctrl+S 是幂等操作，
      // 而不是在第一次保存完成后被命令注册器拦截。saveDocument 会对干净文档安全地 no-op。
      canSaveFile: Boolean(activeDocument && !activeDocument.disk.read_only_reason),
      hasDirtyDocuments: Boolean(repoPath && dirtyDocuments(repoPath).length),
      saveFile: async () => { if (activeDocument) await saveDocument(activeDocument); },
      saveAllFiles: () => saveAllDocuments(repoPath ?? undefined),
      stashCount: stashesLoading || !stashesLoaded ? null : stashes.length,
      operationRunning,
      activeFile: commandFile,
      activeHunk: commandHunk,
      applyFileAction,
      applyHunkAction,
      openFileActionPicker: setFileActionPicker,
      revalidate: async (context, commandId) => {
        // 使用本次上下文捕获的 client，切换工作区后由 API 拒绝过期请求。
        if (!api.isCurrent()) throw new ActionCancelledError();
        if (commandId === "git.cancelOperation") return { ...context, operationRunning: isGitOperationRunning(repoPath) };
        if (isGitOperationRunning(repoPath)) return { ...context, operationRunning: true };
        const [freshStatus, freshStashes] = await Promise.all([api.status(), commandId.startsWith("git.stash") ? api.stashes() : Promise.resolve(null)]);
        if (!api.isCurrent()) throw new ActionCancelledError();
        setStatus(freshStatus);
        if (freshStashes) setStashes(freshStashes);
        return {
          ...context, status: freshStatus, stashCount: freshStashes ? freshStashes.length : context.stashCount,
          hasChanges: freshStatus.staged.length + freshStatus.unstaged.length + freshStatus.untracked.length > 0,
          operationRunning: isGitOperationRunning(repoPath),
        };
      },
      publishBranch: () => remoteActionsRef.current?.publish() ?? Promise.resolve(),
      syncChanges: () => remoteActionsRef.current?.sync() ?? Promise.resolve(),
      pullChanges: strategy => remoteActionsRef.current?.pull(strategy) ?? Promise.resolve(),
      pushChanges: () => remoteActionsRef.current?.push() ?? Promise.resolve(),
      pushForce: () => remoteActionsRef.current?.pushForce() ?? Promise.resolve(),
      fetchChanges: scope => remoteActionsRef.current?.fetch(scope) ?? Promise.resolve(),
      findInFile: () => requestFind(),
      openGitOutput: () => setGitOutputOpen(true),
      requestPick,
      confirm: request => confirmGitAction(
        request.workspace ?? repoPath ?? "",
        request.title,
        request.paths ?? [],
        request.detail ?? "此操作无法撤销。",
        request.itemLabel ?? "文件",
      ),
      notify: input => notify(input),
      openRemoteWorkflow,
      hasChanges,
      refresh: refreshCtx,
      openDiff: (p: string, requestedArea?: StageArea) => {
        const candidates: Array<{ file: ChangedFile; area: StageArea }> = [
          ...(status?.staged ?? []).map(file => ({ file, area: "staged" as StageArea })),
          ...(status?.unstaged ?? []).map(file => ({ file, area: "unstaged" as StageArea })),
          ...(status?.untracked ?? []).map(file => ({ file, area: "untracked" as StageArea })),
        ];
        const matched = (requestedArea
          ? candidates.find(candidate => candidate.area === requestedArea && candidate.file.path === p)
          : undefined) ?? candidates.find(candidate => candidate.file.path === p);
        openWorkdirDiffTab(p, matched?.area ?? requestedArea ?? "unstaged", matched?.file.status);
      },
      getCommitMessage: () => commitMessage,
      getCommitOptions: () => ({ noVerify: noVerifyRef.current }),
      onCommitSucceeded: () => { if (api.isCurrent()) setNoVerify(false); },
      setCommitMessage: value => setCommitMessage(current => !value && current !== commitMessage ? current : value),
      showView: (v) => {
        setNav(v);
        if (v === "search") {
          setGlobalSearchFocusNonce((n) => n + 1);
        } else if (v === "history" || v === "stash" || v === "scripts") {
          setActiveTabId(null);
        }
      },
      openGlobalSearch,
      // 资源管理器动作委托给面板（通过 ref 读取最新实现，避免上下文随面板状态重建）。
      explorer: {
        focusSearch: openExplorerSearch,
        newFile: () => explorerActionsRef.current?.startCreate("create-file"),
        newFolder: () => explorerActionsRef.current?.startCreate("create-dir"),
        rename: () => explorerActionsRef.current?.startRename(),
        delete: (permanent: boolean) => explorerActionsRef.current?.deleteSelection(permanent),
        copy: (cut: boolean) => explorerActionsRef.current?.copySelection(cut),
        paste: () => explorerActionsRef.current?.paste(),
        refresh: () => explorerActionsRef.current?.refresh(),
        collapseAll: () => explorerActionsRef.current?.collapseAll(),
      },
      reloadHistory,
      openBranchQuickPick: openBranchPicker,
      openCreateWorktreeDialog: () => {
        if (repoPath) setWorktreeDialog({ workspace: repoPath, client: api });
      },
      openMergeBranchDialog: () => {
        if (repoPath && status?.branch) setMergeDialog({ workspace: repoPath, client: api, targetBranch: status.branch });
      },
      openResolveConflicts: () => {
        setNav("changes");
        void openConflictWorkspace();
      },
      openTagManager: () => {
        setTagManagerOpen(true);
        void ensureTags();
      },
      openCreateTagDialog: (oid?: string) => openCreateTagModal(oid),
      showToast: (kind, text) => showToast(kind, text),
      focusCommitInput: () => {
        const el = document.querySelector<HTMLTextAreaElement | HTMLInputElement>(".commit-box textarea, .commit-input");
        el?.focus();
      },
      openWorkspaceDialog: () => void openFolder(),
      closeCurrentWorkspace: () => closeCurrentWorkspace(),
      nextWorkspace: () => nextWorkspace(),
      prevWorkspace: () => prevWorkspace(),
      openCatalogPanel: () => {
        void loadCatalog();
        setReposDropdownOpen(true);
      },
      closeOtherWorkspaces: () => {
        if (status?.workdir) void closeOtherWorkspaces(status.workdir);
      },
      openUpdaterDialog: () => setUpdaterOpen(true),
      zoomIn,
      zoomOut,
      resetZoom,
    }),
    [
      repoPath,
      documentsVersion,
      activeDocument,
      openBranchPicker,
      ensureTags,
      commandFile,
      commandHunk,
      applyFileAction,
      applyHunkAction,
      api,
      stashesLoading,
      stashesLoaded,
      stashes.length,
      operationRunning,
      reloadHistory,
      notify,
      openRemoteWorkflow,
      hasChanges,
      refreshCtx,
      openWorkdirDiffTab,
      commitMessage,
      status,
      loadHistory,
      loadBranches,
      loadTags,
      openGlobalSearch,
      openExplorerSearch,
      openFolder,
      closeCurrentWorkspace,
      nextWorkspace,
      prevWorkspace,
      closeOtherWorkspaces,
    ],
  );

  // 提交区「更多」从命令注册表取同一份定义。
  const commitMenu = useMemo(() => buildMenuEntries(registry, ctx, "commit"), [registry, ctx]);
  const runMenuCommand = useCallback(
    (id: string) => {
      void registry.execute(id, ctx).catch((error) => handleError(error));
    },
    [registry, ctx, handleError],
  );

  // ---------------- 提交历史视图筛选与分支范围 ----------------

  useEffect(() => {
    return () => {
      if (historyDebounceRef.current !== null) {
        window.clearTimeout(historyDebounceRef.current);
      }
    };
  }, []);

  const isHistoryDebouncePending = historyFilterQuery.trim() !== appliedHistoryQuery;

  const runHistorySearch = useCallback(
    async (rawQuery: string) => {
      if (historyDebounceRef.current !== null) {
        window.clearTimeout(historyDebounceRef.current);
        historyDebounceRef.current = null;
      }
      const trimmed = rawQuery.trim();
      if (trimmed === appliedHistoryQueryRef.current) {
        return;
      }
      appliedHistoryQueryRef.current = trimmed;
      setAppliedHistoryQuery(trimmed);
      graphScrollTopRef.current = 0;
      if (!status) return;
      const page = await loadHistory(0, false, historyBranchScope, trimmed);
      if (page?.commits[0] && (!selectedOid || !page.commits.some((c) => c.oid === selectedOid))) {
        void loadCommitDetail(page.commits[0].oid, false);
      }
    },
    [status, historyBranchScope, loadHistory, selectedOid, loadCommitDetail],
  );

  const scheduleHistorySearch = useCallback(
    (rawQuery: string) => {
      if (historyDebounceRef.current !== null) {
        window.clearTimeout(historyDebounceRef.current);
        historyDebounceRef.current = null;
      }
      const trimmed = rawQuery.trim();
      if (trimmed === appliedHistoryQueryRef.current) {
        return;
      }
      historyDebounceRef.current = window.setTimeout(() => {
        historyDebounceRef.current = null;
        void runHistorySearch(rawQuery);
      }, 300);
    },
    [runHistorySearch],
  );

  const scopeBranches = useMemo(() => {
    const q = historyScopeQuery.trim().toLowerCase();
    return {
      local: branches.filter(
        (b) => !b.is_remote && (!q || b.name.toLowerCase().includes(q)),
      ),
      remote: branches.filter(
        (b) => b.is_remote && (!q || b.name.toLowerCase().includes(q)),
      ),
    };
  }, [branches, historyScopeQuery]);

  const historyScopeLabel =
    historyBranchScope === "HEAD"
      ? status?.branch
        ? `当前分支 (${status.branch})`
        : "当前分支 (HEAD)"
      : historyBranchScope === "__ALL__"
        ? "全部分支"
        : historyBranchScope;

  const handleSelectHistoryScope = useCallback(
    async (scope: string) => {
      setHistoryBranchScope(scope);
      setHistoryScopeOpen(false);
      setHistoryScopeQuery("");
      graphScrollTopRef.current = 0;
      const page = await loadHistory(0, false, scope, appliedHistoryQueryRef.current);
      if (page?.commits[0] && (!selectedOid || !page.commits.some((c) => c.oid === selectedOid))) {
        void loadCommitDetail(page.commits[0].oid, false);
      }
    },
    [loadHistory, selectedOid, loadCommitDetail],
  );

  useEffect(() => {
    registry.register(...buildCommands());
    return () => {
      for (const c of registry.all()) registry.unregister(c.id);
    };
  }, [registry]);

  // 变动文件列表导航
  const allChangedFiles = useMemo(() => {
    if (!status) return [];
    const list: Array<{ path: string; area: StageArea; status: FileStatus }> = [];
    for (const f of status.staged) list.push({ path: f.path, area: "staged", status: f.status });
    for (const f of status.unstaged) list.push({ path: f.path, area: "unstaged", status: f.status });
    for (const f of status.untracked) list.push({ path: f.path, area: "untracked", status: f.status });
    return list;
  }, [status]);

  const currentFileIndex = useMemo(() => {
    if (!workdirSelection) return -1;
    return allChangedFiles.findIndex(
      (f) => f.path === workdirSelection.path && f.area === workdirSelection.area,
    );
  }, [allChangedFiles, workdirSelection]);

  const hasPrevFile = currentFileIndex > 0;
  const hasNextFile =
    currentFileIndex >= 0 && currentFileIndex < allChangedFiles.length - 1;

  const onPrevFile = useCallback(() => {
    if (hasPrevFile) {
      const prev = allChangedFiles[currentFileIndex - 1];
      openWorkdirDiffTab(prev.path, prev.area, prev.status);
    }
  }, [allChangedFiles, currentFileIndex, hasPrevFile, openWorkdirDiffTab]);

  const onNextFile = useCallback(() => {
    if (hasNextFile) {
      const next = allChangedFiles[currentFileIndex + 1];
      openWorkdirDiffTab(next.path, next.area, next.status);
    }
  }, [allChangedFiles, currentFileIndex, hasNextFile, openWorkdirDiffTab]);

  // ---------------- 快捷键 ----------------
  const shiftTap = useRef({ down: false, used: false, last: 0 });
  const systemSettingsOpenRef = useRef(systemSettingsOpen);
  systemSettingsOpenRef.current = systemSettingsOpen;
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key !== "Shift") { shiftTap.current.used = true; shiftTap.current.last = 0; return; }
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) { shiftTap.current.used = true; return; }
      shiftTap.current.down = true; shiftTap.current.used = false;
    };
    const up = (event: KeyboardEvent) => {
      if (event.key !== "Shift" || !shiftTap.current.down) return;
      shiftTap.current.down = false;
      if (shiftTap.current.used || event.isComposing || systemSettingsOpenRef.current) return;
      const now = performance.now();
      if (shiftTap.current.last && now - shiftTap.current.last < 400) {
        shiftTap.current.last = 0; setPaletteOpen(true);
      } else shiftTap.current.last = now;
    };
    const reset = () => { shiftTap.current = { down: false, used: false, last: 0 }; };
    window.addEventListener("keydown", down); window.addEventListener("keyup", up); window.addEventListener("blur", reset);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); window.removeEventListener("blur", reset); };
  }, []);
  // 命令类快捷键（Ctrl+B / Ctrl+Shift+F / Ctrl+Shift+G / Ctrl+O / Ctrl+= / Ctrl+0 …）
  // 统一由 commands/keybindings.ts 分发并在那里维护展示文案；
  // 这里只保留「操作对象不是命令」的按键：命令面板、标签页、工作区快切、变更文件跳转。
  const overlayOpen = Boolean(
    systemSettingsOpen ||
      paletteOpen ||
      branchQuickPickOpen ||
      remoteDialog ||
      worktreeDialog ||
      mergeDialog ||
      updaterOpen ||
      fileActionPicker ||
      creatingTagModal.open ||
      deletingTagModal ||
      branchingTagModal ||
      deletingStashModal ||
      branchingStash ||
      saveAsRequest !== null,
  );

  useCommandKeybindings(registry, ctx, {
    onError: handleError,
    shouldHandle: () => !overlayOpen && !document.querySelector('[data-document-overlay="true"]'),
    extra: (e) => {
      if (document.querySelector('[data-document-overlay="true"]')) return false;
      // 系统设置打开期间，所有应用级快捷键（含命令面板开关）都交给设置弹窗自己处理。
      if (systemSettingsOpen) return false;
      // 编辑器等子组件已消费的按键（如 CodeMirror 的 Alt+↑/↓ 移动行）不再触发全局动作。
      if (e.defaultPrevented) return false;
      const mod = e.ctrlKey || e.metaKey;
      // 其余自有快捷键在浮层打开时交给浮层自己处理。
      if (overlayOpen) return false;
      if (mod && !e.altKey && (e.key === "PageDown" || e.key === "PageUp") && tabs.length > 1) {
        const index = tabs.findIndex((tab) => tab.id === activeTabId);
        const step = e.key === "PageDown" ? 1 : -1;
        setActiveTabId(tabs[(index === -1 ? 0 : index + step + tabs.length) % tabs.length].id);
        return true;
      }
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
        if (activeTabId) closeTab(activeTabId);
        else closeCurrentWorkspace();
        return true;
      }
      if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
        if (e.key === "ArrowUp" && nav === "changes") {
          onPrevFile();
          return true;
        }
        if (e.key === "ArrowDown" && nav === "changes") {
          onNextFile();
          return true;
        }
        // macOS 上 Option+数字会产生特殊字符，因此优先用物理键位 Digit1…9 兜底。
        const target = e.target as HTMLElement | null;
        const editing = Boolean(target?.closest?.("input, textarea, [contenteditable='true']"));
        const digit = /^[1-9]$/.test(e.key) ? e.key : editing ? undefined : /^Digit([1-9])$/.exec(e.code)?.[1];
        if (digit) {
          const target = workspaces[Number(digit) - 1];
          if (target) {
            void switchWorkspace(target.path);
            return true;
          }
        }
      }
      return false;
    },
  });

  // ---------------- 工作区写操作 ----------------

  // ---------------- 领域级精准重载包装器 ----------------

  const withStaging =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      busyRef.current = true;
      try {
        await fn(...args);
        await reloadAfterStaging();
      } catch (e) {
        // 用户取消确认时没有写操作，不刷新也不打断当前按钮状态。
        if (isCancelledAction(e)) return;
        handleError(e);
        try {
          await reloadAfterStaging();
        } catch {
          /* 忽略异常后的重载错误 */
        }
      } finally {
        busyRef.current = false;
      }
    };

  /** 命令完成后把刷新放到后台执行：立即返回给调用方（弹窗得以关闭），busy 保持到刷新结束以抑制 watcher 重复刷新。 */
  const runInBackground = (reload: () => Promise<void>) => {
    busyRef.current = true;
    void reload().catch(() => {}).finally(() => {
      busyRef.current = false;
    });
  };

  const withCommit =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      busyRef.current = true;
      let succeeded = false;
      try {
        await fn(...args);
        succeeded = true;
      } catch (e) {
        handleError(e);
      }
      runInBackground(reloadAfterCommit);
      return succeeded;
    };

  const withBranch =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>, propagateError = false) =>
    async (...args: A) => {
      busyRef.current = true;
      try {
        await fn(...args);
      } catch (e) {
        handleError(e);
        runInBackground(reloadAfterBranchChange);
        // Multi-step branch dialogs must retain their step and input on failure.
        if (propagateError) throw e;
        return;
      }
      runInBackground(reloadAfterBranchChange);
    };

  const withStash =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      busyRef.current = true;
      let succeeded = false;
      try {
        await fn(...args);
        succeeded = true;
      } catch (e) {
        handleError(e);
      }
      runInBackground(reloadAfterStashChange);
      return succeeded;
    };

  const withTag =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      busyRef.current = true;
      try {
        await fn(...args);
      } catch (e) {
        handleError(e);
      }
      runInBackground(reloadAfterTagChange);
    };

  const withReload =
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      busyRef.current = true;
      try {
        await fn(...args);
      } catch (e) {
        handleError(e);
      }
      runInBackground(reloadAfterWrite);
    };

  const onStageFile = withStaging(async (path: string) => {
    await api.stageFile(path);
  });
  const loadConflictWorkspace = useCallback(async (initialPath?: string) => {
    try {
      if (!await guardDocuments(dirtyDocuments(repoPath ?? undefined, initialPath ? [initialPath] : undefined), "进入合并编辑器前保存普通文件修改", false)) return;
    } catch (error) { handleError(error); return; }
    conflictLoadedFor.current = repoPath;
    const request = ++conflictRequest.current;
    setConflictWorkspacePath(initialPath);
    setConflictWorkspaceOpen(true);
    setTabs(previous => previous.some(tab => tab.kind === "conflict-workspace") ? previous : [...previous, { id: "conflict-workspace", kind: "conflict-workspace", title: "解决冲突", path: "" }]);
    setActiveTabId("conflict-workspace");
    setConflictMergeLoading(true);
    setConflictMergeError(null);
    // 先刷新状态：冲突可能是刚刚（或在工作区之外）产生的，直接用旧的
    // status 会漏掉新出现的文件，或列出已经被解决的文件。
    let files: { path: string }[] = [];
    try {
      const fresh = await api.sharedStatus();
      if (!api.isCurrent() || request !== conflictRequest.current) return;
      setStatus(fresh);
      files = fresh.unstaged.filter((file) => file.status === "conflicted");
    } catch (error) {
      if (!api.isCurrent() || request !== conflictRequest.current) return;
      setConflictMergeError(String(error));
      setConflictMergeLoading(false);
      return;
    }
    if (request !== conflictRequest.current) return;
    if (!files.length) {
      setConflictMergeData([]);
      setConflictMergeLoading(false);
      return;
    }
    try {
      const data = await Promise.all(files.map((file) => api.conflictMergeData(file.path)));
      if (!api.isCurrent() || request !== conflictRequest.current) return;
      setConflictMergeData(data);
    } catch (error) {
      if (!api.isCurrent() || request !== conflictRequest.current) return;
      setConflictMergeError(String(error));
    } finally {
      if (api.isCurrent() && request === conflictRequest.current) setConflictMergeLoading(false);
    }
  }, [api, handleError, repoPath, setStatus]);
  const openConflictWorkspace = useCallback(async (path?: string) => {
    if (path && conflictWorkspaceOpen && !conflictMergeError && conflictMergeData.some(file => file.path === path)) {
      setConflictWorkspacePath(path);
      setActiveTabId("conflict-workspace");
      return;
    }
    await loadConflictWorkspace(path);
  }, [loadConflictWorkspace, conflictWorkspaceOpen, conflictMergeError, conflictMergeData]);
  useEffect(() => {
    if (conflictWorkspaceOpen && activeTab?.kind === "conflict-workspace" && status?.workdir === repoPath && conflictLoadedFor.current !== repoPath) {
      void loadConflictWorkspace();
    }
  }, [repoPath, conflictWorkspaceOpen, activeTab?.kind, status?.workdir, loadConflictWorkspace]);
  const applyConflictMerge = useCallback(
    async (input: ConflictMergeApply) => {
      await api.applyConflictMerge(input);
      const fresh = await refreshStatus(true);
      if (!api.isCurrent()) return { stillConflicted: true };
      const stillConflicted = isStillConflicted(fresh, input.path);
      if (!stillConflicted) {
        // 只有真正离开冲突列表才移除。未勾选「应用后暂存」时 index 仍是
        // unmerged，文件必须留在工作区里显示未解决。
        setConflictMergeData((previous) => previous.filter((file) => file.path !== input.path));
        return { stillConflicted: false };
      }
      // 内容已写入但未暂存：重读以刷新 token 与 conflict_blocks，才能再次应用。
      let updated: ConflictMergeData;
      try {
        updated = await api.conflictMergeData(input.path);
      } catch {
        // 内容已经写入成功；重读失败（例如其他进程同时暂存）不能报成“应用失败”。
        if (!api.isCurrent()) return { stillConflicted: true };
        await loadConflictWorkspace(input.path);
        return { stillConflicted: true };
      }
      if (!api.isCurrent()) return { stillConflicted: true };
      setConflictMergeData((previous) =>
        previous.map((file) => (file.path === input.path ? updated : file)),
      );
      return { stillConflicted: true };
    },
    [api, loadConflictWorkspace, refreshStatus],
  );

  /** 冲突全部解决后继续未完成的 merge/rebase。 */
  const continueOperationFromConflicts = useCallback(async () => {
    await api.continueOperation();
    await refreshCtx();
    await reloadHistory();
  }, [api, refreshCtx, reloadHistory]);

  // ---------------- 远端动作层（一键同步 / 拉取 / 推送 / 发布） ----------------

  const remoteActions = useRemoteActions({
    api,
    status,
    notify,
    refresh: refreshCtx,
    reloadHistory,
    onResolveConflicts: () => {
      setNav("changes");
      void openConflictWorkspace();
    },
    onOpenCatalog: () => {
      void loadCatalog();
      setReposDropdownOpen(true);
    },
    onOpenAdvanced: action => openRemoteWorkflow(action),
    pickRemote,
    confirm: ({ title, message, detail }) =>
      confirmGitAction(status?.workdir ?? "", title, [], `${message}${detail ? `\n\n${detail}` : ""}`),
  });
  remoteActionsRef.current = remoteActions;
  // 底栏/提交表单的 loading 只跟随当前工作区自己的远端动作；其它工作区的请求不会污染这里。
  const syncLoading = status ? remoteActions.isBusy(status.workdir) : false;
  const onUnstageFile = withStaging(async (path: string) => {
    await api.unstageFile(path);
  });
  const onDiscardFile = withStaging(async (path: string, area: StageArea) => {
    if (!status || !await confirmGitAction(status.workdir, "丢弃文件更改？", [path])) throw new ActionCancelledError();
    await api.discardFile(path, area);
  });

  const onStageHunk = withStaging(async (idx: number) => {
    if (!workdirSelection) return;
    const token = (activeTabId ? tabPairs[activeTabId] : workdirPair)?.version_token;
    if (!token) throw new Error("请先刷新差异再操作变更块");
    await api.stageHunk(workdirSelection.path, idx, token);
  });
  const onUnstageHunk = withStaging(async (idx: number) => {
    if (!workdirSelection) return;
    const token = (activeTabId ? tabPairs[activeTabId] : workdirPair)?.version_token;
    if (!token) throw new Error("请先刷新差异再操作变更块");
    await api.unstageHunk(workdirSelection.path, idx, token);
  });
  const onDiscardHunk = withStaging(async (idx: number) => {
    if (!workdirSelection || !status) return;
    if (!await confirmGitAction(status.workdir, "丢弃此变更块？", [workdirSelection.path], `仅丢弃当前显示的第 ${idx + 1} 个变更块。此操作无法撤销。`)) throw new ActionCancelledError();
    const token = (activeTabId ? tabPairs[activeTabId] : workdirPair)?.version_token;
    if (!token) throw new Error("请先刷新差异再操作变更块");
    await api.discardHunk(workdirSelection.path, idx, token);
  });

  const doCommitWithMessage = withCommit(async (msg: string) => {
    if (!msg.trim()) return;
    const res = await api.commit(msg, { noVerify: noVerifyRef.current });
    setNoVerify(false);
    setCommitMessage("");
    showToast("info", `已提交 ${res.short_oid} ${res.summary}`);
  });

  const doAmendWithMessage = withCommit(async (msg: string) => {
    if (!msg.trim()) return;
    const res = await api.amend(msg, { noVerify: noVerifyRef.current });
    setNoVerify(false);
    setCommitMessage("");
    showToast("info", `已 amend 为 ${res.short_oid}`);
  });

  const doStageAll = withStaging(async () => {
    if (!status) return;
    const allPaths = [
      ...status.unstaged.map((f) => f.path),
      ...status.untracked.map((f) => f.path),
    ];
    if (allPaths.length > 0) {
      await api.stagePaths(allPaths);
    }
  });

  // 分支操作
  const onCheckoutBranch = withBranch(async (name: string) => {
    const res = await api.checkoutBranch(name);
    showToast("info", res.stdout.trim() || `已切换到分支 ${name}`);
  }, true);

  const onCreateBranch = withBranch(
    async (name: string, checkoutImmediately: boolean) => {
      await api.createBranch(name);
      if (checkoutImmediately) {
        await api.checkoutBranch(name);
        showToast("info", `已创建并切换到新分支 ${name}`);
      } else {
        showToast("info", `已创建新分支 ${name}`);
      }
    },
    true,
  );

  const onDeleteBranch = withBranch(
    async (name: string, force: boolean, deleteRemote?: boolean) => {
      const res = await api.deleteBranch(name, force, Boolean(deleteRemote));
      showToast(
        "info",
        deleteRemote
          ? `已删除本地分支 ${name} 及对应的远程分支`
          : res.stdout.trim() || `已删除分支 ${name}`,
      );
    },
    true,
  );

  const onRenameBranch = withBranch(
    async (oldName: string, newName: string) => {
      await api.renameBranch(oldName, newName);
      showToast("info", `分支已重命名为 ${newName}`);
    },
    true,
  );

  // 远端操作在 useRemoteActions 内按工作区登记 busy；这里不再包一层全局 loading。
  const onPull = () => remoteActions.pull();
  const onPush = () => remoteActions.push();
  const onSync = () => remoteActions.sync();

  const onStashPop = withStash(async (index: number) => {
    const res = await api.stashPop(index);
    showToast("info", res.stdout.trim() || `已恢复 stash@{${index}}`);
    setSelectedStash(null);
  });

  const onStashApply = withStash(async (index: number) => {
    const res = await api.stashApply(index);
    showToast("info", res.stdout.trim() || `已应用 stash@{${index}}`);
  });

  const onStashDrop = withStash(async (index: number) => {
    const res = await api.stashDrop(index);
    showToast("info", res.stdout.trim() || `已丢弃 stash@{${index}}`);
    setSelectedStash(null);
  });

  const onStashClear = withStash(async () => {
    const res = await api.stashClear();
    showToast("info", res.stdout.trim() || "已清空所有 Stash 储藏记录");
    setSelectedStash(null);
  });

  const onStashBranch = withBranch(async (branchName: string, index: number) => {
    const res = await api.stashBranch(branchName, index);
    showToast(
      "info",
      res.stdout.trim() || `已基于储藏检出新分支 ${branchName}`,
    );
    setSelectedStash(null);
  });

  // 标签操作
  const onCreateTagSubmit = withTag(async () => {
    const name = newTagName.trim();
    if (!name) return;
    const target = newTagTargetOid.trim() || undefined;
    const msg = newTagMessage.trim() || undefined;
    await api.createTag(name, target, msg, newTagForce, newTagPushRemote);
    setCreatingTagModal({ open: false });
    showToast(
      "info",
      newTagPushRemote
        ? `已创建标签 "${name}" 并推送至远端`
        : `已创建标签 "${name}"`,
    );
  });

  const onDeleteTagSubmit = withTag(async () => {
    if (!deletingTagModal) return;
    const name = deletingTagModal.name;
    await api.deleteTag(name, deleteTagRemote);
    setDeletingTagModal(null);
    showToast(
      "info",
      deleteTagRemote
        ? `已删除本地标签 "${name}" 及其远程标签`
        : `已删除标签 "${name}"`,
    );
  });

  const onPushTag = withTag(async (tag: TagInfo) => {
    await api.pushTag(tag.name);
    showToast("info", `已将标签 "${tag.name}" 推送至远端`);
  });

  const onPushAllTags = withTag(async () => {
    await api.pushAllTags();
    showToast("info", "已将所有本地标签推送至远端");
  });

  const onCheckoutTag = withBranch(async (tag: TagInfo) => {
    await api.checkoutTag(tag.name);
    showToast("info", `已检出标签 "${tag.name}" (游离头指针状态)`);
  });

  const openBranchFromTagModal = useCallback((tag: TagInfo) => {
    setBranchingTagModal(tag);
    const safeName = tag.name.replace(/[^a-zA-Z0-9._-]/g, "-");
    setBranchFromTagInput(`branch-${safeName}`);
  }, []);

  const onBranchFromTagSubmit = withBranch(async () => {
    if (!branchingTagModal) return;
    const branchName = branchFromTagInput.trim();
    if (!branchName) return;
    await api.createBranch(branchName, branchingTagModal.target_oid);
    await api.checkoutBranch(branchName);
    setBranchingTagModal(null);
    showToast(
      "info",
      `已基于标签 "${branchingTagModal.name}" 创建并检出分支 "${branchName}"`,
    );
  });

  // 顶栏原生拖动与双击最大化控制
  const lastToggleMaximizeRef = useRef<number>(0);
  const handleToggleMaximize = useCallback(async () => {
    const now = Date.now();
    if (now - lastToggleMaximizeRef.current < 350) return;
    lastToggleMaximizeRef.current = now;
    try {
      await api.windowToggleMaximize();
    } catch {}
  }, [api]);

  const handleTitlebarMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    // 仅在单数次初次点击（e.detail === 1）触发原生拖动，第2次双击点击由 onDoubleClick 统一处理，避免二者重复冲突
    if (e.detail === 1) {
      void api.windowStartDragging().catch(() => {});
    }
  }, [api]);

  // ---------------- 渲染 ----------------

  const selectedArea = workdirSelection?.area;

  // 状态栏同步按钮：按 VS Code 的语义自动切换动作，点一次就执行，不再弹表单。
  const needsPublish = Boolean(status && (status.needs_publish ?? status.upstream === null));
  const syncAction = useMemo(() => {
    if (!status) return null;
    if (needsPublish) {
      return { label: "发布", aria: "发布当前分支", run: onPush };
    }
    if (status.behind > 0 && status.ahead === 0) {
      return { label: `更新 ↓${status.behind}`, aria: `拉取 ${status.behind} 个提交`, run: onPull };
    }
    if (status.ahead > 0 && status.behind === 0) {
      return { label: `推送 ↑${status.ahead}`, aria: `推送 ${status.ahead} 个提交`, run: onPush };
    }
    return {
      label: status.ahead > 0 || status.behind > 0
        ? `同步 ↓${status.behind} ↑${status.ahead}`
        : "同步",
      aria: "同步当前分支",
      run: onSync,
    };
  }, [needsPublish, onPull, onPush, onSync, status]);

  // ---------------- 命令面板参数层接线 ----------------

  const layerBranchAction = async (task: () => Promise<void>) => {
    await task();
    await reloadAfterBranchChange();
  };
  const layerCheckoutBranch = (name: string) => layerBranchAction(async () => { await api.checkoutBranch(name); });
  const layerCreateBranch = (name: string, checkoutImmediately: boolean) => layerBranchAction(async () => {
    await api.createBranch(name);
    if (checkoutImmediately) await api.checkoutBranch(name);
  });
  const layerRenameBranch = (oldName: string, newName: string) => layerBranchAction(async () => { await api.renameBranch(oldName, newName); });
  const layerDeleteBranch = (name: string, force: boolean, deleteRemote?: boolean) => layerBranchAction(async () => {
    await api.deleteBranch(name, force, Boolean(deleteRemote));
  });
  const closePaletteTo = (view: "history" | "stash" | "changes") => {
    setPaletteOpen(false);
    if (view === "changes") setNav("changes");
    else ctx.showView(view);
  };
  const renderPaletteAction = (commandId: string, layerApi: ActionLayerApi) => {
    const branchMode = branchModeForCommand(commandId);
    if (branchMode) return <PaletteBranchLayer
      key={commandId}
      api={layerApi}
      mode={branchMode}
      branches={branches}
      currentBranch={status?.branch ?? null}
      loading={branchesLoading}
      refresh={loadBranches}
      onCheckout={layerCheckoutBranch}
      onCreateBranch={layerCreateBranch}
      onCreateAndCheckout={name => layerCreateBranch(name, true)}
      onRenameBranch={layerRenameBranch}
      onDeleteBranch={layerDeleteBranch}
      onMergeBranch={sourceRef => {
        setPaletteOpen(false);
        if (repoPath && status?.branch) setMergeDialog({ workspace: repoPath, client: api, targetBranch: status.branch, sourceRef });
      }}
      mergeDisabledReason={gitCommandAvailability("git.mergeBranch", ctx)}
      onShowHistory={() => closePaletteTo("history")}
    />;
    if (commitPresetForCommand(commandId) && status) return <PaletteCommitLayer
      key={commandId}
      commandId={commandId}
      api={layerApi}
      status={status}
      commitMessage={commitMessage}
      onMessageChange={value => setCommitMessage(value)}
      noVerify={noVerify}
      onNoVerifyChange={setNoVerify}
      runCommit={async ({ message, scope, amend, noVerify: skipVerify }) => {
        if (!message.trim()) throw new Error("请输入提交信息");
        // 写操作前重读状态：面板停留期间仓库可能已经变化。
        const current = await api.status();
        if (!api.isCurrent()) throw new ActionCancelledError();
        if ([...current.staged, ...current.unstaged].some(file => file.status === "conflicted")) {
          throw new Error("存在未解决的冲突文件，请先解决并暂存");
        }
        if (amend) {
          if (current.has_head === false) throw new Error("仓库尚无提交，无法修改上次提交");
          if (current.operation) throw new Error("当前 Git 操作尚未完成，请使用继续或中止操作");
        } else {
          if (current.operation && current.operation !== "merge") throw new Error("当前 Git 操作尚未完成，请使用继续或中止操作");
          if (current.operation !== "merge") {
            if (scope === "staged" && !current.staged.length) throw new Error("暂存区为空，请先暂存更改");
            if (scope === "all" && !current.staged.length && !current.unstaged.length && !current.untracked.length) {
              throw new Error("当前没有可提交的更改");
            }
          }
        }
        if (scope === "all") {
          const paths = [...current.unstaged, ...current.untracked].map(file => file.path);
          if (paths.length) await api.stagePaths(paths);
        }
        const result = amend
          ? await api.amend(message, { noVerify: skipVerify })
          : await api.commit(message, { noVerify: skipVerify });
        setNoVerify(false);
        setCommitMessage("");
        await reloadAfterCommit();
        return result;
      }}
      onShowHistory={() => closePaletteTo("history")}
    />;
    const fileAction = fileActionForCommand(commandId);
    if (fileAction && status) return <PaletteFilePickerLayer
      key={commandId}
      action={fileAction}
      api={layerApi}
      files={fileActionCandidates(status, fileAction)}
      onApply={(chosen, confirm) => applyFileAction(fileAction, chosen, confirm)}
    />;
    if (stashSaveDefaults(commandId)) return <PaletteStashSaveLayer
      key={commandId}
      commandId={commandId}
      api={layerApi}
      hasChanges={hasChanges}
      hasTrackedChanges={((status?.staged.length ?? 0) + (status?.unstaged.length ?? 0)) > 0}
      onSave={async (message, includeUntracked, keepIndex) => {
        if (!repoPath) return false;
        try {
          await api.stashSave(message, includeUntracked, keepIndex);
          await reloadAfterStashChange();
          return true;
        } catch (error) {
          handleError(error);
          return false;
        }
      }}
      onShowStashes={() => closePaletteTo("stash")}
    />;
    if (commandId === "git.stashApply" || commandId === "git.stashDrop") return <PaletteStashApplyLayer
      key={commandId}
      commandId={commandId}
      api={layerApi}
      stashes={stashes}
      loading={stashesLoading}
      refresh={loadStashes}
      onAction={async (index, action) => {
        if (action === "apply") await api.stashApply(index);
        else if (action === "pop") await api.stashPop(index);
        else await api.stashDrop(index);
        await reloadAfterStashChange();
      }}
      onShowChanges={() => closePaletteTo("changes")}
    />;
    const remoteAction = remoteActionForCommand(commandId);
    if (remoteAction && status?.workdir && status.branch) return <PaletteRemoteLayer
      key={`${commandId}:${status.workdir}`}
      api={layerApi}
      action={remoteAction}
      workspace={status.workdir}
      targetBranch={status.branch}
      client={api}
      activeWorkspace={repoPath}
      onUpdated={() => { void reloadAfterWrite().catch(handleError); }}
      onResolve={() => { setPaletteOpen(false); setNav("changes"); void openConflictWorkspace(); }}
      onShowChanges={() => closePaletteTo("changes")}
      onOpenOrigin={async () => { await openWorkspace(status.workdir, true); setPaletteOpen(false); }}
    />;
    return null;
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-vsc-canvas text-vsc-fg">
      <DocumentQuestionDialog/>
      <header
        className="flex h-[38px] shrink-0 select-none items-center bg-vsc-canvas pl-1.5 pr-1"
        data-tauri-drag-region
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            handleTitlebarMouseDown(e);
          }
        }}
        onDoubleClick={(e) => {
          if (e.target === e.currentTarget) {
            void handleToggleMaximize();
          }
        }}
      >
        {/* 顶部最左侧：仓库与项目管理中心图标及悬浮框 */}
        <div
          className="relative mr-1.5 flex w-[50px] shrink-0 items-center justify-center [-webkit-app-region:no-drag]"
          ref={reposDropdownRef}
        >
          <button
            type="button"
            className={`flex h-[26px] w-[28px] cursor-pointer items-center justify-center rounded-lg border-none transition-colors ${
              reposDropdownOpen
                ? "bg-vsc-active-inactive text-vsc-fg-bright"
                : "bg-transparent text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright"
            }`}
            title="仓库与项目管理中心 (点击展开/收起)"
            onClick={() => {
              setReposDropdownOpen((prev) => {
                const next = !prev;
                if (next) void loadCatalog();
                return next;
              });
            }}
          >
            <img src="/app-logo.png" alt={APP_NAME} className="h-[22px] w-[22px] shrink-0 rounded-lg object-contain" draggable={false} />
          </button>
          {reposDropdownOpen && (
            <div
              className="fixed left-2 top-[40px] z-50 flex max-h-[calc(100vh-84px)] w-[380px] flex-col overflow-hidden rounded-[16px] border border-vsc-border bg-vsc-titlebar shadow-vsc-dialog"
              onClick={(e) => e.stopPropagation()}
            >
              <RepositoriesPanel
                catalog={catalog}
                loading={catalogLoading}
                activePath={activeWorkspacePath ?? (startup.restoring ? startup.session.active : null)}
                onOpenRepo={async (p) => {
                  setReposDropdownOpen(false);
                  await switchWorkspace(p);
                }}
                onRefresh={async () => {
                  await loadCatalog();
                }}
                onRenameRepo={onRenameCatalogRepo}
                onRemoveRepo={onRemoveCatalogRepo}
                onDeleteGroup={onDeleteCatalogGroup}
                onImportWorktrees={onImportWorktrees}
                onAddLocalRepo={async () => {
                  setReposDropdownOpen(false);
                  await openFolder();
                }}
              />
            </div>
          )}
        </div>

        <WorkspaceTabs
          workspaces={workspaces}
          activePath={activeWorkspacePath ?? (startup.restoring ? startup.session.active : null)}
          onSwitch={(p) => void switchWorkspace(p)}
          onClose={(p) => void closeWorkspace(p)}
          onCloseOthers={(p) => void closeOtherWorkspaces(p)}
          onRename={(p, alias, orig) =>
            setTabRenameModal({
              path: p,
              alias: alias ?? "",
              originalName: orig,
            })
          }
          onNew={() => void openFolder()}
        />

        <div
          className="h-full min-w-[48px] flex-1"
          data-tauri-drag-region
          onMouseDown={handleTitlebarMouseDown}
          onDoubleClick={() => void handleToggleMaximize()}
        />

        <button
          type="button"
          aria-label="命令面板"
          title="打开命令面板（双击 Shift）"
          className="mr-2 flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[10px] border border-transparent bg-vsc-panel px-2.5 text-[11.5px] text-vsc-fg-muted transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright [-webkit-app-region:no-drag]"
          onClick={() => setPaletteOpen(true)}
        >
          <CommandIcon size={13} strokeWidth={1.75} className="shrink-0" />
          <span>命令面板</span>
          <span className="ml-0.5 flex items-center gap-0.5" aria-hidden="true">
            <kbd className="rounded-md border border-vsc-border bg-vsc-titlebar px-1 py-[1px] font-mono text-[10px] leading-none text-vsc-fg-dim">Shift</kbd>
            <kbd className="rounded-md border border-vsc-border bg-vsc-titlebar px-1 py-[1px] font-mono text-[10px] leading-none text-vsc-fg-dim">Shift</kbd>
          </span>
        </button>

        <WindowControls />
      </header>

      {updater.bannerVisible && updater.info && (
        <UpdateBanner
          info={updater.info}
          status={updater.status}
          progress={updater.progress}
          onInstall={() => void updater.install()}
          onSkip={updater.skip}
          onDismiss={updater.dismiss}
        />
      )}

      <div className="flex min-h-0 flex-1 gap-1.5 overflow-hidden px-1.5 pb-1.5">
        {/* 左栏：图标功能导航（悬浮展示文字提示） */}
        <nav className="z-20 flex w-[50px] shrink-0 select-none flex-col items-center gap-1 overflow-y-auto rounded-[14px] border border-vsc-border bg-vsc-titlebar py-2 scrollbar-none">
          {NAV_ITEMS.map((item) => {
            const isActive = nav === item.id;
            const changesCount = status
              ? status.staged.length +
                status.unstaged.length +
                status.untracked.length
              : 0;
            const runningCount =
              item.id === "scripts"
                ? workspaceScriptRuns.filter((r) => r.status === "running").length
                : 0;
            const badge =
              item.id === "changes" && changesCount > 0
                ? {
                    text: changesCount > 999 ? "999+" : String(changesCount),
                    className: "bg-vsc-accent text-vsc-fg-on-accent",
                    hint: `${item.label} (${changesCount} 项变更)`,
                  }
                : item.id === "scripts" && runningCount > 0
                  ? {
                      text: String(runningCount),
                      className: "bg-vsc-git-added text-vsc-fg-on-status",
                      hint: `${item.label} (${runningCount} 个运行中)`,
                    }
                  : null;
            const tooltipText = badge?.hint ?? item.label;
            return (
              <button
                key={item.id}
                type="button"
                className={`group relative flex h-[40px] w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] border-0 transition-colors ${
                  isActive
                    ? "bg-vsc-active-inactive text-vsc-fg-bright shadow-vsc-highlight"
                    : "bg-transparent text-vsc-fg-dim hover:bg-vsc-hover hover:text-vsc-fg-bright"
                }`}
                aria-label={item.label}
                title={tooltipText}
                onClick={() => {
                  setFileHistory(null);
                  setNav(item.id);
                  if (item.id === "search") {
                    setGlobalSearchFocusNonce((n) => n + 1);
                  } else if (
                    item.id === "history" ||
                    item.id === "stash" ||
                    item.id === "scripts"
                  ) {
                    setActiveTabId(null);
                  }
                }}
              >
                <span className="relative flex items-center justify-center">
                  {item.icon}
                  {badge && (
                    <span
                      className={`absolute -right-2.5 -top-1.5 flex h-[14px] min-w-[14px] items-center justify-center rounded-full px-1 text-[9px] font-bold leading-none tabular-nums shadow-[0_0_0_1.5px_var(--color-vsc-sidebar)] ${badge.className}`}
                    >
                      {badge.text}
                    </span>
                  )}
                </span>
                <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden -translate-y-1/2 whitespace-nowrap rounded-lg border border-vsc-border-menu bg-vsc-elevated px-2 py-1 text-[11px] font-normal text-vsc-fg shadow-vsc-tooltip group-hover:block">
                  {tooltipText}
                </span>
              </button>
            );
          })}
          <div className="flex-1" />
          <button
            type="button"
            className="group relative flex h-[40px] w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] border-0 bg-transparent text-vsc-fg-dim transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
            title="打开仓库"
            onClick={() => void openFolder()}
          >
            <span className="flex items-center justify-center">
              <FolderOpen size={18} strokeWidth={1.75} />
            </span>
            <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden -translate-y-1/2 whitespace-nowrap rounded-lg border border-vsc-border-menu bg-vsc-elevated px-2 py-1 text-[11px] font-normal text-vsc-fg shadow-vsc-tooltip group-hover:block">
              打开仓库
            </span>
          </button>
          <button
            type="button"
            aria-label="系统设置"
            title="系统设置"
            className="group relative flex h-[40px] w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] border-0 bg-transparent text-vsc-fg-dim transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
            onClick={() => setSystemSettingsOpen(true)}
          >
            <span className="flex items-center justify-center">
              <SettingsIcon size={18} strokeWidth={1.75} />
            </span>
            <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden -translate-y-1/2 whitespace-nowrap rounded-lg border border-vsc-border-menu bg-vsc-elevated px-2 py-1 text-[11px] font-normal text-vsc-fg shadow-vsc-tooltip group-hover:block">
              系统设置
            </span>
          </button>
        </nav>

        <ResizableSplit
          id="workspace" orientation="horizontal" label="调整左侧栏宽度"
          defaultSize={320} unit="pixels" minFirstSize={280} minSecondSize={360}
          firstVisible={nav === "history" ? Boolean(status) : nav === "files" ? Boolean(activeWorkspacePath) : true}
          first={<>
        {/* 侧栏面板 */}
        {status && nav === "history" && (
          <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-vsc-border bg-vsc-sidebar">
            <CommitDetailSidebar
              detail={detail}
              onShowToast={showToast}
              loading={detailLoading}
              snapshot={snapshot}
              onToggleSnapshot={() => {
                if (!detail || detailLoading) return;
                setSnapshotOid(current => current ? null : detail.oid);
                setActiveTabId(null);
              }}
              selectedPath={
                activeTab?.kind === (snapshotOid ? "commit-preview" : "commit-diff") && activeTab.commitOid === (reviewingOid || detail?.oid)
                  ? activeTab.path
                  : snapshotOid ? null : selectedFile
              }
              onSelectFile={(path) => {
                const oid = reviewingOid || detail?.oid;
                if (!oid) return;
                if (snapshotOid) { openCommitPreviewTab(snapshotOid, path); return; }
                const f = detail?.files.find((cf) => cf.path === path);
                openCommitDiffTab(
                  oid,
                  path,
                  f?.status,
                  detail?.parents?.[0],
                );
              }}
              onCreateTag={(oid) => openCreateTagModal(oid)}
            />
          </aside>
        )}
        {nav === "changes" && (
          <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-vsc-border bg-vsc-sidebar">
            <SourceControlPanel
              operationRunning={operationRunning}
              noVerify={noVerify}
              onNoVerifyChange={setNoVerify}
              commitMessage={commitMessage}
              onCommitMessageChange={setCommitMessage}
              onCancelOperation={() => void api.cancelOperation().catch(handleError)}
              onContinueOperation={() => void withReload(async () => { await api.continueOperation(); })()}
              onAbortOperation={() => void withReload(async () => {
                await api.abortOperation();
                showToast("info", "已中止当前 Git 操作并恢复状态");
              })()}
              status={status}
              loading={loading}
              selectedPath={
                activeTab?.kind === "conflict-workspace"
                  ? conflictWorkspacePath ?? conflictMergeData[0]?.path ?? null
                  : activeTab?.kind === "workdir-diff"
                  ? activeTab.path
                  : (workdirSelection?.path ?? null)
              }
              onSelect={(p, a) => {
                const f = status
                  ? [
                      ...status.staged,
                      ...status.unstaged,
                      ...status.untracked,
                    ].find((item) => item.path === p)
                  : undefined;
                if (f?.status === "conflicted") {
                  void openConflictWorkspace(p);
                } else {
                  openWorkdirDiffTab(p, a, f?.status);
                }
              }}
              onStageFile={(p) => void onStageFile(p)}
              onResolveConflicts={path => void openConflictWorkspace(path)}
              onUnstageFile={(p) => void onUnstageFile(p)}
              onDiscardFile={(p, a) => void onDiscardFile(p, a)}
              onStagePaths={async (paths) => {
                await api.stagePaths(paths);
                await reloadAfterStaging();
              }}
              onUnstagePaths={async (paths) => {
                await api.unstagePaths(paths);
                await reloadAfterStaging();
              }}
              onDiscardPaths={async (paths) => {
                await api.discardPaths(paths);
                await reloadAfterStaging();
              }}
              onCleanUntrackedPaths={async (paths) => {
                await api.cleanUntrackedPaths(paths);
                await reloadAfterStaging();
              }}
              onDiscardAllUnstaged={async () => {
                await api.discardAllUnstaged();
                await reloadAfterStaging();
              }}
              onUnstageAll={async () => {
                await api.unstageAll();
                await reloadAfterStaging();
              }}
              onCleanAllUntracked={async () => {
                await api.cleanUntracked();
                await reloadAfterStaging();
              }}
              onCommit={doCommitWithMessage}
              onCommitAndPush={async (msg) => {
                if (!await doCommitWithMessage(msg)) return false;
                await onPush();
                return true;
              }}
              onAmend={(msg) => void doAmendWithMessage(msg)}
              onStageAllAndCommit={async (msg) => {
                await doStageAll();
                await doCommitWithMessage(msg);
              }}
              onStageAll={() => void doStageAll()}
              onRefresh={() => void refresh()}
              commitMenuEntries={commitMenu}
              onMenuCommand={runMenuCommand}
              onPush={onPush}
              syncLoading={syncLoading}
              onOpenFolder={() => void openFolder()}
              onOpenFile={(p) => openPreviewTab(p)}
              onRevealInExplorer={(p) => void api.revealInExplorer(p).catch(handleError)}
              onOpenTerminal={(p) => void api.openTerminal(p)}
              onAddToGitignore={async (p) => {
                await api.addToGitignore(p);
                showToast("info", `已添加 ${p} 至 .gitignore`);
                await reloadAfterStaging();
              }}
              onCopyPath={(text) => {
                void navigator.clipboard.writeText(text);
                showToast("info", "已复制路径至剪贴板");
              }}
            />
          </aside>
        )}
        {activeWorkspacePath && nav === "files" && (
          <ResizableSplit id="file-history" orientation="vertical" label="调整文件历史区域高度"
            defaultSize={68} unit="percent" minFirstSize={180} minSecondSize={130}
            firstVisible secondVisible={Boolean(fileHistory)}
            first={<aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-vsc-border bg-vsc-sidebar"><FileExplorerPanel
              workdir={repoPath}
              status={status}
              refreshSignal={explorerRefreshNonce}
              focusNonce={explorerSearchFocusNonce}
              onFocusSearchHandled={clearExplorerSearchFocus}
              selectedPath={
                activeTab?.kind === "preview"
                  ? activeTab.path
                  : (selectedPreviewFile ?? null)
              }
              onSelectFile={(p) => openPreviewTab(p)}
              onOpenFileExternal={(p) => {
                if (!repoPath) return;
                const full = `${repoPath}/${p}`;
                void api.openFile(full);
              }}
              onRevealInExplorer={(p) => {
                if (!repoPath) return;
                const full = `${repoPath}/${p}`;
                void api.revealInExplorer(full).catch(handleError);
              }}
              onCopyPath={(p) => {
                void navigator.clipboard.writeText(p);
                showToast("info", "已复制路径至剪贴板");
              }}
              onSearchInFile={(p) => {
                openGlobalSearch();
                if (!p) return;
                openPreviewTab(p);
                setGlobalSearchState((prev) => ({ ...prev, query: p.split("/").pop() ?? p }));
              }}
              onOpenTerminal={(p) => {
                if (!repoPath) return;
                void api.openTerminal(`${repoPath}/${p}`).catch(handleError);
              }}
              onCreateFile={explorerCreateFile}
              onCreateDir={explorerCreateDir}
              onRename={explorerRename}
              onDelete={explorerDelete}
              onCopyEntries={explorerCopy}
              onMoveEntries={explorerMove}
              onImportPaths={explorerImport}
              onPasteExternal={explorerPasteExternal}
              externalDrop={externalDrop}
              onExternalDropHandled={() => setExternalDrop(null)}
              operationRunning={operationRunning}
              actionsRef={explorerActionsRef}
            /></aside>}
            children={fileHistory && status ? <FileHistoryPanel
              key={JSON.stringify([fileHistory.workspace, fileHistory.path])}
              workspace={fileHistory.workspace} path={fileHistory.path}
              onBack={() => setFileHistory(null)}
              onSelect={(oid, versionPath) => openCommitPreviewTab(oid, versionPath)}
              onCompare={openFileVersionCompareTab}
            /> : null}
          />
        )}
        {nav === "search" && (
          <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-vsc-border bg-vsc-sidebar">
            <GlobalSearchPanel
              workdir={repoPath}
              searchState={globalSearchState}
              onSearchStateChange={setGlobalSearchState}
              activePath={
                activeTab?.kind === "preview"
                  ? activeTab.path
                  : (selectedPreviewFile ?? null)
              }
              activeLine={
                activeTab?.kind === "preview" ? activeTab.targetLine : undefined
              }
              focusNonce={globalSearchFocusNonce}
              onSelectMatch={(p, line, column, highlight) =>
                openPreviewTab(p, {
                  targetLine: line,
                  targetColumn: column,
                  searchHighlight: highlight,
                })
              }
              onCopyPath={(p) => {
                void navigator.clipboard.writeText(p);
                showToast("info", "已复制路径至剪贴板");
              }}
            />
          </aside>
        )}
        {nav === "stash" && (
          <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-vsc-border bg-vsc-sidebar">
            <StashPanel
              stashes={stashes}
              selectedStashOid={selectedStash?.oid ?? null}
              loading={stashesLoading}
              detail={stashDetail}
              detailLoading={stashDetailLoading}
              detailError={stashDetailError}
              selectedPath={selectedStashFile}
              onSelectFile={(path) => {
                if (!selectedStash) return;
                openStashDiffTab(selectedStash, path, stashDetail?.files.find(file => file.path === path)?.status);
              }}
              operationRunning={operationRunning}
              onPop={(index) => void onStashPop(index)}
              onApply={(index) => void onStashApply(index)}
              onDrop={setDeletingStashModal}
              onBranch={(stash) => {
                setBranchingStash(stash);
                setStashBranchInput(`stash-${stash.index}`);
              }}
              onRefresh={async () => {
                await loadStashes();
              }}
              onSelectStash={(s) => {
                setActiveTabId(null);
                void loadStashDetail(s);
              }}
              onClear={async () => { await onStashClear(); }}
            />
          </aside>
        )}
        {nav === "scripts" && (
          <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-vsc-border bg-vsc-sidebar">
            <ScriptsPanel
              workdir={repoPath}
              groups={scriptGroups}
              loading={scriptsLoading}
              runs={workspaceScriptRuns}
              activeRunId={activeRunId}
              onRefresh={() => void loadScripts()}
              onRunScript={(script) => void handleRunScript(script)}
              onStopRun={(runId) => void handleStopRun(runId)}
              onRestartScript={(script, prevId) =>
                void handleRestartScript(script, prevId)
              }
              onSelectRun={(runId) => {
                setActiveRunForWorkspace(repoPath, runId);
                setActiveTabId(null);
              }}
              onOpenConfigFile={(relPath) => {
                setNav("files");
                openPreviewTab(relPath);
              }}
              onOpenExternalTerminal={(cwdRel) => {
                if (!repoPath) return;
                const full = cwdRel === "." ? repoPath : `${repoPath}/${cwdRel}`;
                void api.openTerminal(full);
              }}
              onOpenTerminal={() => {
                setActiveTabId(null);
                setActiveRunForWorkspace(repoPath, null);
                void terminals.openTerminal();
              }}
            />
          </aside>
        )}

          </>}
        >
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-vsc-border bg-vsc-editor">
          {!status && activeWorkspacePath ? (
            <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 text-vsc-fg-muted">
              <strong className="text-vsc-fg">{workspaceInfo?.branch ?? workspaceInfo?.summary.name ?? activeWorkspacePath}</strong>
              <span className="break-all">{activeWorkspacePath}</span>
              <span>{loading ? "正在读取 Git 文件状态…" : "Git 状态读取未完成，可点击刷新重试"}</span>
              {!loading && <button type="button" onClick={() => void refresh().catch(handleError)}>重新读取状态</button>}
            </div>
          ) : !status ? (
            <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto bg-vsc-editor px-8 py-10 text-center">
              <img src="/app-logo.png" alt={`${APP_NAME} Logo`} className="mb-5 h-24 w-24 rounded-[22px] object-contain" draggable={false} />
              <h1 className="m-0 text-[28px] font-semibold tracking-tight text-vsc-fg-bright">
                {startup.restoring ? "正在恢复工作区…" : APP_NAME}
              </h1>
              <p className="mt-1.5 mb-5 text-[13px] text-vsc-fg-muted">
                {startup.restoring ? startup.attempting : APP_TAGLINE}
              </p>
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-vsc-accent bg-vsc-accent px-4 py-1.5 text-[12.5px] font-medium text-vsc-fg-on-accent transition-colors hover:border-vsc-accent-hover hover:bg-vsc-accent-hover"
                onClick={() => void openFolder()}
              >
                打开本地仓库…
              </button>
              {catalog.length > 0 && (
                <div className="mt-8 w-full max-w-[780px] text-left">
                  <div className="mb-3 flex items-center justify-between text-[12px] font-semibold text-vsc-fg-muted">
                    <span>已管理的工作区与项目分组</span>
                    <button
                      type="button"
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-[11.5px] font-normal text-vsc-fg-muted transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
                      onClick={() => {
                        void loadCatalog();
                        setReposDropdownOpen(true);
                      }}
                    >
                      <span>进入管理中心</span>
                      <FolderGit2 size={13} strokeWidth={1.75} />
                    </button>
                  </div>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2.5">
                    {catalog.slice(0, 8).map((repo) => (
                      <div
                        key={repo.path}
                        className="group cursor-pointer rounded-xl border border-vsc-fg-bright/5 bg-vsc-sidebar p-3.5 transition-colors hover:border-vsc-fg-bright/10 hover:bg-vsc-hover"
                        onClick={() => void switchWorkspace(repo.path)}
                      >
                        <div className="flex items-center gap-2">
                          <span className="flex shrink-0 items-center text-vsc-fg-muted group-hover:text-vsc-fg">
                            {repo.worktree_count > 1 ? (
                              <GitFork size={14} strokeWidth={1.75} />
                            ) : (
                              <Folder size={14} strokeWidth={1.75} />
                            )}
                          </span>
                          <span
                            className="min-w-0 flex-1 truncate text-[13px] font-medium text-vsc-fg group-hover:text-vsc-fg-bright"
                            title={repo.display_name}
                          >
                            {repo.display_name}
                          </span>
                          <span className="shrink-0 rounded-lg border border-vsc-border-strong bg-vsc-elevated px-1.5 py-[1px] text-[10.5px] text-vsc-fg-muted">
                            {repo.group}
                          </span>
                        </div>
                        <div
                          className="mt-1.5 truncate font-mono text-[11px] text-vsc-fg-dim"
                          title={repo.path}
                        >
                          {repo.path}
                        </div>
                        {repo.current_branch && (
                          <div className="mt-1.5 inline-flex items-center gap-1 font-mono text-[11px] text-vsc-git-added">
                            <GitBranch size={12} strokeWidth={1.75} />
                            <span>{repo.current_branch}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <p className="mt-7 text-[12px] text-vsc-fg-dim">
                打开后默认显示文件目录；提交历史、工作区变更、diff、分支、脚本都可随时切换
              </p>
            </div>
          ) : (
            <>
              {/* VS Code 风格全局多标签页栏与层级面包屑 */}
              {(activeTab !== null || nav !== "history") && nav !== "scripts" && <EditorTabBar
                tabs={tabs.map(tab => {
                  const editable = tab.kind === "preview" || (tab.kind === "workdir-diff" && tab.workdirArea !== "staged");
                  const doc = editable && repoPath ? getDocument(repoPath, tab.path) : undefined;
                  return {...tab, isDirty: doc?.dirty, isReadOnly: editable ? Boolean(doc?.disk.read_only_reason || doc?.disk.content === null) : true};
                })}
                activeTabId={activeTabId}
                showHistoryAction={activeTab !== null && nav === "history"}
                onShowHistory={() => { if (activeTabId) void closeTab(activeTabId, true); }}
                onSelectTab={setActiveTabId}
                onCloseTab={closeTab}
                onCloseOtherTabs={closeOtherTabs}
                onCloseTabsToRight={closeTabsToRight}
                onCloseAllTabs={closeAllTabs}
                onCreateUntitled={nav === "files" && repoPath ? createUntitledTab : undefined}
                onCopyPath={(p) => {
                  void navigator.clipboard.writeText(p);
                  showToast("info", "已复制路径至剪贴板");
                }}
                onRevealInExplorer={(p) => {
                  if (!repoPath) return;
                  void api.revealInExplorer(`${repoPath}/${p}`).catch(handleError);
                }}
              />}

              {conflictWorkspaceOpen && <div className={activeTab?.kind === "conflict-workspace" ? "flex min-h-0 min-w-0 flex-1" : "hidden"}>
                <Suspense fallback={<div className="p-4 text-[13px] text-vsc-fg-muted">正在打开冲突工作区…</div>}>
                  <ConflictWorkspace
                    key={repoPath}
                    workspace={status?.workdir ?? ""}
                    files={conflictMergeData}
                    initialPath={conflictWorkspacePath}
                    onSelectFile={setConflictWorkspacePath}
                    loading={conflictMergeLoading}
                    error={conflictMergeError}
                    operation={status?.operation ?? null}
                    onApply={applyConflictMerge}
                    onReload={loadConflictWorkspace}
                    onContinue={continueOperationFromConflicts}
                    closeGuard={conflictCloseGuard}
                    onClose={() => { conflictCloseGuard.current = async () => true; void closeTab("conflict-workspace"); }}
                  />
                </Suspense>
              </div>}
              {activeTab ? (
                activeTab.kind === "preview" || activeTab.kind === "commit-preview" ? (
                  <FilePreviewPage
                    refreshNonce={activeTab.kind === "preview" ? explorerRefreshNonce : 0}
                    commitOid={activeTab.kind === "commit-preview" ? activeTab.commitOid : undefined}
                    key={activeTab.id}
                    path={activeTab.path}
                    activeTab={activeTab}
                    workdir={repoPath}
                    onOpenWorkdirFile={openPreviewTab}
                    onOpenFileHistory={openFileHistory}
                    onOpenCommit={openBlameCommit}
                    onNavigateFile={activeTab.kind === "preview" && !activeTab.untitled && nav === "files" ? openPreviewTab : undefined}
                    onOpenImport={activeTab.kind === "preview" && !activeTab.untitled ? openPreviewTab : undefined}
                    onOpenFileExternal={(p) => {
                      if (!repoPath) return;
                      const full = `${repoPath}/${p}`;
                      void api.openFile(full);
                    }}
                    onShowToast={showToast}
                  />
                ) : activeTab.kind === "workdir-diff" ? (
                  <WorkdirDiffTabs
                    tabs={tabs.filter((tab) => tab.kind === "workdir-diff")}
                    activeId={activeTab.id}
                    render={(tab) => (
                      <SideBySideDiff
                        key={tab.id}
                        isActive={tab.id === activeTab.id}
                        pair={tabPairs[tab.id] ?? (workdirPair?.path === tab.path ? workdirPair : null)}
                        loading={!!tabLoadingMap[tab.id] || (diffLoading && !tabPairs[tab.id])}
                        area={tab.workdirArea || selectedArea}
                        activeTab={tab.id === activeTab.id ? tab : null}
                        workdir={repoPath}
                        selectedHunkIndex={tab.id === activeTab.id ? commandHunk?.index : undefined}
                        onSelectHunk={(index, expectedVersion) => setCurrentHunk({
                          tabId: tab.id, path: tab.path, area: tab.workdirArea!, index, expectedVersion,
                        })}
                        onStageHunk={
                          (tab.workdirArea || selectedArea) === "unstaged" || (tab.workdirArea || selectedArea) === "untracked"
                            ? (i) => onStageHunk(i)
                            : undefined
                        }
                        onUnstageHunk={
                          (tab.workdirArea || selectedArea) === "staged"
                            ? (i) => onUnstageHunk(i)
                            : undefined
                        }
                        onDiscardHunk={
                          (tab.workdirArea || selectedArea) === "unstaged"
                            ? (i) => onDiscardHunk(i)
                            : undefined
                        }
                        onStageFile={
                          (tab.workdirArea || selectedArea) === "unstaged"
                            ? () => void onStageFile(tab.path)
                            : undefined
                        }
                        onOpenConflictWorkspace={() => void openConflictWorkspace()}
                        onResolveConflict={async (blockIndex, expectedStartLine, resolution) => {
                          // 与合并工作区共用同一个后端入口：解决该块后如果文件内已
                          // 没有冲突标记，就顺手暂存，让文件离开冲突状态。
                          await api.resolveConflict(
                            tab.path,
                            blockIndex,
                            expectedStartLine,
                            resolution,
                          );
                          const pair = await api.workdirFilePair(tab.path, "unstaged");
                          if (pair.conflict_blocks.length === 0) {
                            await api.stageFile(tab.path);
                          }
                          await refreshCtx();
                        }}
                        onUnstageFile={
                          (tab.workdirArea || selectedArea) === "staged"
                            ? () => void onUnstageFile(tab.path)
                            : undefined
                        }
                        onDiscardFile={
                          (tab.workdirArea || selectedArea) === "unstaged"
                            ? () => void onDiscardFile(tab.path, "unstaged")
                            : undefined
                        }
                        onPrevFile={onPrevFile}
                        onNextFile={onNextFile}
                        hasPrevFile={hasPrevFile}
                        hasNextFile={hasNextFile}
                        onOpenFile={() => openPreviewTab(tab.path)}
                        onOpenImport={openPreviewTab}
                        onShowToast={showToast}
                        onCopyPath={() => {
                          void navigator.clipboard.writeText(tab.path);
                          showToast("info", "已复制路径至剪贴板");
                        }}
                      />
                    )}
                  />
                ) : activeTab.kind === "commit-diff" ? (
                  <SideBySideDiff
                    key={activeTab.id}
                    pair={tabPairs[activeTab.id] ?? null}
                    loading={!!tabLoadingMap[activeTab.id]}
                    activeTab={activeTab}
                    workdir={repoPath}
                    onOpenFile={() => openPreviewTab(activeTab.path)}
                    onOpenImport={openPreviewTab}
                    onShowToast={showToast}
                    onCopyPath={() => {
                      void navigator.clipboard.writeText(activeTab.path);
                      showToast("info", "已复制路径至剪贴板");
                    }}
                  />
                ) : activeTab.kind === "commit-version-diff" ? (
                  <SideBySideDiff
                    key={activeTab.id}
                    pair={tabPairs[activeTab.id] ?? null}
                    loading={!!tabLoadingMap[activeTab.id]}
                    activeTab={activeTab}
                    workdir={repoPath}
                    onOpenFile={() => openPreviewTab(activeTab.path)}
                    onOpenImport={openPreviewTab}
                    onShowToast={showToast}
                    onCopyPath={() => { void navigator.clipboard.writeText(activeTab.path); showToast("info", "已复制路径至剪贴板"); }}
                  />
                ) : activeTab.kind === "stash-diff" ? (
                  <SideBySideDiff
                    key={activeTab.id}
                    pair={tabPairs[activeTab.id] ?? null}
                    loading={!!tabLoadingMap[activeTab.id]}
                    activeTab={activeTab}
                    workdir={repoPath}
                    onOpenFile={() => openPreviewTab(activeTab.path)}
                    onOpenImport={openPreviewTab}
                    onShowToast={showToast}
                    onCopyPath={() => {
                      void navigator.clipboard.writeText(activeTab.path);
                      showToast("info", "已复制路径至剪贴板");
                    }}
                  />
                ) : null
              ) : (
                /* 当没有任何激活标签时，根据左侧导航呈现对应全景视图 */
                nav === "stash" ? (
                  <StashReviewPage
                    stash={selectedStash}
                    detailLoading={stashDetailLoading}
                    empty={stashDetail?.files.length === 0}
                    error={stashDetailError}
                  />
                ) : nav === "files" ? (
                  <FilePreviewPage
                    refreshNonce={explorerRefreshNonce}
                    path={null}
                    onOpenFileHistory={openFileHistory}
                    onOpenCommit={openBlameCommit}
                    onOpenFileExternal={(p) => {
                      if (!repoPath) return;
                      void api.openFile(`${repoPath}/${p}`);
                    }}
                    onShowToast={showToast}
                  />
                ) : nav === "search" ? (
                  <div className="flex flex-1 select-none flex-col items-center justify-center bg-vsc-editor px-6 text-center">
                    <Search
                      size={42}
                      className="mb-3 text-vsc-fg-dim opacity-55"
                    />
                    <h3 className="m-0 mb-1.5 text-[14px] font-medium text-vsc-fg">
                      全局文件内容搜索
                    </h3>
                    <p className="m-0 max-w-[360px] text-[12px] leading-relaxed text-vsc-fg-dim">
                      在左侧输入关键词或正则表达式检索全仓库文件内容（Ctrl+Shift+F），点击命中行即可直接打开预览并定位到目标代码行。
                    </p>
                  </div>
                ) : nav === "scripts" ? (
                  <ScriptRunnerConsole
                    runs={workspaceScriptRuns}
                    activeRunId={activeRunId}
                    workspace={repoPath}
                    quickScripts={scriptGroups.flatMap((g) => g.scripts)}
                    onSelectRun={(runId) => {
                      terminals.selectScriptRun();
                      setActiveRunForWorkspace(repoPath, runId);
                    }}
                    onStopRun={(runId) => void handleStopRun(runId)}
                    onRestartRun={(run) =>
                      void handleRestartScript(
                        run.script,
                        run.status === "running" ? run.run_id : undefined,
                      )
                    }
                    onClearLogs={handleClearScriptLogs}
                    onCloseRunTab={handleCloseScriptRunTab}
                    onRunQuickScript={(s) => void handleRunScript(s)}
                    terminals={terminals.terminals}
                    activeTerminalId={terminals.activeTerminalId}
                    api={api}
                    onSelectTerminal={(terminalId) => {
                      setActiveRunForWorkspace(repoPath, null);
                      terminals.selectTerminal(terminalId);
                    }}
                    onCloseTerminal={terminals.closeTerminal}
                    onOpenTerminal={() => {
                      setActiveRunForWorkspace(repoPath, null);
                      void terminals.openTerminal();
                    }}
                    onTerminalCopied={() => showToast("info", "已复制到剪贴板")}
                  />
                ) : nav === "changes" ? (
                  <div className="flex flex-1 select-none flex-col items-center justify-center bg-vsc-editor px-6 text-center">
                    <FileDiff
                      size={42}
                      className="mb-3 text-vsc-fg-dim opacity-55"
                    />
                    <h3 className="m-0 mb-1.5 text-[14px] font-medium text-vsc-fg">
                      工作区对比
                    </h3>
                    <p className="m-0 text-[12px] text-vsc-fg-dim">
                      请在左侧变更列表中选择文件以开启对比标签页
                    </p>
                  </div>
                ) : (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-vsc-editor">
                    {/* 提交图顶部范围筛选与搜索工具栏 */}
                    <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 bg-vsc-sidebar px-3">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {/* 分支范围下拉选择器 */}
                        <div className="relative" ref={historyScopeRef}>
                          <button
                            type="button"
                            className={`flex h-[24px] cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-[11.5px] transition-colors ${
                              historyScopeOpen
                                ? "border-vsc-border-strong bg-vsc-input text-vsc-fg-bright"
                                : "border-vsc-border-strong bg-vsc-elevated text-vsc-fg hover:border-vsc-border-strong hover:bg-vsc-hover hover:text-vsc-fg-bright"
                            }`}
                            title="筛选提交历史的分支范围"
                            onClick={() => {
                              setHistoryScopeOpen((v) => !v);
                            }}
                          >
                            {historyBranchScope === "__ALL__" ? (
                              <Globe size={13} className="shrink-0 text-vsc-fg-dim" />
                            ) : (
                              <GitBranch size={13} className="shrink-0 text-vsc-fg-dim" />
                            )}
                            <span className="max-w-[200px] truncate">{historyScopeLabel}</span>
                            <ChevronDown size={12} className="shrink-0 text-vsc-fg-dim" />
                          </button>

                          {historyScopeOpen && (
                            <div className="absolute left-0 top-full z-40 mt-1 flex max-h-[420px] w-[300px] flex-col overflow-hidden rounded-[14px] border border-vsc-fg-bright/10 bg-vsc-elevated text-vsc-fg shadow-vsc-dialog">
                              <div className="p-1.5">
                                <input
                                  type="text"
                                  autoFocus
                                  value={historyScopeQuery}
                                  onChange={(e) => setHistoryScopeQuery(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape") {
                                      e.stopPropagation();
                                      setHistoryScopeOpen(false);
                                    }
                                  }}
                                  placeholder="筛选分支范围…"
                                  className="w-full rounded-lg border border-vsc-border-strong bg-vsc-input px-2 py-1 text-[11.5px] text-vsc-fg placeholder:text-vsc-fg-dim focus:border-vsc-accent focus:outline-none"
                                />
                              </div>
                              <div className="min-h-0 flex-1 overflow-y-auto py-1">
                                <button
                                  type="button"
                                  className={`mx-1.5 flex w-[calc(100%-12px)] cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-vsc-hover ${
                                    historyBranchScope === "HEAD"
                                      ? "bg-vsc-selection text-vsc-fg-bright"
                                      : "text-vsc-fg"
                                  }`}
                                  onClick={() => void handleSelectHistoryScope("HEAD")}
                                >
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    <GitBranch size={12} className="shrink-0 text-vsc-fg-dim" />
                                    <span className="truncate">
                                      当前分支{status?.branch ? ` (${status.branch})` : " (HEAD)"}
                                    </span>
                                  </span>
                                  {historyBranchScope === "HEAD" && (
                                    <Check size={12} className="shrink-0 text-vsc-accent-fg" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className={`mx-1.5 flex w-[calc(100%-12px)] cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-vsc-hover ${
                                    historyBranchScope === "__ALL__"
                                      ? "bg-vsc-selection text-vsc-fg-bright"
                                      : "text-vsc-fg"
                                  }`}
                                  onClick={() => void handleSelectHistoryScope("__ALL__")}
                                >
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    <Globe size={12} className="shrink-0 text-vsc-fg-dim" />
                                    <span className="truncate">全部分支 (本地 + 远程)</span>
                                  </span>
                                  {historyBranchScope === "__ALL__" && (
                                    <Check size={12} className="shrink-0 text-vsc-accent-fg" />
                                  )}
                                </button>

                                {scopeBranches.local.length > 0 && (
                                  <>
                                    <div className="mt-1 px-2.5 py-1 text-[10.5px] font-medium text-vsc-fg-dim">
                                      本地分支 ({scopeBranches.local.length})
                                    </div>
                                    {scopeBranches.local.map((b) => {
                                      const active = historyBranchScope === b.name;
                                      return (
                                        <button
                                          key={`local-${b.name}`}
                                          type="button"
                                          className={`flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1 text-left text-[12px] transition-colors hover:bg-vsc-hover ${
                                            active ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg"
                                          }`}
                                          onClick={() => void handleSelectHistoryScope(b.name)}
                                        >
                                          <span className="flex min-w-0 items-center gap-1.5">
                                            <GitBranch size={12} className="shrink-0 text-vsc-fg-dim" />
                                            <span className="truncate font-mono text-[11.5px]">{b.name}</span>
                                          </span>
                                          {active && (
                                            <Check size={12} className="shrink-0 text-vsc-accent-fg" />
                                          )}
                                        </button>
                                      );
                                    })}
                                  </>
                                )}

                                {scopeBranches.remote.length > 0 && (
                                  <>
                                    <div className="mt-1 px-2.5 py-1 text-[10.5px] font-medium text-vsc-fg-dim">
                                      远程分支 ({scopeBranches.remote.length})
                                    </div>
                                    {scopeBranches.remote.map((b) => {
                                      const active = historyBranchScope === b.name;
                                      return (
                                        <button
                                          key={`remote-${b.name}`}
                                          type="button"
                                          className={`flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1 text-left text-[12px] transition-colors hover:bg-vsc-hover ${
                                            active ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg"
                                          }`}
                                          onClick={() => void handleSelectHistoryScope(b.name)}
                                        >
                                          <span className="flex min-w-0 items-center gap-1.5">
                                            <Globe size={12} className="shrink-0 text-vsc-fg-dim" />
                                            <span className="truncate font-mono text-[11.5px]">{b.name}</span>
                                          </span>
                                          {active && (
                                            <Check size={12} className="shrink-0 text-vsc-accent-fg" />
                                          )}
                                        </button>
                                      );
                                    })}
                                  </>
                                )}
                              </div>
                            </div>
                          )}
                        </div>

                      </div>

                      {/* 右侧：提交筛选输入框 + 刷新按钮 */}
                      <div className="flex shrink-0 items-center gap-1.5">
                        <div className="relative flex w-[225px] items-center">
                          <Search
                            size={12}
                            className="pointer-events-none absolute left-2 text-vsc-fg-dim"
                          />
                          <input
                            type="text"
                            value={historyFilterQuery}
                            onChange={(e) => {
                              const next = e.target.value;
                              setHistoryFilterQuery(next);
                              scheduleHistorySearch(next);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void runHistorySearch(historyFilterQuery);
                              } else if (
                                e.key === "Escape" &&
                                (historyFilterQuery || appliedHistoryQuery)
                              ) {
                                e.stopPropagation();
                                setHistoryFilterQuery("");
                                void runHistorySearch("");
                              }
                            }}
                            placeholder="搜索提交、作者或哈希（Enter 立即）…"
                            className="h-[24px] w-full rounded-lg border border-vsc-border-strong bg-vsc-input pl-6 pr-10 text-[11.5px] text-vsc-fg placeholder:text-vsc-fg-dim focus:border-vsc-accent focus:outline-none"
                          />
                          {(isHistoryDebouncePending ||
                            (historyLoading && Boolean(appliedHistoryQuery))) && (
                            <RefreshCw
                              size={11}
                              className="pointer-events-none absolute right-6 animate-spin text-vsc-fg-dim"
                            />
                          )}
                          {(historyFilterQuery || appliedHistoryQuery) && (
                            <button
                              type="button"
                              aria-label="清空筛选"
                              title="清空筛选"
                              className="absolute right-1.5 flex h-[16px] w-[16px] cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-vsc-fg-dim hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
                              onClick={() => {
                                setHistoryFilterQuery("");
                                void runHistorySearch("");
                              }}
                            >
                              <X size={11} />
                            </button>
                          )}
                        </div>
                        {appliedHistoryQuery && (
                          <span className="text-[11px] tabular-nums text-vsc-fg-dim">
                            命中 {commits.length}
                            {hasMore ? "+" : ""} 条
                          </span>
                        )}
                        <CommitStatistics
                          key={status.workdir}
                          api={api}
                          branch={historyBranchScope}
                          scopeLabel={historyScopeLabel}
                          query={historyFilterQuery.trim()}
                        />
                        <IconButton
                          tooltip="刷新提交历史"
                          size="sm"
                          variant="ghost"
                          disabled={historyLoading}
                          onClick={() => void loadHistory(0, false)}
                          icon={
                            <RefreshCw
                              size={13}
                              className={historyLoading ? "animate-spin" : ""}
                            />
                          }
                        />
                      </div>
                    </div>

                    <CommitList
                      key={status.workdir}
                      commits={commits}
                      selectedOid={selectedOid}
                      loading={historyLoading}
                      hasMore={hasMore}
                      searchQuery={appliedHistoryQuery}
                      initialScrollTop={graphScrollTopRef.current}
                      onScrollTopChange={(top) => {
                        graphScrollTopRef.current = top;
                      }}
                      onSelect={(oid) => void loadCommitDetail(oid, false)}
                      onDoubleClick={(oid) => void loadCommitDetail(oid, true)}
                      onLoadMore={() => void loadHistory(commits.length, true)}
                    />
                  </div>
                )
              )}
            </>
          )}
        </section>
        </ResizableSplit>
      </div>

      {tagManagerOpen && status && <TagManagerDialog
        key={status.workdir}
        tags={tags}
        loading={tagsLoading}
        onClose={() => setTagManagerOpen(false)}
        onRefresh={async () => { await loadTags(); }}
        onRequestCreateTag={() => {
          openCreateTagModal();
        }}
        onRequestDeleteTag={tag => {
          setDeletingTagModal(tag);
          setDeleteTagRemote(false);
        }}
        onRequestBranchFromTag={tag => {
          openBranchFromTagModal(tag);
        }}
        onPushTag={onPushTag}
        onPushAllTags={onPushAllTags}
        onCheckoutTag={onCheckoutTag}
        onSelectCommit={oid => {
          setTagManagerOpen(false);
          setNav("history");
          setActiveTabId(null);
          void loadCommitDetail(oid, false);
        }}
      />}

      <BranchQuickPick
        open={branchQuickPickOpen}
        mode={branchQuickPickMode}
        branches={branches}
        currentBranch={status?.branch ?? null}
        loading={branchesLoading}
        onClose={() => setBranchQuickPickOpen(false)}
        mergeDisabledReason={gitCommandAvailability("git.mergeBranch", ctx)}
        onMergeBranch={sourceRef => {
          setBranchQuickPickOpen(false);
          if (repoPath && status?.branch) setMergeDialog({ workspace: repoPath, client: api, targetBranch: status.branch, sourceRef });
        }}
        onRefresh={async () => {
          await loadBranches();
        }}
        onCheckout={(name) => onCheckoutBranch(name)}
        onCreateBranch={(name, co) => onCreateBranch(name, co)}
        onCreateAndCheckout={(name) => onCreateBranch(name, true)}
        onRenameBranch={(oldName, newName) => onRenameBranch(oldName, newName)}
        onDeleteBranch={(name, force, deleteRemote) =>
          onDeleteBranch(name, force, deleteRemote)
        }
      />

      <CommandPalette
        open={paletteOpen}
        registry={registry}
        ctx={ctx}
        onClose={() => setPaletteOpen(false)}
        onError={(m) => showToast("error", m)}
        onInspectCommand={id => { if (status && id.startsWith("git.stash")) void ensureStashes(); }}
        renderAction={renderPaletteAction}
      />
      {worktreeDialog && <CreateWorktreeDialog
        workspace={worktreeDialog.workspace}
        client={worktreeDialog.client}
        activeWorkspace={repoPath}
        onClose={() => setWorktreeDialog(null)}
        onCreated={result => {
          void loadCatalog();
          if (worktreeDialog.client.isCurrent()) void loadBranches();
          showToast("info", `工作树已创建：${result.branch} · ${result.path}`);
        }}
        onOpen={path => openWorkspace(path, true)}
      />}
      {mergeDialog && <MergeBranchDialog
        workspace={mergeDialog.workspace}
        client={mergeDialog.client}
        targetBranch={mergeDialog.targetBranch}
        sourceRef={mergeDialog.sourceRef}
        activeWorkspace={repoPath}
        onClose={() => setMergeDialog(null)}
        onUpdated={() => {
          void loadCatalog();
          if (mergeDialog.client.isCurrent()) {
            void Promise.all([refreshCtx(), loadBranches(), loadHistory(0, false), api.listWorkspaces().then(setWorkspaces)]).catch(handleError);
          }
        }}
        onResolve={() => { setNav("changes"); void openConflictWorkspace(); }}
        onShowChanges={() => setNav("changes")}
        onOpenOrigin={() => openWorkspace(mergeDialog.workspace, true)}
      />}
      {remoteDialog && (() => {
        const Dialog = remoteDialog.action.startsWith("pull") || remoteDialog.action === "sync" ? PullDialog : PushDialog;
        return <Dialog
          key={`${remoteDialog.workspace}:${remoteDialog.action}`}
          {...remoteDialog}
          activeWorkspace={repoPath}
          onClose={() => setRemoteDialog(null)}
          onUpdated={() => {
            void loadCatalog();
            if (remoteDialog.client.isCurrent()) void reloadAfterWrite().catch(handleError);
          }}
          onResolve={() => { setNav("changes"); void openConflictWorkspace(); }}
          onShowChanges={() => setNav("changes")}
          onOpenOrigin={() => openWorkspace(remoteDialog.workspace, true)}
        />;
      })()}
      {fileActionPicker && status && <GitFileActionPicker
        key={`${repoPath}:${fileActionPicker}`}
        action={fileActionPicker}
        files={fileActionCandidates(status, fileActionPicker)}
        onApply={files => applyFileAction(fileActionPicker, files)}
        onClose={() => setFileActionPicker(null)}
      />}

      {/* Tab 右键重命名别名弹窗 */}
      {tabRenameModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-vsc-backdrop-strong backdrop-blur-[1px]"
          onClick={() => setTabRenameModal(null)}
        >
          <div
            className="w-[440px] max-w-[92vw] rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated p-6 text-vsc-fg shadow-vsc-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 text-[14px] font-semibold text-vsc-fg-bright">
              重命名工作区别名
            </div>
            <p className="mb-3 text-[12.5px] leading-relaxed text-vsc-fg-muted">
              自定义在顶栏 Tab 和仓库列表中显示的名称。
            </p>
            <div className="mb-3 flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-vsc-fg-muted">
                原始目录名
              </label>
              <input
                type="text"
                disabled
                className="h-[28px] rounded-lg border border-vsc-border-strong bg-vsc-editor px-2.5 text-[12.5px] text-vsc-fg-dim outline-none disabled:cursor-not-allowed"
                value={tabRenameModal.originalName}
              />
            </div>
            <div className="mb-3 flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-vsc-fg-muted">
                显示别名 (留空恢复为原始目录名)
              </label>
              <input
                type="text"
                autoFocus
                className="h-[30px] rounded-lg border border-vsc-fg-bright/10 bg-vsc-input px-2.5 text-[12.5px] text-vsc-fg placeholder-vsc-fg-dim outline-none transition-colors focus:border-vsc-accent"
                placeholder={tabRenameModal.originalName}
                value={tabRenameModal.alias}
                onChange={(e) =>
                  setTabRenameModal({
                    ...tabRenameModal,
                    alias: e.target.value,
                  })
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void onRenameCatalogRepo(
                      tabRenameModal.path,
                      tabRenameModal.alias.trim() || null,
                    );
                    setTabRenameModal(null);
                  }
                  if (e.key === "Escape") setTabRenameModal(null);
                }}
              />
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-fg-bright/[0.04] px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
                onClick={() => setTabRenameModal(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-accent px-3.5 py-1.5 text-[12px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover"
                onClick={() => {
                  void onRenameCatalogRepo(
                    tabRenameModal.path,
                    tabRenameModal.alias.trim() || null,
                  );
                  setTabRenameModal(null);
                }}
              >
                保存别名
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 基于 Stash 检出新分支弹窗 */}
      {branchingStash && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-vsc-backdrop-strong backdrop-blur-[1px]"
          onClick={() => setBranchingStash(null)}
        >
          <div
            className="w-[440px] max-w-[92vw] rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated p-6 text-vsc-fg shadow-vsc-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 text-[14px] font-semibold text-vsc-fg-bright">
              基于储藏检出新分支
            </div>
            <p className="mb-3 text-[12.5px] leading-relaxed text-vsc-fg-muted">
              将以 <strong className="text-vsc-fg-bright">stash@{`{${branchingStash.index}}`}</strong> 所保存的基底提交创建并切换到新分支，自动应用该储藏并将其安全移出储藏栈：
            </p>
            <div className="mb-3 flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-vsc-fg-muted">
                新分支名称
              </label>
              <input
                autoFocus
                type="text"
                className="h-[30px] rounded-lg border border-vsc-fg-bright/10 bg-vsc-input px-2.5 text-[12.5px] text-vsc-fg placeholder-vsc-fg-dim outline-none transition-colors focus:border-vsc-accent"
                placeholder="例如 feature/restore-wip"
                value={stashBranchInput}
                onChange={(e) => setStashBranchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && stashBranchInput.trim()) {
                    const b = stashBranchInput.trim();
                    const idx = branchingStash.index;
                    setBranchingStash(null);
                    setStashBranchInput("");
                    void onStashBranch(b, idx);
                  }
                  if (e.key === "Escape") setBranchingStash(null);
                }}
              />
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-fg-bright/[0.04] px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
                onClick={() => setBranchingStash(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-accent px-3.5 py-1.5 text-[12px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
                disabled={!stashBranchInput.trim()}
                onClick={() => {
                  const b = stashBranchInput.trim();
                  const idx = branchingStash.index;
                  setBranchingStash(null);
                  setStashBranchInput("");
                  void onStashBranch(b, idx);
                }}
              >
                创建并检出分支
              </button>
            </div>
          </div>
        </div>
      )}


      {/* 丢弃单个 Stash 确认弹窗 */}
      {deletingStashModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-vsc-backdrop-strong backdrop-blur-[1px]"
          onClick={() => setDeletingStashModal(null)}
        >
          <div
            className="w-[440px] max-w-[92vw] rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated p-6 text-vsc-fg shadow-vsc-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 text-[14px] font-semibold text-vsc-fg-bright">
              丢弃储藏记录
            </div>
            <p className="mb-2 text-[12.5px] leading-relaxed text-vsc-fg">
              确定要永久丢弃 <strong className="text-vsc-fg-bright">stash@{`{${deletingStashModal.index}}`}</strong> 吗？
            </p>
            <p className="mb-3 text-[12px] leading-relaxed text-vsc-fg-muted">
              说明：{deletingStashModal.message || "（无说明）"}
              <br />
              此操作将直接从储藏栈中清除该快照且<strong className="text-vsc-danger-fg">不可撤销</strong>。
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-fg-bright/[0.04] px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
                onClick={() => setDeletingStashModal(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-vsc-git-deleted bg-vsc-git-deleted px-3.5 py-1.5 text-[12px] font-medium text-vsc-fg-on-danger transition-colors hover:border-vsc-danger hover:bg-vsc-danger"
                onClick={async () => {
                  const idx = deletingStashModal.index;
                  setDeletingStashModal(null);
                  await onStashDrop(idx);
                }}
              >
                确定丢弃 (Drop)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 新建标签弹窗 */}
      {creatingTagModal.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-vsc-backdrop-strong backdrop-blur-[1px]"
          onClick={() => setCreatingTagModal({ open: false })}
        >
          <div
            className="w-[440px] max-w-[92vw] rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated p-6 text-vsc-fg shadow-vsc-dialog"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") setCreatingTagModal({ open: false });
            }}
          >
            <div className="mb-3 text-[14px] font-semibold text-vsc-fg-bright">
              新建标签 (Tag)
            </div>
            <div className="mb-3 flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-vsc-fg-muted">
                标签名称 *
              </label>
              <input
                autoFocus
                type="text"
                className="h-[30px] rounded-lg border border-vsc-fg-bright/10 bg-vsc-input px-2.5 text-[12.5px] text-vsc-fg placeholder-vsc-fg-dim outline-none transition-colors focus:border-vsc-accent"
                placeholder="例如: v1.0.0 或 release/v2.1"
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newTagName.trim()) {
                    void onCreateTagSubmit();
                  }
                }}
              />
            </div>
            <div className="mb-3 flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-vsc-fg-muted">
                目标提交 (可选，留空默认当前 HEAD)
              </label>
              <input
                type="text"
                className="h-[30px] rounded-lg border border-vsc-fg-bright/10 bg-vsc-input px-2.5 text-[12.5px] text-vsc-fg placeholder-vsc-fg-dim outline-none transition-colors focus:border-vsc-accent"
                placeholder="Commit SHA 或留空"
                value={newTagTargetOid}
                onChange={(e) => setNewTagTargetOid(e.target.value)}
              />
            </div>
            <div className="mb-3 flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-vsc-fg-muted">
                附注说明 (可选，填写即创建附注标签，留空创建轻量标签)
              </label>
              <textarea
                rows={3}
                className="resize-y rounded-lg border border-vsc-border-strong bg-vsc-input px-2.5 py-1.5 text-[12px] text-vsc-fg placeholder-vsc-fg-dim outline-none transition-colors focus:border-vsc-accent"
                placeholder="输入标签附注信息..."
                value={newTagMessage}
                onChange={(e) => setNewTagMessage(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="flex cursor-pointer select-none items-center gap-2 text-[12px] text-vsc-fg [&_input]:accent-vsc-accent">
                <input
                  type="checkbox"
                  checked={newTagPushRemote}
                  onChange={(e) => setNewTagPushRemote(e.target.checked)}
                />
                <span>创建后立即推送至远端 (git push origin &lt;tag&gt;)</span>
              </label>
              <label className="flex cursor-pointer select-none items-center gap-2 text-[12px] text-vsc-fg [&_input]:accent-vsc-accent">
                <input
                  type="checkbox"
                  checked={newTagForce}
                  onChange={(e) => setNewTagForce(e.target.checked)}
                />
                <span>覆盖已有同名标签 (--force)</span>
              </label>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-fg-bright/[0.04] px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
                onClick={() => setCreatingTagModal({ open: false })}
              >
                取消
              </button>
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-accent px-3.5 py-1.5 text-[12px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
                disabled={!newTagName.trim()}
                onClick={() => void onCreateTagSubmit()}
              >
                确定创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除标签二次确认弹窗 */}
      {deletingTagModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-vsc-backdrop-strong backdrop-blur-[1px]"
          onClick={() => setDeletingTagModal(null)}
        >
          <div
            className="w-[440px] max-w-[92vw] rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated p-6 text-vsc-fg shadow-vsc-dialog"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") setDeletingTagModal(null);
            }}
          >
            <div className="mb-2 text-[14px] font-semibold text-vsc-fg-bright">
              删除标签
            </div>
            <p className="mb-2 text-[12.5px] leading-relaxed text-vsc-fg">
              确定要删除标签 <strong className="text-vsc-fg-bright">"{deletingTagModal.name}"</strong> 吗？
            </p>
            <p className="mb-3 text-[12px] leading-relaxed text-vsc-fg-muted">
              关联提交: {deletingTagModal.target_summary || deletingTagModal.target_oid.slice(0, 7)}
            </p>
            <label className="flex cursor-pointer select-none items-center gap-2 text-[12px] text-vsc-fg [&_input]:accent-vsc-accent">
              <input
                type="checkbox"
                checked={deleteTagRemote}
                onChange={(e) => setDeleteTagRemote(e.target.checked)}
              />
              <span>同时删除对应的远程标签 (git push --delete)</span>
            </label>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-fg-bright/[0.04] px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
                onClick={() => setDeletingTagModal(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-vsc-git-deleted bg-vsc-git-deleted px-3.5 py-1.5 text-[12px] font-medium text-vsc-fg-on-danger transition-colors hover:border-vsc-danger hover:bg-vsc-danger"
                onClick={() => void onDeleteTagSubmit()}
              >
                确定删除
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 基于标签检出新分支弹窗 */}
      {branchingTagModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-vsc-backdrop-strong backdrop-blur-[1px]"
          onClick={() => setBranchingTagModal(null)}
        >
          <div
            className="w-[440px] max-w-[92vw] rounded-2xl border border-vsc-fg-bright/10 bg-vsc-elevated p-6 text-vsc-fg shadow-vsc-dialog"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") setBranchingTagModal(null);
            }}
          >
            <div className="mb-2 text-[14px] font-semibold text-vsc-fg-bright">
              基于标签新建分支
            </div>
            <p className="mb-3 text-[12.5px] leading-relaxed text-vsc-fg-muted">
              源标签: <strong className="text-vsc-fg-bright">"{branchingTagModal.name}"</strong> ({branchingTagModal.target_oid.slice(0, 7)})
            </p>
            <div className="mb-3 flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-vsc-fg-muted">
                新分支名称
              </label>
              <input
                autoFocus
                type="text"
                className="h-[30px] rounded-lg border border-vsc-fg-bright/10 bg-vsc-input px-2.5 text-[12.5px] text-vsc-fg placeholder-vsc-fg-dim outline-none transition-colors focus:border-vsc-accent"
                placeholder="例如: feature/fix-v1.0"
                value={branchFromTagInput}
                onChange={(e) => setBranchFromTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && branchFromTagInput.trim()) {
                    void onBranchFromTagSubmit();
                  }
                }}
              />
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-fg-bright/[0.04] px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright"
                onClick={() => setBranchingTagModal(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="cursor-pointer rounded-lg border border-transparent bg-vsc-accent px-3.5 py-1.5 text-[12px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
                disabled={!branchFromTagInput.trim()}
                onClick={() => void onBranchFromTagSubmit()}
              >
                创建并检出分支
              </button>
            </div>
          </div>
        </div>
      )}

      {updaterOpen && (
        <UpdateDialog
          currentVersion={updater.currentVersion}
          status={updater.status}
          info={updater.info}
          progress={updater.progress}
          error={updater.error}
          onClose={() => setUpdaterOpen(false)}
          onCheck={() => updater.check(true)}
          onInstall={updater.install}
          onSkip={updater.skip}
        />
      )}
      {systemSettingsOpen && <SystemSettingsDialog onClose={() => setSystemSettingsOpen(false)} />}

      <NotificationCenter
        notifications={notifications}
        onDismiss={dismissNotification}
        onOpenOutput={() => setGitOutputOpen(true)}
      />
      <GitOutputDialog open={gitOutputOpen} onClose={() => setGitOutputOpen(false)} />
      <QuickPick
        open={picker !== null}
        title={picker?.title}
        placeholder={picker?.placeholder}
        items={picker?.items ?? []}
        allowFreeText={picker?.allowFreeText}
        onSelect={(item) => finishPick(item.id)}
        onSubmit={(value) => finishPick(value)}
        onClose={() => finishPick(null)}
      />
      {saveAsRequest && saveAsWorkspace && saveAsApi && (
        <SaveAsDialog
          key={saveAsRequest.oldPath}
          workspace={saveAsWorkspace}
          api={saveAsApi}
          initialName={untitledDocumentLabel(saveAsRequest.oldPath)}
          onClose={() => finishUntitledSave(false)}
          onSave={handleSaveAsSubmit}
        />
      )}

      <footer className="flex h-[26px] shrink-0 select-none items-center gap-1 bg-vsc-canvas px-2.5 text-[11px] text-vsc-fg-muted">
        <span
          className={`inline-flex h-[20px] items-center gap-1 rounded-md px-1.5 transition-colors ${
            status
              ? "cursor-pointer hover:bg-vsc-hover hover:text-vsc-fg-bright"
              : "text-vsc-fg-dim"
          }`}
          title={status ? "点击切换或新建分支" : undefined}
          onClick={() => {
            if (status) openBranchPicker();
          }}
        >
          <GitBranch size={12} strokeWidth={1.75} className="shrink-0" />
          <span>
            {status?.detached
              ? status.branch
                ? `(detached: ${status.branch})`
                : "(detached)"
              : status?.branch ?? "—"}
          </span>
        </span>
        {status && syncAction && (
          <button
            type="button"
            data-sync-button
            className="inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-md border-none bg-transparent px-1.5 text-[11px] text-vsc-fg transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright disabled:cursor-wait disabled:opacity-70"
            aria-label={
              (status.ahead ?? 0) === 0 && (status.behind ?? 0) === 0
                ? "同步当前分支"
                : `同步当前分支，↑${status.ahead ?? 0} ↓${status.behind ?? 0}`
            }
            title={
              status.detached
                ? "请先创建或切换本地分支"
                : status.has_head === false
                  ? "请先创建第一个提交"
                  : `同步当前分支 · ↑${status.ahead ?? 0} 个待同步提交 / ↓${status.behind ?? 0} 个待同步提交`
            }
            disabled={syncLoading || status.detached || status.has_head === false}
            onClick={() => void syncAction.run()}
          >
            <RefreshCw
              size={12}
              strokeWidth={1.75}
              className={syncLoading ? "animate-spin text-vsc-fg" : ""}
            />
            <span className="inline-flex items-center gap-1 text-[11px] font-medium tabular-nums">
              <span data-sync-arrow="ahead" className="inline-flex items-center gap-0.5 text-vsc-git-added">
                <span aria-hidden="true">↑</span>
                <span>{status.ahead ?? 0}</span>
              </span>
              <span data-sync-arrow="behind" className="inline-flex items-center gap-0.5 text-vsc-git-deleted">
                <span aria-hidden="true">↓</span>
                <span>{status.behind ?? 0}</span>
              </span>
            </span>
          </button>
        )}
        <span className="flex-1" />
        {status && nav === "history" && (
          <span className="text-vsc-fg-muted">
            {commits.length} 个提交已加载
          </span>
        )}
        <button
          type="button"
          className={`inline-flex h-[20px] cursor-pointer items-center rounded-md border-none bg-transparent px-1.5 text-[11px] transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright ${
            isDefaultZoom(zoomLevel) ? "text-vsc-fg-muted" : "text-vsc-accent-fg"
          }`}
          title="重置界面缩放 (Ctrl+0)"
          onClick={resetZoom}
        >
          {formatZoom(zoomLevel)}
        </button>
        <button
          type="button"
          className={`inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-md border-none bg-transparent px-1.5 text-[11px] transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright ${
            updater.status === "available" ? "text-vsc-accent-fg" : "text-vsc-fg-muted"
          }`}
          title="关于 / 检查更新"
          onClick={() => setUpdaterOpen(true)}
        >
          {updater.status === "available" && (
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-vsc-accent-fg" />
          )}
          v{updater.currentVersion ?? "—"}
        </button>
      </footer>
    </div>
  );
}

export type { Command };
