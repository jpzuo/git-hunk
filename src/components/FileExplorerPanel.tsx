/**
 * 工作区文件目录面板（VS Code Dark Modern 100% 原子化实现）。
 *
 * 交互完全对齐 VS Code 的资源管理器：
 * - 标题栏：新建文件 / 新建文件夹 / 刷新 / 全部折叠 / 更多操作；
 * - 空白处、文件夹、文件三套右键菜单；
 * - 内联新建与重命名（编辑框位于父目录列表顶部 / 原行位置，自动选中文件名主干）；
 * - 焦点与多选、方向键导航、Delete/F2/Ctrl+C/X/V 等 VS Code 动作；
 * - 内部拖放移动、外部文件拖入复制、悬停自动展开。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Folder,
  FolderOpen,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  ChevronsDownUp,
  Search,
  X,
  Copy,
  ExternalLink,
  FilePlus2,
  FolderPlus,
  MoreHorizontal,
  ClipboardPaste,
  Scissors,
  Trash2,
  Pencil,
  FileText,
  ArrowRight,
  Link2,
} from "lucide-react";
import { createApi } from "../api";
import { IconButton } from "./IconButton";
import { FileTypeIcon } from "./FileIcon";
import {
  baseName,
  destinationDir,
  dropDirectory,
  hasNameConflict,
  isInvalidMoveTarget,
  isSameDirectoryMove,
  joinPath,
  normalizePath,
  parentPath,
  stemLength,
  toAbsoluteToken,
  toSourceToken,
  validateName,
} from "../files/explorerActions";
import {
  clearFileClipboard,
  getFileClipboard,
  setFileClipboard,
  subscribeFileClipboard,
  type FileClipboard,
} from "../files/clipboard";
import type { FileEntry, FileSearchResult, FileStatus, RepoStatus } from "../types";

const SEARCH_DEBOUNCE_MS = 300;
const MIN_SEARCH_LENGTH = 3;
/** 拖动悬停在文件夹上多久后自动展开（VS Code 约 500–600ms）。 */
const AUTO_EXPAND_MS = 600;
/** 行高：用于把"悬停到的某一栏空白处"换算成最近的行。 */
const ROW_HEIGHT = 23;

interface SearchTreeNode {
  entry: FileEntry;
  isDirectMatch: boolean;
  children: SearchTreeNode[];
}

