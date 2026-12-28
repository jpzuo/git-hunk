import { useCallback, useSyncExternalStore } from "react";
import { DEFAULT_FIND_OPTIONS, type FindQueryOptions } from "../utils/inFileSearch";
import { workspaceIdentity } from "../utils/workspaceIdentity";

/**
 * 文件内查找在同一个工作区内的共享会话。
 *
 * 文件页会随着活动标签切换而重新挂载（`key={activeTab.id}`），因此查找框的
 * 打开状态、查询文本与选项不能放在组件本地 state。这里按归一化后的工作区
 * 标识保存模块级 store，让同一工作区里的文件/差异编辑器共享会话，不同
 * 工作区互不影响。当前活动匹配索引与滚动位置仍属于各个文件视图的本地状态，
 * 切换文件时由视图自行重置。
 */
export interface FileFindSessionState {
  open: boolean;
  options: FindQueryOptions;
  /** 每次显式打开都会递增，供 FindWidget 重新聚焦并全选输入框。 */
  focusNonce: number;
}

export type FindOptionsUpdate =
  | FindQueryOptions
  | ((previous: FindQueryOptions) => FindQueryOptions);

export interface FileFindSession extends FileFindSessionState {
  /**
   * 打开查找框。`query` 优先级最高（命令面板/桥接请求）；未提供时组件可传入
   * 当前选中文本。`fallback` 仅在会话尚无查询文本时启用（例如从全局搜索
   * 跳转来的 searchHighlight）。
   */
  openFind: (query?: string, fallback?: FindQueryOptions | null) => void;
  /** 关闭查找框但不丢弃查询文本，方便再次打开时继续使用。 */
  closeFind: () => void;
  setOptions: (next: FindOptionsUpdate) => void;
}

const INITIAL_STATE: FileFindSessionState = {
  open: false,
  options: DEFAULT_FIND_OPTIONS,
  focusNonce: 0,
};

const NO_WORKSPACE = "\u0000no-workspace";
const sessions = new Map<string, FileFindSessionState>();
const listeners = new Map<string, Set<() => void>>();

function keyFor(workspace: string | null | undefined): string {
  return workspace ? workspaceIdentity(workspace) : NO_WORKSPACE;
}

function snapshot(identity: string): FileFindSessionState {
  return sessions.get(identity) ?? INITIAL_STATE;
}

function emit(identity: string): void {
  const group = listeners.get(identity);
  if (!group) return;
  for (const listener of [...group]) listener();
}

function update(
  identity: string,
  updater: (previous: FileFindSessionState) => FileFindSessionState,
): void {
  const previous = snapshot(identity);
  const next = updater(previous);
  if (next === previous) return;
  sessions.set(identity, next);
  emit(identity);
}

function subscribe(identity: string, listener: () => void): () => void {
  let group = listeners.get(identity);
  if (!group) listeners.set(identity, (group = new Set()));
  group.add(listener);
  return () => {
    group.delete(listener);
    if (group.size === 0) listeners.delete(identity);
  };
}

function applyFallback(
  options: FindQueryOptions,
  fallback: FindQueryOptions | null | undefined,
): FindQueryOptions {
  if (options.query || !fallback?.query) return options;
  return {
    query: fallback.query,
    caseSensitive: fallback.caseSensitive,
    wholeWord: fallback.wholeWord,
    useRegex: fallback.useRegex,
  };
}

/** 仅供测试清理模块级会话。 */
export function resetFileFindSessions(): void {
  const identities = [...sessions.keys()];
  sessions.clear();
  for (const identity of identities) emit(identity);
}

export function useFileFindSession(workspace: string | null | undefined): FileFindSession {
  const identity = keyFor(workspace);
  const state = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(identity, listener), [identity]),
    useCallback(() => snapshot(identity), [identity]),
    useCallback(() => INITIAL_STATE, []),
  );

  const openFind = useCallback(
    (query?: string, fallback?: FindQueryOptions | null) => {
      update(identity, (previous) => {
        const options = query !== undefined
          ? (previous.options.query === query ? previous.options : { ...previous.options, query })
          : applyFallback(previous.options, fallback);
        return {
          open: true,
          options,
          focusNonce: previous.focusNonce + 1,
        };
      });
    },
    [identity],
  );

  const closeFind = useCallback(() => {
    update(identity, (previous) => (previous.open ? { ...previous, open: false } : previous));
  }, [identity]);

  const setOptions = useCallback(
    (next: FindOptionsUpdate) => {
      update(identity, (previous) => {
        const options = typeof next === "function" ? next(previous.options) : next;
        if (options === previous.options) return previous;
        return { ...previous, options };
      });
    },
    [identity],
  );

  return {
    open: state.open,
    options: state.options,
    focusNonce: state.focusNonce,
    openFind,
    closeFind,
    setOptions,
  };
}