function normalizeSearchInput(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function sortSearchNodes(nodes: SearchTreeNode[]) {
  nodes.sort((a, b) => {
    if (a.entry.is_dir !== b.entry.is_dir) {
      return a.entry.is_dir ? -1 : 1;
    }
    return a.entry.name.toLowerCase().localeCompare(b.entry.name.toLowerCase());
  });
  for (const node of nodes) {
    if (node.children.length > 0) {
      sortSearchNodes(node.children);
    }
  }
}

function buildSearchTree(matches: FileEntry[]): {
  roots: SearchTreeNode[];
  expandableDirs: string[];
} {
  const nodeMap = new Map<string, SearchTreeNode>();
  const roots: SearchTreeNode[] = [];
  const expandableDirs: string[] = [];

  const ensureDirNode = (dirPath: string): SearchTreeNode => {
    const existing = nodeMap.get(dirPath);
    if (existing) return existing;

    const lastSlash = dirPath.lastIndexOf("/");
    const name = lastSlash >= 0 ? dirPath.slice(lastSlash + 1) : dirPath;
    const node: SearchTreeNode = {
      entry: {
        name,
        path: dirPath,
        is_dir: true,
        is_markdown: false,
        is_image: false,
        size: 0,
      },
      isDirectMatch: false,
      children: [],
    };
    nodeMap.set(dirPath, node);

    if (lastSlash >= 0) {
      const parent = ensureDirNode(dirPath.slice(0, lastSlash));
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    return node;
  };

  for (const item of matches) {
    if (item.is_dir) {
      const node = ensureDirNode(item.path);
      node.isDirectMatch = true;
      node.entry = item;
    } else {
      const existing = nodeMap.get(item.path);
      if (existing) {
        existing.isDirectMatch = true;
        existing.entry = item;
      } else {
        const node: SearchTreeNode = {
          entry: item,
          isDirectMatch: true,
          children: [],
        };
        nodeMap.set(item.path, node);
        const lastSlash = item.path.lastIndexOf("/");
        if (lastSlash >= 0) {
          const parent = ensureDirNode(item.path.slice(0, lastSlash));
          parent.children.push(node);
        } else {
          roots.push(node);
        }
      }
    }
  }

  sortSearchNodes(roots);
  for (const node of nodeMap.values()) {
    if (node.entry.is_dir && node.children.length > 0) {
      expandableDirs.push(node.entry.path);
    }
  }
  return { roots, expandableDirs };
}

function renderHighlightedName(
  name: string,
  query: string,
  isSelected: boolean,
): React.ReactNode {
  const qLower = query.toLowerCase();
  const nameLower = name.toLowerCase();
  let needle = qLower;
  let idx = nameLower.indexOf(needle);
  if (idx === -1 && qLower.includes("/")) {
    const tail = qLower.split("/").pop() ?? "";
    if (tail) {
      needle = tail;
      idx = nameLower.indexOf(needle);
    }
  }
  if (idx === -1 || needle.length === 0) {
    return name;
  }
  const end = idx + needle.length;
  return (
    <>
      {name.slice(0, idx)}
      <span
        className={
          isSelected
            ? "rounded-md bg-vsc-find-active-bg px-[1px] font-semibold text-vsc-find-active-fg"
            : "rounded-md bg-vsc-find-bg px-[1px] font-semibold text-vsc-find-fg"
        }
      >
        {name.slice(idx, end)}
      </span>
      {name.slice(end)}
    </>
  );
}

/** 内联编辑框：新建（列表顶部占位行）与重命名（原行替换）共用。 */
export interface EditingState {
  kind: "create-file" | "create-dir" | "rename";
  /** 父目录相对路径（`""` 为根）。 */
  parentDir: string;
  /** 重命名时的原路径。 */
  path?: string;
  value: string;
  /** 打开编辑框时的初始值：值未变化时失焦直接取消，不触发写操作。 */
  initial: string;
}

interface Props {
  workdir: string | null;
  status?: RepoStatus | null;
  selectedPath: string | null;
  refreshSignal?: number;
  /** 递增时聚焦并选中资源管理器搜索框；处理完成后通过 onFocusSearchHandled 清零。 */
  focusNonce?: number;
  onFocusSearchHandled?: () => void;
  onSelectFile: (path: string) => void;
  onRevealInExplorer?: (path: string) => void;
  onOpenFileExternal?: (path: string) => void;
  onCopyPath?: (path: string) => void;
  onSearchInFile?: (path: string) => void;
  onOpenTerminal?: (path: string) => void;
  /** 由 App 执行的写操作；抛错即视为失败，编辑框保持打开。 */
  onCreateFile?: (path: string) => Promise<void>;
  onCreateDir?: (path: string) => Promise<void>;
  onRename?: (path: string, newName: string) => Promise<string | void>;
  onDelete?: (entries: FileEntry[], permanent: boolean) => Promise<void>;
  onCopyEntries?: (sources: string[], destDir: string) => Promise<void>;
  onMoveEntries?: (sources: string[], destDir: string, hasConflict: boolean) => Promise<void>;
  onImportPaths?: (paths: string[], destDir: string, mode: "copy" | "move") => Promise<void>;
  /** Ctrl+V 时应用内剪贴板为空：尝试从系统剪贴板（资源管理器复制的文件）导入。 */
  onPasteExternal?: (destDir: string) => Promise<void>;
  /** 外部拖放事件（由 App 层订阅原生拖放后转交）。 */
  externalDrop?: { phase: "enter" | "over" | "drop" | "leave"; x: number | null; y: number | null; paths: string[] } | null;
  /** 原生拖放事件处理完毕后通知 App 清空，避免面板重挂载时重复导入。 */
  onExternalDropHandled?: () => void;
  operationRunning?: boolean;
  /** 供 App 通过 ref 调用命令面板/快捷键动作。 */
  actionsRef?: React.RefObject<ExplorerActions | null>;
}

export interface ExplorerActions {
  startCreate: (kind: "create-file" | "create-dir", parentDir?: string) => void;
  startRename: () => void;
  deleteSelection: (permanent: boolean) => void;
  copySelection: (cut: boolean) => void;
  paste: () => void;
  refresh: () => void;
  collapseAll: () => void;
}

const EXPLORER_STATUS_LABEL: Record<FileStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflicted: "!",
  type_change: "M",
};

const EXPLORER_STATUS_COLOR: Record<FileStatus, string> = {
  added: "text-vsc-git-added",
  untracked: "text-vsc-git-added",
  modified: "text-vsc-git-modified",
  deleted: "text-vsc-git-deleted",
  renamed: "text-vsc-git-added",
  conflicted: "text-vsc-git-conflict",
  type_change: "text-vsc-git-modified",
};

function getFileIcon(item: FileEntry) {
  if (item.is_dir) return null;
  return (
    <FileTypeIcon
      name={item.name}
      isMarkdown={item.is_markdown}
      isImage={item.is_image}
    />
  );
}

/** 右键菜单目标：空白处（root）或某个条目。 */
type MenuTarget = { kind: "root"; x: number; y: number } | { kind: "entry"; x: number; y: number; entry: FileEntry };

export const FileExplorerPanel = React.memo(function FileExplorerPanel({
  workdir,
  status,
  selectedPath,
  refreshSignal = 0,
  focusNonce = 0,
  onFocusSearchHandled,
  onSelectFile,
  onRevealInExplorer,
  onOpenFileExternal,
  onCopyPath,
  onSearchInFile,
  onOpenTerminal,
  onCreateFile,
  onCreateDir,
  onRename,
  onDelete,
  onCopyEntries,
  onMoveEntries,
  onImportPaths,
  onPasteExternal,
  externalDrop,
  onExternalDropHandled,
  operationRunning = false,
  actionsRef,
}: Props) {
  const api = useMemo(() => createApi(workdir), [workdir]);
  const statusMap = useMemo(() => {
    const map = new Map<string, FileStatus>();
    if (!status) return map;
    for (const f of status.staged) map.set(f.path, f.status);
    for (const f of status.untracked) map.set(f.path, f.status);
    for (const f of status.unstaged) map.set(f.path, f.status);
    return map;
  }, [status]);
  const [rootEntries, setRootEntries] = useState<FileEntry[]>([]);
  const [childrenMap, setChildrenMap] = useState<Record<string, FileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [collapsedSearchDirs, setCollapsedSearchDirs] = useState<Set<string>>(new Set());
  const [expandedLeafSearchDirs, setExpandedLeafSearchDirs] = useState<Set<string>>(new Set());
  const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({});
  const [filterText, setFilterText] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchResult, setSearchResult] = useState<FileSearchResult | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchNonce, setSearchNonce] = useState(0);
  const [rootLoading, setRootLoading] = useState(false);

  // ---- VS Code 式焦点、多选、内联编辑、剪贴板、拖放状态 ----
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [clipboard, setClipboardState] = useState<FileClipboard | null>(() => getFileClipboard());
  const [shiftPressed, setShiftPressed] = useState(false);
  const [dropTarget, setDropTarget] = useState<{ kind: "root" | "into"; path: string } | null>(null);
  /** 落点推导出的真实目标目录（提示条使用；文件行显示为父目录，而不是空白）。 */
  const [dropDir, setDropDir] = useState<string | null>(null);
  const [dropEffect, setDropEffect] = useState<"copy" | "move" | null>(null);
  /** 落点非法（来源自身或子目录）。 */
  const [dropInvalid, setDropInvalid] = useState(false);
  const [draggingPaths, setDraggingPaths] = useState<string[] | null>(null);
  const autoExpandRef = useRef<{ path: string; timer: number } | null>(null);
  const pendingDropRef = useRef<{ x: number; y: number; paths: string[] } | null>(null);
  // 原生 drop 事件只消费一次：导入完成后树会刷新，effect 依赖变化会重新执行，
  // 若不做去重就会对同一个 drop 反复导入（表现为文件被无限复制）。
  const handledDropRef = useRef<NonNullable<Props["externalDrop"]> | null>(null);

  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const rootLoadSeqRef = useRef(0);
  const expandedDirsRef = useRef<Set<string>>(expandedDirs);
  expandedDirsRef.current = expandedDirs;
  const isSearchModeRef = useRef(false);
  const editingRef = useRef<EditingState | null>(editing);
  editingRef.current = editing;
  const focusedPathRef = useRef<string | null>(focusedPath);
  focusedPathRef.current = focusedPath;
  const selectionRef = useRef<Set<string>>(selection);
  selectionRef.current = selection;
  const clipboardRef = useRef<FileClipboard | null>(clipboard);
  clipboardRef.current = clipboard;
  // 自动定位：记住「已经为哪个路径展开过」，避免用户手动折叠后又被强行展开。
  const revealedPathRef = useRef<string | null>(null);
  // 已加载过的目录（childrenMap 的镜像，供定位逻辑同步读取，避免闭包读到旧值）。
  const loadedDirsRef = useRef<Set<string>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadRoot = useCallback(async () => {
    const reqSeq = ++rootLoadSeqRef.current;
    if (!workdir) {
      setRootLoading(false);
      setRootEntries([]);
      setChildrenMap({});
      return;
    }
    setRootLoading(true);
    try {
      const list = await api.readDir();
      if (!api.isCurrent() || reqSeq !== rootLoadSeqRef.current) return;
      setRootEntries(list);
      performance.mark("workspace-files-ready");
    } catch (e) {
      if (!api.isCurrent() || reqSeq !== rootLoadSeqRef.current) return;
      console.error("加载根目录失败:", e);
      setRootEntries([]);
    } finally {
      if (reqSeq === rootLoadSeqRef.current) setRootLoading(false);
    }
  }, [api, workdir]);

  const loadDir = useCallback(async (dirPath: string) => {
    setLoadingMap((prev) => ({ ...prev, [dirPath]: true }));
    try {
      const list = await api.readDir(dirPath);
      setChildrenMap((prev) => ({ ...prev, [dirPath]: list }));
      loadedDirsRef.current.add(dirPath);
      return list;
    } catch (e) {
      console.error(`加载目录 [${dirPath}] 失败:`, e);
      return [];
    } finally {
      setLoadingMap((prev) => ({ ...prev, [dirPath]: false }));
    }
  }, [api]);

  useEffect(() => {
    setChildrenMap({});
    loadedDirsRef.current = new Set();
    setExpandedDirs(new Set());
    setCollapsedSearchDirs(new Set());
    setExpandedLeafSearchDirs(new Set());
    setSearchResult(null);
    setFocusedPath(null);
    setSelection(new Set());
    setEditing(null);
    // 换工作区后需要为新选中的文件重新定位。
    revealedPathRef.current = null;
    void loadRoot();
  }, [workdir, loadRoot]);

  // 快捷键或命令面板请求聚焦搜索框：下一帧执行，避免被命令面板关闭时的焦点恢复覆盖。
  useEffect(() => {
    if (!focusNonce) return;
    const frame = requestAnimationFrame(() => {
      const input = searchInputRef.current;
      input?.focus();
      input?.select();
      onFocusSearchHandled?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusNonce, onFocusSearchHandled]);

  // 剪贴板订阅（VS Code 的"复制/剪切"在应用内生效）
  useEffect(() => subscribeFileClipboard(() => setClipboardState(getFileClipboard())), []);

  // Shift 按下状态决定删除菜单文案（删除 / 永久删除）
  useEffect(() => {
    const sync = (event: KeyboardEvent | MouseEvent) => setShiftPressed(event.shiftKey);
    const reset = () => setShiftPressed(false);
    window.addEventListener("keydown", sync);
    window.addEventListener("keyup", sync);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", sync);
      window.removeEventListener("keyup", sync);
      window.removeEventListener("blur", reset);
    };
  }, []);

  const normalizedInput = useMemo(() => normalizeSearchInput(filterText), [filterText]);
  const inputCharCount = useMemo(() => Array.from(normalizedInput).length, [normalizedInput]);
  const isBelowMinLength =
    filterText.trim().length > 0 && inputCharCount < MIN_SEARCH_LENGTH;
  const isSearchMode = Array.from(debouncedQuery).length >= MIN_SEARCH_LENGTH;
  isSearchModeRef.current = isSearchMode;

  /** 重新加载根目录与当前已展开的目录，尽量保持展开态。 */
  const reloadTree = useCallback(async () => {
    const expanded = Array.from(expandedDirsRef.current);
    const nextRoot = await api.readDir().catch(() => null);
    if (nextRoot) setRootEntries(nextRoot);
    if (expanded.length > 0) {
      const pairs = await Promise.all(
        expanded.map(async (dir) => {
          try {
            return [dir, await api.readDir(dir)] as const;
          } catch {
            return [dir, null] as const;
          }
        }),
      );
      setChildrenMap((prev) => {
        const next = { ...prev };
        for (const [dir, items] of pairs) {
          if (items === null) delete next[dir];
          else next[dir] = items;
        }
        return next;
      });
    }
    if (isSearchModeRef.current) setSearchNonce((n) => n + 1);
  }, [api]);

  // 外部文件系统/分支变更时静默增量刷新根目录与当前已展开目录，保持展开态与筛选状态
  useEffect(() => {
    if (!workdir || refreshSignal === 0) return;
    void reloadTree().catch(() => {
      /* 静默刷新失败不打断用户浏览 */
    });
  }, [workdir, refreshSignal, reloadTree]);
  const isPendingDebounce =
    inputCharCount >= MIN_SEARCH_LENGTH && normalizedInput !== debouncedQuery;

  // 搜索输入防抖；少于 3 个有效字符时不触发搜索
  useEffect(() => {
    if (inputCharCount < MIN_SEARCH_LENGTH) {
      setDebouncedQuery("");
      setSearchResult(null);
      setSearchLoading(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(normalizedInput);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [normalizedInput, inputCharCount]);

  // 请求后端递归搜索匹配目录与文件
  useEffect(() => {
    if (!workdir || Array.from(debouncedQuery).length < MIN_SEARCH_LENGTH) {
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    void api
      .searchFiles(debouncedQuery)
      .then((res) => {
        if (cancelled) return;
        setSearchResult(res);
        // 搜索结果树默认全部展开
        setCollapsedSearchDirs(new Set());
        setExpandedLeafSearchDirs(new Set());
      })
      .catch((e) => {
        if (cancelled) return;
        console.error("搜索目录或文件失败:", e);
        setSearchResult({ matches: [], truncated: false });
      })
      .finally(() => {
        if (!cancelled) setSearchLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, workdir, debouncedQuery, searchNonce]);

  const searchTree = useMemo(
    () => (isSearchMode ? buildSearchTree(searchResult?.matches ?? []) : null),
    [isSearchMode, searchResult],
  );

  const handleToggleDir = useCallback(
    (dirPath: string) => {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(dirPath)) {
          next.delete(dirPath);
        } else {
          next.add(dirPath);
          if (!childrenMap[dirPath]) {
            void loadDir(dirPath);
          }
        }
        return next;
      });
    },
    [childrenMap, loadDir],
  );

  const handleToggleSearchNode = useCallback(
    (node: SearchTreeNode) => {
      const dirPath = node.entry.path;
      if (node.children.length > 0) {
        setCollapsedSearchDirs((prev) => {
          const next = new Set(prev);
          if (next.has(dirPath)) next.delete(dirPath);
          else next.add(dirPath);
          return next;
        });
      } else {
        setExpandedLeafSearchDirs((prev) => {
          const next = new Set(prev);
          if (next.has(dirPath)) {
            next.delete(dirPath);
          } else {
            next.add(dirPath);
            if (!childrenMap[dirPath]) {
              void loadDir(dirPath);
            }
          }
          return next;
        });
      }
    },
    [childrenMap, loadDir],
  );

  const expandDir = useCallback(
    (dirPath: string) => {
      if (!dirPath) return;
      if (!loadedDirsRef.current.has(dirPath)) void loadDir(dirPath);
      setExpandedDirs((prev) => {
        if (prev.has(dirPath)) return prev;
        const next = new Set(prev);
        next.add(dirPath);
        return next;
      });
    },
    [loadDir],
  );

  const handleCollapseAll = useCallback(() => {
    setEditing(null);
    if (isSearchMode && searchTree) {
      setCollapsedSearchDirs(new Set(searchTree.expandableDirs));
      setExpandedLeafSearchDirs(new Set());
    } else {
      setExpandedDirs(new Set());
    }
  }, [isSearchMode, searchTree]);

  const refresh = useCallback(() => {
    setChildrenMap({});
    loadedDirsRef.current = new Set();
    // 刷新后重新定位当前选中文件。
    revealedPathRef.current = null;
    setRootLoading(true);
    void loadRoot().finally(() => setRootLoading(false));
    if (isSearchMode) setSearchNonce((n) => n + 1);
  }, [isSearchMode, loadRoot]);

  /**
   * 把当前选中的文件在目录树里「展开祖先 + 滚动到可视区」。
   *
   * 目录是懒加载的，所以不能一步到位：先按路径逐级展开、等每级子项加载完，
   * 再滚动。用 `revealedPathRef` 保证同一次选中只处理一次，用户随后手动
   * 折叠目录不会被反复强行展开；换文件时才重新定位。
   */
  useEffect(() => {
    if (!workdir || !selectedPath || isSearchMode) {
      if (!selectedPath) revealedPathRef.current = null;
      return;
    }
    if (revealedPathRef.current === selectedPath) return;
    revealedPathRef.current = selectedPath;

    let cancelled = false;
    const segments = selectedPath.split("/").filter(Boolean);
    // 最后一段是文件名，其余都是需要展开的祖先目录。
    const ancestors = segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join("/"));

    void (async () => {
      for (const dir of ancestors) {
        if (cancelled) return;
        // 用 ref 判断而不是 childrenMap：effect 闭包里的 childrenMap 可能是旧值。
        if (!loadedDirsRef.current.has(dir)) {
          await loadDir(dir);
        }
        if (cancelled) return;
        setExpandedDirs((prev) => {
          if (prev.has(dir)) return prev;
          const next = new Set(prev);
          next.add(dir);
          return next;
        });
        // 让出一帧，等 React 把新展开的子项渲染出来再继续下一级。
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      }
      if (cancelled) return;
      // 再等一帧确保目标行已经进入 DOM。
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      if (cancelled) return;
      const row = listRef.current?.querySelector<HTMLElement>(
        `[data-file-path="${CSS.escape(selectedPath)}"]`,
      );
      row?.scrollIntoView({ block: "nearest" });
    })();

    return () => {
      cancelled = true;
    };
    // childrenMap 故意不进依赖：它每次加载都会变，进依赖会让定位反复重启。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workdir, selectedPath, isSearchMode, loadDir]);

  // 右键菜单 / 更多菜单点击外部关闭
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenu(null);
      }
    };
    if (menu) {
      window.addEventListener("mousedown", handleOutsideClick);
      return () => window.removeEventListener("mousedown", handleOutsideClick);
    }
  }, [menu]);

  // ------------------------------------------------------------------
  // 树结构索引：用于焦点移动、选区、父目录推导
  // ------------------------------------------------------------------
  const entryIndex = useMemo(() => {
    const map = new Map<string, FileEntry>();
    for (const item of rootEntries) map.set(item.path, item);
    for (const list of Object.values(childrenMap)) {
      for (const item of list) map.set(item.path, item);
    }
    return map;
  }, [rootEntries, childrenMap]);

  /** 当前可见（已展开）的行顺序，供方向键导航。 */
  const visiblePaths = useMemo(() => {
    const list: string[] = [];
    const walk = (entries: FileEntry[]) => {
      for (const item of entries) {
        list.push(item.path);
        if (item.is_dir && expandedDirs.has(item.path)) {
          walk(childrenMap[item.path] ?? []);
        }
      }
    };
    if (!isSearchMode) walk(rootEntries);
    return list;
  }, [rootEntries, childrenMap, expandedDirs, isSearchMode]);

  const siblingsOf = useCallback(
    (parentDir: string) => (parentDir ? childrenMap[parentDir] ?? [] : rootEntries),
    [childrenMap, rootEntries],
  );

  const selectedEntries = useMemo(
    () => Array.from(selection).map((path) => entryIndex.get(path)).filter((e): e is FileEntry => Boolean(e)),
    [selection, entryIndex],
  );

  const setSelectionSingle = useCallback((path: string) => {
    setFocusedPath(path);
    setSelection(new Set([path]));
  }, []);

  const toggleSelection = useCallback((path: string) => {
    setFocusedPath(path);
    setSelection((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const selectRange = useCallback(
    (path: string) => {
      const anchor = focusedPathRef.current;
      if (!anchor) return setSelectionSingle(path);
      const start = visiblePaths.indexOf(anchor);
      const end = visiblePaths.indexOf(path);
      if (start === -1 || end === -1) return setSelectionSingle(path);
      const [from, to] = start <= end ? [start, end] : [end, start];
      setSelection(new Set(visiblePaths.slice(from, to + 1)));
    },
    [visiblePaths, setSelectionSingle],
  );

  // ------------------------------------------------------------------
  // 写操作（由 App 注入，失败时编辑框保持打开）
  // ------------------------------------------------------------------

  /** 让树立刻反映磁盘变化：重载根目录与已展开目录。 */
  const afterMutation = useCallback(
    async (changed: string[] = []) => {
      for (const path of changed) {
        // 被删除/重命名目录的缓存要丢弃。
        setChildrenMap((prev) => {
          const next = { ...prev };
          let touched = false;
          for (const key of Object.keys(next)) {
            if (key === path || key.startsWith(`${path}/`)) {
              delete next[key];
              loadedDirsRef.current.delete(key);
              touched = true;
            }
          }
          return touched ? next : prev;
        });
        setExpandedDirs((prev) => {
          let touched = false;
          const next = new Set<string>();
          for (const key of prev) {
            if (key === path || key.startsWith(`${path}/`)) touched = true;
            else next.add(key);
          }
          return touched ? next : prev;
        });
      }
      await reloadTree().catch(() => {});
    },
    [reloadTree],
  );

  const start = useCallback(
    (kind: "create-file" | "create-dir", parentDir?: string) => {
      if (operationRunning) return;
      const target = parentDir ?? destinationDir(selectedEntries);
      setEditError(null);
      setEditing({ kind, parentDir: target, value: "", initial: "" });
      if (target) expandDir(target);
      // 新建时让父目录滚动到可见位置。
      window.setTimeout(() => {
        listRef.current?.querySelector(`[data-create-row="${CSS.escape(target)}"]`)?.scrollIntoView({ block: "nearest" });
      }, 0);
    },
    [expandDir, operationRunning, selectedEntries],
  );

  const startRename = useCallback(() => {
    if (operationRunning) return;
    const path = focusedPathRef.current ?? Array.from(selectionRef.current)[0];
    if (!path) return;
    const entry = entryIndex.get(path);
    if (!entry) return;
    setEditError(null);
    setEditing({ kind: "rename", parentDir: parentPath(path), path, value: entry.name, initial: entry.name });
    setSelectionSingle(path);
  }, [entryIndex, operationRunning, setSelectionSingle]);

  const commitEditing = useCallback(async () => {
    const state = editingRef.current;
    if (!state) return;
    const name = state.value;
    if (name === state.initial) {
      setEditing(null);
      setEditError(null);
      return;
    }
    const siblings = siblingsOf(state.parentDir).map((entry) => entry.name);
    const check = validateName(name, siblings, state.kind === "rename" ? state.initial : undefined);
    if (!check.ok) {
      setEditError(check.reason ?? "名称无效");
      return;
    }
    const path = joinPath(state.parentDir, name);
    try {
      if (state.kind === "create-file") {
        if (!onCreateFile) return;
        await onCreateFile(path);
      } else if (state.kind === "create-dir") {
        if (!onCreateDir) return;
        await onCreateDir(path);
      } else {
        if (!onRename || !state.path) return;
        await onRename(state.path, name);
      }
      setEditing(null);
      setEditError(null);
      await afterMutation(state.kind === "rename" && state.path ? [state.path] : []);
      setSelectionSingle(path);
      if (state.kind === "create-file") onSelectFile(path);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    }
  }, [afterMutation, onCreateDir, onCreateFile, onRename, onSelectFile, setSelectionSingle, siblingsOf]);

  const cancelEditing = useCallback(() => {
    setEditing(null);
    setEditError(null);
  }, []);

  const deleteSelection = useCallback(
    async (permanent: boolean) => {
      const entries = selectedEntries;
      if (!entries.length || !onDelete || operationRunning) return;
      await onDelete(entries, permanent);
      setSelection(new Set());
      setFocusedPath(null);
      await afterMutation(entries.map((entry) => entry.path));
    },
    [afterMutation, onDelete, operationRunning, selectedEntries],
  );

  const copySelection = useCallback(
    (cut: boolean) => {
      const paths = selectedEntries.map((entry) => entry.path);
      if (!paths.length) return;
      setFileClipboard(cut ? "cut" : "copy", paths);
    },
    [selectedEntries],
  );

  /** 目标目录里的同名条目：移动前据此决定是否需要询问覆盖。 */
  const detectMoveConflict = useCallback(
    async (paths: string[], destDir: string) => {
      const dir = normalizePath(destDir);
      let names: string[] | null;
      if (!dir) {
        names = rootEntries.map((entry) => entry.name);
      } else if (childrenMap[dir]) {
        names = childrenMap[dir].map((entry) => entry.name);
      } else {
        try {
          names = (await api.readDir(dir)).map((entry) => entry.name);
        } catch {
          names = null;
        }
      }
      // 读取失败时按"有冲突"处理：宁可让用户确认，也不静默覆盖。
      if (!names) return true;
      return hasNameConflict(paths, dir, names);
    },
    [api, childrenMap, rootEntries],
  );

  const pasteInto = useCallback(
    async (destDir: string) => {
      const current = clipboardRef.current;
      if (!current || operationRunning) return;
      try {
        if (current.mode === "cut") {
          // 原地粘贴与"粘贴到自身/子目录"都是无效操作，直接忽略。
          if (isSameDirectoryMove(current.paths, destDir) || isInvalidMoveTarget(current.paths, destDir)) return;
          const conflict = await detectMoveConflict(current.paths, destDir);
          await onMoveEntries?.(current.paths.map(toSourceToken), destDir, conflict);
          clearFileClipboard();
        } else {
          await onCopyEntries?.(current.paths.map(toSourceToken), destDir);
        }
        await afterMutation();
      } catch (error) {
        console.error("粘贴失败:", error);
      }
    },
    [afterMutation, detectMoveConflict, onCopyEntries, onMoveEntries, operationRunning],
  );

  const paste = useCallback(() => {
    void pasteInto(destinationDir(selectedEntries));
  }, [pasteInto, selectedEntries]);

  // 供 App（命令面板 / 快捷键）调用的动作入口
  useEffect(() => {
    if (!actionsRef) return;
    actionsRef.current = {
      startCreate: start,
      startRename,
      deleteSelection: (permanent) => void deleteSelection(permanent),
      copySelection,
      paste,
      refresh,
      collapseAll: handleCollapseAll,
    };
  }, [actionsRef, copySelection, deleteSelection, handleCollapseAll, paste, refresh, start, startRename]);

  // ------------------------------------------------------------------
  // 拖放
  // ------------------------------------------------------------------

  const importExternal = useCallback(
    async (paths: string[], destDir: string) => {
      if (!paths.length || !onImportPaths) return;
      try {
        await onImportPaths(paths.map(toAbsoluteToken), destDir, "copy");
        await afterMutation();
      } catch (error) {
        console.error("导入失败:", error);
      }
    },
    [afterMutation, onImportPaths],
  );

  /** 由指针坐标推导落点（VS Code：文件夹行进入该文件夹，文件行落到其父目录）。 */
  const resolveDropTarget = useCallback(
    (x: number, y: number) => {
      const container = listRef.current;
      if (!container) return { row: null as FileEntry | null, dir: "" };
      const rect = container.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
        return { row: null as FileEntry | null, dir: "" };
      }
      const element = document.elementFromPoint(x, y);
      const row = element?.closest<HTMLElement>("[data-file-path]");
      if (row?.dataset.filePath) {
        const entry = entryIndex.get(row.dataset.filePath) ?? null;
        return { row: entry, dir: dropDirectory(entry) };
      }
      // 落在行下方的空白：按行高推算最近的行。
      const top = container.querySelector<HTMLElement>("[data-file-path]")?.getBoundingClientRect().top ?? rect.top;
      const index = Math.floor((y - top) / ROW_HEIGHT);
      const path = visiblePaths[index];
      const entry = path ? entryIndex.get(path) ?? null : null;
      return { row: entry, dir: dropDirectory(entry) };
    },
    [entryIndex, visiblePaths],
  );

  const clearAutoExpand = useCallback(() => {
    if (autoExpandRef.current) window.clearTimeout(autoExpandRef.current.timer);
    autoExpandRef.current = null;
  }, []);

  const updateDropTarget = useCallback(
    (x: number, y: number, effect: "copy" | "move", paths: string[]) => {
      const { row, dir } = resolveDropTarget(x, y);
      setDropDir(dir);
      // 拖到自身或自己的子目录：不允许放置，也不做悬停展开。
      if (isInvalidMoveTarget(paths, dir)) {
        setDropInvalid(true);
        setDropEffect(null);
        setDropTarget(null);
        clearAutoExpand();
        return false;
      }
      setDropInvalid(false);
      setDropEffect(effect);
      setDropTarget(() => {
        if (!row) return { kind: "root", path: "" };
        // 文件夹行 → 进入该文件夹；文件行 → 高亮其父目录（根则高亮空白）。
        return row.is_dir ? { kind: "into", path: row.path } : { kind: "root", path: "" };
      });
      // 悬停在文件夹上自动展开；离开后取消定时器。
      const hoveredDir = row?.is_dir ? row.path : null;
      const current = autoExpandRef.current;
      if (current && current.path === hoveredDir) return true;
      clearAutoExpand();
      if (hoveredDir && !expandedDirsRef.current.has(hoveredDir)) {
        const timer = window.setTimeout(() => {
          expandDir(hoveredDir);
          autoExpandRef.current = null;
        }, AUTO_EXPAND_MS);
        autoExpandRef.current = { path: hoveredDir, timer };
      }
      return true;
    },
    [clearAutoExpand, expandDir, resolveDropTarget],
  );

  const endDrag = useCallback(() => {
    clearAutoExpand();
    setDropTarget(null);
    setDropDir(null);
    setDropInvalid(false);
    setDropEffect(null);
    setDraggingPaths(null);
    pendingDropRef.current = null;
  }, [clearAutoExpand]);

  // 内部拖动中的路径（原生拖放阶段只更新坐标，需要保留进入时的文件列表）
  const draggingPathsRef = useRef<string[] | null>(null);
  draggingPathsRef.current = draggingPaths;
  // dropEffect 只在原生阶段读取，用 ref 避免把整个 effect 依赖拖进来。
  const dropEffectRef = useRef<"copy" | "move" | null>(null);
  dropEffectRef.current = dropEffect;

  // 外部拖放：由 App 订阅原生事件后转交
  useEffect(() => {
    if (!externalDrop) return;
    if (externalDrop.phase === "leave") {
      endDrag();
      return;
    }
    if (externalDrop.phase === "enter" || externalDrop.phase === "over") {
      if (externalDrop.x === null || externalDrop.y === null) return;
      setDraggingPaths(externalDrop.phase === "enter" ? externalDrop.paths : draggingPathsRef.current);
      // 外部拖入永远是"复制"（拖动工作区内条目由 HTML5 DnD 处理，不会走到这里）。
      updateDropTarget(externalDrop.x, externalDrop.y, "copy", externalDrop.paths);
      return;
    }
    // drop
    if (externalDrop.x === null || externalDrop.y === null) return;
    if (handledDropRef.current === externalDrop) return;
    handledDropRef.current = externalDrop;
    const { dir } = resolveDropTarget(externalDrop.x, externalDrop.y);
    const paths = externalDrop.paths;
    endDrag();
    onExternalDropHandled?.();
    void importExternal(paths, dir);
  }, [externalDrop, endDrag, importExternal, onExternalDropHandled, resolveDropTarget]);

  /** 内部拖放（HTML5 DnD）：同一工作区内拖动 = 移动，按住 Ctrl = 复制。 */
  const handleRowDragStart = useCallback(
    (event: React.DragEvent, entry: FileEntry) => {
      const paths = selectionRef.current.has(entry.path)
        ? Array.from(selectionRef.current)
        : [entry.path];
      if (!selectionRef.current.has(entry.path)) setSelectionSingle(entry.path);
      const payload = JSON.stringify(paths);
      event.dataTransfer.setData("application/x-git-hunk-files", payload);
      event.dataTransfer.setData("text/plain", paths.join("\n"));
      event.dataTransfer.effectAllowed = "copyMove";
      setDraggingPaths(paths);
    },
    [setSelectionSingle],
  );

  const handleDragOver = useCallback(
    (event: React.DragEvent) => {
      const internal = event.dataTransfer.types.includes("application/x-git-hunk-files");
      const external = event.dataTransfer.types.includes("Files");
      // 外部文件交给 Tauri 原生事件处理，这里只处理内部拖动。
      if (!internal || external) return;
      event.preventDefault();
      const effect = event.ctrlKey || event.altKey ? "copy" : "move";
      const allowed = updateDropTarget(
        event.clientX,
        event.clientY,
        effect,
        draggingPathsRef.current ?? [],
      );
      event.dataTransfer.dropEffect = allowed ? effect : "none";
    },
    [updateDropTarget],
  );

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      const raw = event.dataTransfer.getData("application/x-git-hunk-files");
      if (!raw) return;
      event.preventDefault();
      let paths: string[] = [];
      try {
        paths = JSON.parse(raw) as string[];
      } catch {
        paths = [];
      }
      const { dir } = resolveDropTarget(event.clientX, event.clientY);
      const copy = event.ctrlKey || event.altKey;
      endDrag();
      if (!paths.length) return;
      // 自身/子目录一律拒绝；同目录移动是空操作（同目录复制仍生成重名副本）。
      if (isInvalidMoveTarget(paths, dir)) return;
      if (!copy && isSameDirectoryMove(paths, dir)) return;
      const sources = paths.map(toSourceToken);
      void (async () => {
        try {
          if (copy) {
            await onCopyEntries?.(sources, dir);
          } else {
            const conflict = await detectMoveConflict(paths, dir);
            await onMoveEntries?.(sources, dir, conflict);
          }
          await afterMutation(paths);
        } catch (error) {
          console.error("拖放操作失败:", error);
        }
      })();
    },
    [afterMutation, detectMoveConflict, endDrag, onCopyEntries, onMoveEntries, resolveDropTarget],
  );

  // ------------------------------------------------------------------
  // 键盘（VS Code ExplorerController 动作表的子集）
  // ------------------------------------------------------------------

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // 输入框（搜索框、内联编辑框）自己处理按键。
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      // React 的 KeyboardEvent 不带 isComposing，用 keyCode 229 判断输入法组合。
      if ((event.nativeEvent as KeyboardEvent).isComposing || event.keyCode === 229) return;
      const mod = event.ctrlKey || event.metaKey;

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (editingRef.current) cancelEditing();
        else if (clipboardRef.current) clearFileClipboard();
        else {
          setSelection(new Set());
          setFocusedPath(null);
        }
        return;
      }

      if (mod && !event.shiftKey && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === "c" || key === "x") {
          if (!selectedEntries.length) return;
          event.preventDefault();
          event.stopPropagation();
          copySelection(key === "x");
          return;
        }
        if (key === "v") {
          const destDir = destinationDir(selectedEntries);
          if (clipboardRef.current) {
            event.preventDefault();
            event.stopPropagation();
            paste();
            return;
          }
          // 应用内剪贴板为空时，退回系统剪贴板（资源管理器里复制的文件）。
          if (onPasteExternal) {
            event.preventDefault();
            event.stopPropagation();
            void onPasteExternal(destDir);
          }
          return;
        }
        if (key === "a") {
          event.preventDefault();
          event.stopPropagation();
          setSelection(new Set(visiblePaths));
          if (visiblePaths.length) setFocusedPath(visiblePaths[visiblePaths.length - 1]);
          return;
        }
        return;
      }

      if (event.key === "F2") {
        event.preventDefault();
        event.stopPropagation();
        startRename();
        return;
      }

      if (event.key === "Delete" || event.key === "Del") {
        if (!selectedEntries.length) return;
        event.preventDefault();
        event.stopPropagation();
        void deleteSelection(event.shiftKey);
        return;
      }

      if (event.key === "Enter") {
        const path = focusedPathRef.current;
        if (!path) return;
        event.preventDefault();
        event.stopPropagation();
        const entry = entryIndex.get(path);
        if (!entry) return;
        if (entry.is_dir) handleToggleDir(path);
        else onSelectFile(path);
        return;
      }

      const current = focusedPathRef.current;
      const index = current ? visiblePaths.indexOf(current) : -1;
      const move = (nextIndex: number) => {
        const next = visiblePaths[Math.max(0, Math.min(visiblePaths.length - 1, nextIndex))];
        if (!next) return;
        const entry = entryIndex.get(next);
        if (event.shiftKey) selectRange(next);
        else setSelectionSingle(next);
        // 收起父目录里的焦点需要展开祖先，避免焦点"消失"。
        if (entry) {
          const ancestors = next.split("/").slice(0, -1);
          for (const ancestor of ancestors) expandDir(ancestor);
        }
        requestAnimationFrame(() => {
          listRef.current
            ?.querySelector<HTMLElement>(`[data-file-path="${CSS.escape(next)}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
      };

      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          event.stopPropagation();
          move(index + 1);
          return;
        case "ArrowUp":
          event.preventDefault();
          event.stopPropagation();
          move(index - 1);
          return;
        case "Home":
          event.preventDefault();
          event.stopPropagation();
          move(0);
          return;
        case "End":
          event.preventDefault();
          event.stopPropagation();
          move(visiblePaths.length - 1);
          return;
        case "ArrowRight": {
          const entry = current ? entryIndex.get(current) : null;
          if (!entry) return;
          event.preventDefault();
          event.stopPropagation();
          if (entry.is_dir && !expandedDirsRef.current.has(entry.path)) expandDir(entry.path);
          else move(index + 1);
          return;
        }
        case "ArrowLeft": {
          const entry = current ? entryIndex.get(current) : null;
          if (!entry) return;
          event.preventDefault();
          event.stopPropagation();
          if (entry.is_dir && expandedDirsRef.current.has(entry.path)) handleToggleDir(entry.path);
          else {
            const parent = parentPath(current!);
            if (parent) setSelectionSingle(parent);
          }
          return;
        }
        default:
          break;
      }

      // 类型筛选：输入字符跳转到下一个以该字符开头的条目（VS Code 行为）。
      if (event.key.length === 1 && !mod && !event.altKey) {
        const startIndex = index + 1;
        const ordered = [...visiblePaths.slice(startIndex), ...visiblePaths.slice(0, startIndex)];
        const match = ordered.find((path) => baseName(path).toLowerCase().startsWith(event.key.toLowerCase()));
        if (match) {
          event.preventDefault();
          event.stopPropagation();
          setSelectionSingle(match);
        }
      }
    },
    [
      cancelEditing,
      copySelection,
      deleteSelection,
      entryIndex,
      expandDir,
      handleToggleDir,
      onPasteExternal,
      onSelectFile,
      paste,
      selectRange,
      selectedEntries,
      setSelectionSingle,
      startRename,
      visiblePaths,
    ],
  );

  // ------------------------------------------------------------------
  // 右键菜单动作
  // ------------------------------------------------------------------

  const menuTargetDir = useMemo(() => {
    if (!menu) return "";
    if (menu.kind === "root") return "";
    return menu.entry.is_dir ? menu.entry.path : parentPath(menu.entry.path);
  }, [menu]);

  const menuEntries = useMemo(() => {
    if (!menu) return [] as FileEntry[];
    if (menu.kind === "root") return [] as FileEntry[];
    // 右键命中已选中的条目时作用于整个选区（VS Code 行为）。
    if (selectionRef.current.has(menu.entry.path)) return selectedEntries;
    return [menu.entry];
  }, [menu, selectedEntries]);

  const closeMenu = useCallback(() => setMenu(null), []);

  const runMenu = useCallback(
    (action: () => void) => {
      closeMenu();
      action();
    },
    [closeMenu],
  );

  const rowMenuItem = (
    icon: React.ReactNode,
    label: string,
    onClick: () => void,
    options?: { disabled?: boolean; keybinding?: string; danger?: boolean },
  ) => (
    <button
      key={label}
      type="button"
      role="menuitem"
      disabled={options?.disabled}
      className={`group mx-1 flex w-[calc(100%_-_8px)] items-center gap-2 rounded-lg border-none bg-transparent px-2.5 py-1.5 text-left text-inherit ${
        options?.disabled
          ? "cursor-default opacity-40"
          : `cursor-pointer hover:bg-vsc-hover hover:text-vsc-fg-bright ${options?.danger ? "text-vsc-danger-fg" : ""}`
      }`}
      onClick={() => {
        if (options?.disabled) return;
        onClick();
      }}
    >
      <span className="flex w-3.5 shrink-0 items-center justify-center">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {options?.keybinding && (
        <span className="ml-4 shrink-0 text-[11px] text-vsc-fg-muted">{options.keybinding}</span>
      )}
    </button>
  );

  // 分隔线按调用顺序编号，保证同一个菜单里的 key 唯一。
  let separatorIndex = 0;
  const separator = () => (
    <div key={`separator-${separatorIndex++}`} className="mx-2 my-1 h-px bg-vsc-fg-bright/[0.07]" />
  );

  const renderMenuItems = () => {
    if (!menu) return null;
    const isRoot = menu.kind === "root";
    const entries = menuEntries;
    const single = entries.length === 1 ? entries[0] : null;
    const canCreate = entries.length <= 1 && !operationRunning;
    const canPaste = Boolean(clipboard) && entries.length <= 1 && !operationRunning;

    if (isRoot) {
      return [
        rowMenuItem(<FilePlus2 size={13} />, "新建文件…", () => runMenu(() => start("create-file", "")), { disabled: !canCreate }),
        rowMenuItem(<FolderPlus size={13} />, "新建文件夹…", () => runMenu(() => start("create-dir", "")), { disabled: !canCreate }),
        separator(),
        rowMenuItem(<ClipboardPaste size={13} />, clipboard?.mode === "cut" ? "粘贴（移动）…" : "粘贴…", () => runMenu(() => pasteInto("")), { disabled: !canPaste, keybinding: "Ctrl+V" }),
        separator(),
        rowMenuItem(<ChevronsDownUp size={13} />, "全部折叠", () => runMenu(handleCollapseAll)),
        rowMenuItem(<RefreshCw size={13} />, "刷新", () => runMenu(refresh)),
      ];
    }

    const isDir = Boolean(single?.is_dir);
    const items: React.ReactNode[] = [];
    if (isDir) {
      items.push(
        rowMenuItem(<FilePlus2 size={13} />, "在此文件夹中新建文件…", () => runMenu(() => start("create-file", menuTargetDir)), { disabled: !canCreate }),
        rowMenuItem(<FolderPlus size={13} />, "在此文件夹中新建文件夹…", () => runMenu(() => start("create-dir", menuTargetDir)), { disabled: !canCreate }),
        rowMenuItem(<ClipboardPaste size={13} />, clipboard?.mode === "cut" ? "粘贴（移动）…" : "粘贴…", () => runMenu(() => void pasteInto(menuTargetDir)), { disabled: !canPaste, keybinding: "Ctrl+V" }),
        separator(),
      );
    } else if (single) {
      items.push(
        rowMenuItem(<FileText size={13} />, "打开预览", () => runMenu(() => onSelectFile(single.path))),
        rowMenuItem(<FileText size={13} />, "打开到侧边", () => runMenu(() => onSelectFile(single.path))),
        separator(),
      );
    }
    items.push(
      rowMenuItem(<Copy size={13} />, "复制", () => runMenu(() => copySelection(false)), { keybinding: "Ctrl+C" }),
      rowMenuItem(<Scissors size={13} />, "剪切", () => runMenu(() => copySelection(true)), { keybinding: "Ctrl+X" }),
      rowMenuItem(<Pencil size={13} />, "重命名…", () => runMenu(startRename), { disabled: !single || operationRunning, keybinding: "F2" }),
      rowMenuItem(
        <Trash2 size={13} />,
        shiftPressed ? "永久删除" : "删除",
        () => runMenu(() => void deleteSelection(shiftPressed)),
        { disabled: !entries.length || operationRunning, keybinding: shiftPressed ? "Shift+Delete" : "Delete", danger: shiftPressed },
      ),
      separator(),
    );
    if (single) {
      items.push(
        rowMenuItem(<Search size={13} />, "在文件中查找…", () => runMenu(() => onSearchInFile?.(single.is_dir ? "" : single.path)), { disabled: single.is_dir }),
        rowMenuItem(<ExternalLink size={13} />, "在文件管理器中显示", () => runMenu(() => onRevealInExplorer?.(single.path))),
        single.is_dir
          ? rowMenuItem(<ExternalLink size={13} />, "在集成终端中打开", () => runMenu(() => onOpenTerminal?.(single.path)))
          : rowMenuItem(<ExternalLink size={13} />, "在系统中打开", () => runMenu(() => onOpenFileExternal?.(single.path))),
        separator(),
        rowMenuItem(<Link2 size={13} />, "复制路径", () => runMenu(() => onCopyPath?.(single.path))),
        rowMenuItem(<Link2 size={13} />, "复制相对路径", () => runMenu(() => onCopyPath?.(single.path))),
      );
      if (!single.is_dir) {
        items.push(rowMenuItem(<Copy size={13} />, "复制文件名", () => runMenu(() => void navigator.clipboard.writeText(single.name))));
      }
    }
    return items;
  };

  const menuPosition = useMemo(() => {
    if (!menu) return null;
    const width = 260;
    const estimatedHeight = menu.kind === "root" ? 200 : 340;
    const left = Math.min(menu.x, window.innerWidth - width - 8);
    const top = menu.y + estimatedHeight > window.innerHeight
      ? Math.max(8, window.innerHeight - estimatedHeight - 8)
      : menu.y;
    return { left, top };
  }, [menu]);

  // ------------------------------------------------------------------
  // 行渲染
  // ------------------------------------------------------------------

  const renderRow = (
    item: FileEntry,
    depth: number,
    isExpanded: boolean,
    onToggle: () => void,
    options?: {
      highlightQuery?: string;
      isDirectMatch?: boolean;
      dimAncestor?: boolean;
    },
  ) => {
    const isSelected = selection.has(item.path) || selectedPath === item.path;
    const isFocused = focusedPath === item.path;
    // 剪切后到粘贴完成前，VS Code 会把来源条目置灰作为反馈。
    const isCut = clipboard?.mode === "cut" && clipboard.paths.includes(item.path);
    const isLoading = loadingMap[item.path];
    const paddingLeft = 4 + depth * 14;
    const isDropTarget = dropTarget?.kind === "into" && dropTarget.path === item.path;

    if (editing && editing.kind === "rename" && editing.path === item.path) {
      return (
        <div key={item.path} data-file-path={item.path} className="mx-1">
          {renderEditorRow(paddingLeft, item.is_dir, editing)}
        </div>
      );
    }

    return (
      <div
        key={item.path}
        data-file-path={item.path}
        data-drop-target={isDropTarget ? "true" : undefined}
        draggable={!operationRunning}
        className={`group relative mx-1 flex h-[23px] items-center rounded-lg pr-2.5 cursor-pointer text-[12px] transition-colors ${
          isSelected
            ? "bg-vsc-selection text-vsc-fg-bright"
            : options?.dimAncestor
              ? "text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg"
              : "text-vsc-fg hover:bg-vsc-hover"
        } ${isDropTarget ? "bg-vsc-selection/70 outline outline-1 -outline-offset-1 outline-vsc-fg-bright/20" : ""} ${
          isFocused && !isSelected ? "outline outline-1 -outline-offset-1 outline-vsc-accent/70" : ""
        }`}
        style={{ paddingLeft }}
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey) {
            toggleSelection(item.path);
            return;
          }
          if (e.shiftKey) {
            selectRange(item.path);
            return;
          }
          setSelectionSingle(item.path);
          if (item.is_dir) {
            onToggle();
          } else {
            onSelectFile(item.path);
          }
        }}
        onDoubleClick={() => {
          if (item.is_dir) onToggle();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!selectionRef.current.has(item.path)) setSelectionSingle(item.path);
          setFocusedPath(item.path);
          setMenu({ kind: "entry", x: e.clientX, y: e.clientY, entry: item });
        }}
        onDragStart={(e) => handleRowDragStart(e, item)}
        onDragEnd={endDrag}
        title={item.path}
      >
        {item.is_dir ? (
          <span
            className="flex items-center justify-center w-4 h-4 mr-0.5 text-vsc-fg-muted hover:text-vsc-fg-bright rounded-lg shrink-0"
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
          >
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
        ) : (
          <span className="w-4 h-4 mr-0.5 shrink-0" />
        )}

        <span className={`flex items-center mr-1.5 shrink-0 ${isCut ? "opacity-50" : ""}`}>
          {item.is_dir ? (
            isExpanded ? (
              <FolderOpen size={14} className="text-vsc-git-modified" />
            ) : (
              <Folder size={14} className="text-vsc-git-modified" />
            )
          ) : (
            getFileIcon(item)
          )}
        </span>

        <span
          className={`truncate flex-1 ${isCut ? "opacity-50" : ""} ${
            !item.is_dir && !isSelected && statusMap.has(item.path)
              ? EXPLORER_STATUS_COLOR[statusMap.get(item.path)!]
              : ""
          }`}
        >
          {options?.isDirectMatch && options.highlightQuery
            ? renderHighlightedName(item.name, options.highlightQuery, isSelected)
            : item.name}
        </span>

        {draggingPaths && dropTarget?.path === item.path && item.is_dir && dropEffect && (
          <span className="ml-1 shrink-0 text-vsc-fg-bright/70" title={dropEffect === "copy" ? "复制到此处" : "移动到此处"}>
            {dropEffect === "copy" ? <Copy size={12} /> : <ArrowRight size={12} />}
          </span>
        )}

        {!item.is_dir && statusMap.has(item.path) && (
          <span
            className={`text-[11px] font-semibold ml-1.5 shrink-0 ${
              isSelected ? "text-vsc-fg-bright" : EXPLORER_STATUS_COLOR[statusMap.get(item.path)!]
            }`}
            title={`Git 状态: ${statusMap.get(item.path)}`}
          >
            {EXPLORER_STATUS_LABEL[statusMap.get(item.path)!]}
          </span>
        )}

        {isLoading && (
          <RefreshCw size={11} className="animate-spin text-vsc-fg-dim ml-1 shrink-0" />
        )}
      </div>
    );
  };

  /** 内联编辑行：VS Code 在输入框里默认选中文件名主干。 */
  function renderEditorRow(paddingLeft: number, isDir: boolean, state: EditingState) {
    // 图标宽度对齐普通行：文件行用与文件图标等宽的空占位，目录行用文件夹图标。
    const icon = isDir ? (
      <Folder size={14} className="ml-1.5 shrink-0 text-vsc-git-modified" />
    ) : (
      <span className="ml-1.5 inline-block w-[14px] shrink-0" />
    );
    return (
      <div className="relative flex items-center" style={{ paddingLeft }}>
        <input
          autoFocus
          aria-label={state.kind === "rename" ? "重命名" : state.kind === "create-dir" ? "新建文件夹名称" : "新建文件名称"}
          className="h-[20px] min-w-0 flex-1 rounded-lg border border-vsc-accent/70 bg-vsc-input px-1.5 text-[12px] text-vsc-fg-bright outline-none"
          value={state.value}
          onChange={(e) => {
            setEditError(null);
            setEditing({ ...state, value: e.target.value });
          }}
          onFocus={(e) => {
            const length = stemLength(e.target.value);
            e.target.setSelectionRange(0, length);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              void commitEditing();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              cancelEditing();
            }
          }}
          onBlur={() => {
            // VS Code：失焦即提交；值未变化时静默退出。
            const current = editingRef.current;
            if (!current) return;
            if (!current.value.trim()) cancelEditing();
            else void commitEditing();
          }}
        />
        {icon}
        {editError && (
          <div className="absolute left-1 top-[21px] z-10 whitespace-nowrap rounded-lg border border-vsc-danger bg-vsc-danger-soft px-1.5 py-0.5 text-[11px] text-vsc-danger-fg shadow-lg">
            {editError}
          </div>
        )}
      </div>
    );
  }

  const renderDirChildrenPlaceholder = (dirPath: string, depth: number) => {
    const paddingLeft = 8 + depth * 14;
    const isCreateTarget = Boolean(
      editing && (editing.kind === "create-file" || editing.kind === "create-dir") && editing.parentDir === dirPath,
    );
    const entries = childrenMap[dirPath];
    return (
      <div data-create-row={isCreateTarget ? dirPath : undefined}>
        {(editing?.kind === "create-file" || editing?.kind === "create-dir") && isCreateTarget && (
          renderEditorRow(paddingLeft + 20, editing.kind === "create-dir", editing)
        )}
        {entries ? (
          entries.length > 0 ? (
            entries.map((child) => renderItem(child, depth + 1))
          ) : (
            !isCreateTarget && (
              <div
                className="text-[11px] text-vsc-fg-dim leading-6 italic"
                style={{ paddingLeft: paddingLeft + 20 }}
              >
                (空目录)
              </div>
            )
          )
        ) : (
          <div
            className="text-[11px] text-vsc-fg-dim leading-6 italic"
            style={{ paddingLeft: paddingLeft + 20 }}
          >
            加载中…
          </div>
        )}
      </div>
    );
  };

  const renderItem = (item: FileEntry, depth: number) => {
    const isExpanded = expandedDirs.has(item.path);
    return (
      <div key={item.path} className="select-none">
        {renderRow(item, depth, isExpanded, () => handleToggleDir(item.path))}
        {item.is_dir && isExpanded && renderDirChildrenPlaceholder(item.path, depth)}
      </div>
    );
  };

  const renderSearchNode = (node: SearchTreeNode, depth: number): React.ReactNode => {
    const { entry, isDirectMatch, children } = node;
    const hasSearchChildren = children.length > 0;
    const isExpanded = hasSearchChildren
      ? !collapsedSearchDirs.has(entry.path)
      : entry.is_dir && expandedLeafSearchDirs.has(entry.path);

    return (
      <div key={entry.path} className="select-none">
        {renderRow(entry, depth, isExpanded, () => handleToggleSearchNode(node), {
          highlightQuery: debouncedQuery,
          isDirectMatch,
          dimAncestor: entry.is_dir && !isDirectMatch,
        })}
        {entry.is_dir && isExpanded && (
          hasSearchChildren ? (
            <div>{children.map((child) => renderSearchNode(child, depth + 1))}</div>
          ) : (
            renderDirChildrenPlaceholder(entry.path, depth)
          )
        )}
      </div>
    );
  };

  /** 根目录的新建行：出现在整个列表的最上方（VS Code 在根展开时同样如此）。 */
  const isRootParent = editing !== null && (editing.kind === "create-file" || editing.kind === "create-dir") && editing.parentDir === "";
  const rootCreateRow = isRootParent && editing
    ? <div data-create-row="">{renderEditorRow(8, editing.kind === "create-dir", editing)}</div>
    : null;

  return (
    <div
      ref={panelRef}
      className="flex flex-col h-full min-h-0 bg-vsc-inset"
      data-panel="explorer"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onFocus={() => {
        /* 面板可获得焦点，键位才能分发 */
      }}
    >
      <div className="flex items-center justify-between px-3 py-2 min-h-[35px] shrink-0">
        <span
          className="text-[11px] font-semibold uppercase tracking-wider text-vsc-fg"
          title={workdir || undefined}
        >
          资源管理器
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          <IconButton
            tooltip="新建文件…"
            icon={<FilePlus2 size={14} />}
            disabled={operationRunning}
            onClick={() => start("create-file")}
          />
          <IconButton
            tooltip="新建文件夹…"
            icon={<FolderPlus size={14} />}
            disabled={operationRunning}
            onClick={() => start("create-dir")}
          />
          <IconButton
            tooltip="刷新文件目录"
            icon={<RefreshCw size={13} className={rootLoading || searchLoading ? "animate-spin" : ""} />}
            onClick={refresh}
          />
          <IconButton
            tooltip="全部折叠"
            icon={<ChevronsDownUp size={14} />}
            onClick={handleCollapseAll}
          />
          <IconButton
            tooltip="更多操作…"
            align="right"
            icon={<MoreHorizontal size={14} />}
            onClick={(event) => {
              const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
              setMenu({ kind: "root", x: rect.right - 6, y: rect.bottom + 2 });
            }}
          />
        </div>
      </div>

      <div className="px-2.5 py-1.5 bg-vsc-inset shrink-0">
        <div className="relative flex items-center rounded-lg border border-transparent bg-vsc-input px-2.5 h-[26px] transition-colors focus-within:border-vsc-accent/70">
          <Search size={12} className="text-vsc-fg-dim shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            aria-label="搜索目录或文件名"
            className="border-none bg-transparent text-vsc-fg placeholder-vsc-fg-dim text-[12px] w-full outline-none ml-1.5"
            placeholder="搜索目录或文件名（至少 3 个字符）…"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && filterText) {
                e.stopPropagation();
                setFilterText("");
              }
            }}
          />
          {(searchLoading || isPendingDebounce) && (
            <RefreshCw size={11} className="animate-spin text-vsc-fg-dim ml-1 shrink-0" />
          )}
          {filterText && (
            <button
              type="button"
              className="flex items-center justify-center border-none bg-transparent text-vsc-fg-muted hover:text-vsc-fg-bright p-0.5 ml-0.5 cursor-pointer"
              onClick={() => setFilterText("")}
              title="清除搜索"
            >
              <X size={12} />
            </button>
          )}
        </div>
        {isBelowMinLength && (
          <div className="mt-1 text-[11px] text-vsc-fg-dim">
            至少输入 {MIN_SEARCH_LENGTH} 个字符后开始搜索（当前 {inputCharCount}/{MIN_SEARCH_LENGTH}）
          </div>
        )}
        {!isBelowMinLength && isSearchMode && !searchLoading && searchResult && (
          <div className="mt-1 flex items-center justify-between text-[11px] text-vsc-fg-dim">
            <span>
              命中 {searchResult.matches.length} 项
              {searchResult.truncated ? "（已展示前 500 项）" : ""}
            </span>
            <span>树形全部展开</span>
          </div>
        )}
      </div>

      <div
        className={`flex-1 overflow-y-auto overflow-x-hidden min-h-0 ${
          dropTarget?.kind === "root" && draggingPaths ? "outline outline-1 -outline-offset-1 outline-vsc-fg-bright/20" : ""
        }`}
        ref={listRef}
        data-drop-target={dropTarget?.kind === "root" && draggingPaths ? "root" : undefined}
        onMouseDown={(event) => {
          // 行本身不可聚焦：点击树区域时把焦点交给面板，Ctrl+C/Ctrl+V/F2 等按键才能分发到 handleKeyDown。
          // 空白处没有条目可选，明确表示根目录；清除旧选择后，粘贴才不会继续沿用此前选中的子目录。
          const target = event.target as HTMLElement | null;
          if (!target || target.closest("input, textarea, select, [contenteditable='true'], button")) return;
          if (!target.closest("[data-file-path], [data-create-row]")) {
            setSelection(new Set());
            setFocusedPath(null);
          }
          panelRef.current?.focus({ preventScroll: true });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ kind: "root", x: e.clientX, y: e.clientY });
        }}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onDragLeave={(e) => {
          if (!listRef.current?.contains(e.relatedTarget as Node)) endDrag();
        }}
      >
        {isSearchMode ? (
          searchLoading && !searchResult ? (
            <div className="py-9 px-4 text-center text-vsc-fg-dim text-[12px]">
              正在搜索工作区目录与文件…
            </div>
          ) : searchTree && searchTree.roots.length > 0 ? (
            <div className="py-1">
              {searchTree.roots.map((node) => renderSearchNode(node, 0))}
            </div>
          ) : searchLoading ? (
            <div className="py-9 px-4 text-center text-vsc-fg-dim text-[12px]">
              正在搜索工作区目录与文件…
            </div>
          ) : (
            <div className="py-9 px-4 text-center text-vsc-fg-dim text-[12px]">
              未找到匹配 "{debouncedQuery}" 的目录或文件
            </div>
          )
        ) : rootLoading && rootEntries.length === 0 ? (
          <div className="py-9 px-4 text-center text-vsc-fg-dim text-[12px]">正在扫描工作区文件…</div>
        ) : rootEntries.length === 0 && !rootCreateRow ? (
          <div className="py-9 px-4 text-center text-vsc-fg-dim text-[12px]">当前工作区暂无文件</div>
        ) : (
          <div className="py-1">
            {rootCreateRow}
            {rootEntries.map((item) => renderItem(item, 0))}
          </div>
        )}
      </div>

      {draggingPaths && dropDir !== null && (
        <div className="pointer-events-none shrink-0 bg-vsc-elevated px-3 py-1 text-[11px] text-vsc-fg">
          {dropInvalid ? (
            <>
              不能移动到{" "}
              <span className="text-vsc-danger-fg">{dropDir || "工作区根目录"}</span>
              （自身或其子目录）
            </>
          ) : (
            <>
              {dropEffect === "copy" ? "复制" : "移动"} {draggingPaths.length} 项到{" "}
              <span className="text-vsc-fg-bright">{dropDir || "工作区根目录"}</span>
            </>
          )}
        </div>
      )}

      {menu && menuPosition && (
        <div
          ref={menuRef}
          role="menu"
          className="fixed z-50 min-w-[240px] bg-vsc-elevated border border-vsc-fg-bright/10 rounded-xl py-1 shadow-vsc-menu text-[12px] text-vsc-fg"
          style={{ left: menuPosition.left, top: menuPosition.top }}
        >
          <div
            className="px-3.5 py-1 text-[11px] text-vsc-fg-dim font-semibold truncate"
            title={menu.kind === "entry" ? menu.entry.path : workdir ?? undefined}
          >
            {menu.kind === "entry" ? menu.entry.name : "资源管理器"}
          </div>
          <div className="mx-2 my-1 h-px bg-vsc-fg-bright/[0.07]" />
          {renderMenuItems()}
        </div>
      )}
    </div>
  );
});
