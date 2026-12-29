/**
 * 命令注册框架。
 *
 * 设计目标：让「所有操作都可通过命令面板触达」这条原则在架构层成立 ——
 * 任何功能（Git / Diff / 脚本 / 导航）只需注册一个 Command，就自动获得
 * 命令面板入口、快捷键与可发现的元数据。
 */

import type { ReactNode } from "react";
import type { PaletteGroupId } from "./paletteGroups";
import type { BranchActionMode, CommitOptions, FileAction, GitFileTarget, GitHunkTarget, NotificationInput, PullStrategy, RepoStatus, RemoteAction, StageArea } from "../types";
import { confirmGitCommand, type ConfirmHandler } from "./confirmation";
import { recentCommandIds, recordCommandUse } from "./mru";

export interface CommandContext {
  canSaveFile?: boolean;
  hasDirtyDocuments?: boolean;
  saveFile?: () => Promise<void>;
  saveAllFiles?: () => Promise<void>;
  /** 当前打开的仓库（未打开时为 null）。 */
  repoPath: string | null;
  status?: RepoStatus | null;
  /** null 表示尚未读取完成。 */
  stashCount?: number | null;
  operationRunning?: boolean;
  activeFile?: GitFileTarget;
  activeHunk?: GitHunkTarget;
  applyFileAction?: (action: FileAction, files: GitFileTarget[], confirm?: ConfirmHandler) => Promise<void>;
  applyHunkAction?: (action: FileAction, hunk: GitHunkTarget, confirm?: ConfirmHandler) => Promise<void>;
  /** 容器注入的确认入口；缺省时使用系统确认框。 */
  confirm?: ConfirmHandler;
  openFileActionPicker?: (action: FileAction) => void;
  /** 执行前重新读取仓库状态；保留本次操作绑定的工作区。 */
  revalidate?: (ctx: CommandContext, commandId: string) => Promise<CommandContext>;
  publishBranch?: () => Promise<void>;
  /** 一键同步：fetch → 整合 → push，无上游时后端自动发布。 */
  syncChanges?: () => Promise<void>;
  /** 一键拉取；不传策略时使用用户的同步策略偏好。 */
  pullChanges?: (strategy?: PullStrategy) => Promise<void>;
  /** 一键推送；无上游时自动转发布。 */
  pushChanges?: () => Promise<void>;
  /** 带进度通知的抓取；scope 缺省为「全部远端、不修剪」。 */
  fetchChanges?: (scope?: { all?: boolean; prune?: boolean }) => Promise<void>;
  /** 带版本检查的强推（保留一次目标确认）。 */
  pushForce?: () => Promise<void>;
  openRemoteWorkflow?: (action: RemoteAction) => void;
  /** 当前是否有进行中的变更。 */
  hasChanges: boolean;
  /** 由 App 注入：刷新状态的统一入口。 */
  refresh: () => Promise<void>;
  /** 由 App 注入：打开某个文件的 diff。 */
  openDiff: (path: string, area?: StageArea) => void;
  /** 由 App 注入：提交信息草稿读写。 */
  getCommitMessage: () => string;
  getCommitOptions?: () => CommitOptions;
  onCommitSucceeded?: () => void;
  setCommitMessage: (v: string) => void;
  /** 由 App 注入：切换左侧导航视图。 */
  showView: (view: "files" | "search" | "changes" | "history" | "stash" | "scripts") => void;
  /** 由 App 注入：打开全局文件内容搜索并聚焦输入框。 */
  openGlobalSearch?: () => void;
  /** 由 App 注入：资源管理器动作（新建/重命名/删除/复制/粘贴）。 */
  explorer?: {
    focusSearch: () => void;
    newFile: () => void;
    newFolder: () => void;
    rename: () => void;
    delete: (permanent: boolean) => void;
    copy: (cut: boolean) => void;
    paste: () => void;
    refresh: () => void;
    collapseAll: () => void;
  };
  /** 由 App 注入：重新加载提交历史。 */
  reloadHistory: () => Promise<void>;
  /** 由 App 注入：打开分支快速切换/管理弹窗。 */
  openBranchQuickPick?: (mode?: BranchActionMode) => void;
  openCreateWorktreeDialog?: () => void;
  openMergeBranchDialog?: () => void;
  /** 打开冲突解决工作区。 */
  openResolveConflicts?: () => void;
  /** 由 App 注入：打开标签管理弹窗/浮层。 */
  openTagManager?: () => void;
  /** 由 App 注入：打开新建标签弹窗。 */
  openCreateTagDialog?: (oid?: string) => void;
  /** 由 App 注入：弹出通知。 */
  showToast?: (kind: "info" | "error", text: string) => void;
  /** 由 App 注入：弹出富通知。 */
  notify?: (input: NotificationInput) => { close: () => void; update: (patch: Partial<NotificationInput>) => void };
  /** 由 App 注入：聚焦提交信息输入框。 */
  focusCommitInput?: () => void;
  /** 由 App 注入：打开新工作区。 */
  openWorkspaceDialog?: () => void;
  /** 由 App 注入：关闭当前工作区。 */
  closeCurrentWorkspace?: () => void;
  /** 由 App 注入：切换至下一个工作区。 */
  nextWorkspace?: () => void;
  /** 由 App 注入：切换至上一个工作区。 */
  prevWorkspace?: () => void;
  /** 由 App 注入：打开仓库与项目分组管理中心。 */
  openCatalogPanel?: () => void;
  /** 由 App 注入：关闭其他工作区。 */
  closeOtherWorkspaces?: () => void;
  /** 由 App 注入：打开「关于 / 检查更新」弹窗。 */
  openUpdaterDialog?: () => void;
  /** 由 App 注入：界面缩放。 */
  zoomIn?: () => void;
  zoomOut?: () => void;
  resetZoom?: () => void;
  /** 由 App 注入：在活动文件/对比中发起查找。 */
  findInFile?: () => void;
  /** 由 App 注入：打开 Git 输出面板。 */
  openGitOutput?: () => void;
  /**
   * 由 App 注入：QuickPick 选择器。返回 null 表示用户取消；
   * `allowFreeText` 为真时允许把输入原样提交（创建标签/分支这类自由输入）。
   */
  requestPick?: (request: PickRequest) => Promise<string | null>;
}

export interface PickItem {
  id: string;
  label: string;
  detail?: string;
  description?: string;
  disabled?: boolean;
  disabledReason?: string;
}

export interface PickRequest {
  title: string;
  placeholder?: string;
  items: PickItem[];
  allowFreeText?: boolean;
}

export interface Command {
  /** 唯一标识，例如 `git.stageAll`。 */
  id: string;
  /** 兼容旧调用的命令 ID；只展示主命令，旧 ID 仍可搜索和执行。 */
  aliases?: string[];
  /** 命令面板中显示的名称。 */
  title: string;
  /** 分组，用于命令面板分类展示（例如 "Git"、"View"、"Terminal"）。 */
  category: string;
  /** 命令面板按操作对象分类；未填写时展示于“其他”。 */
  paletteGroup?: PaletteGroupId;
  /** 额外搜索关键词（别名），提升模糊匹配命中率。 */
  keywords?: string[];
  /** 展示用快捷键文本，例如 "Ctrl+Shift+E"。 */
  keybindingHint?: string;
  /** 是否在当前上下文可用；返回 false 时置灰。 */
  enabled?: (ctx: CommandContext) => boolean;
  /** 不可用原因；同时用于列表展示和执行拦截。 */
  disabledReason?: (ctx: CommandContext) => string | undefined;
  /** 写操作执行前及确认后重新校验状态。 */
  revalidate?: boolean;
  /** 是否在命令面板中展示；false 时仅能通过 ID 显式输入匹配。 */
  hiddenInPalette?: boolean;
  /** 需要在面板内展开参数层（分支选择、提交消息等），而不是关闭面板再跳窗口。 */
  paletteLayer?: boolean;
  /** 需要留在面板内完成确认（执行前展示真实范围），不能先关面板再弹窗。 */
  paletteConfirm?: boolean;
  /** 所属界面菜单，例如 "scm" / "commit"，供面板菜单复用同一份命令定义。 */
  menu?: Array<"scm" | "commit" | "branch">;
  /** 命令面板第二行补充说明，例如执行范围。 */
  detail?: string | ((ctx: CommandContext) => string | undefined);
  /** 执行逻辑。 */
  run: (ctx: CommandContext) => void | Promise<void>;
}

export class CommandRegistry {
  private commands = new Map<string, Command>();
  private running = new Set<string>();
  private listeners = new Set<() => void>();

  register(...commands: Command[]): void {
    for (const cmd of commands) {
      if (this.commands.has(cmd.id)) {
        // 重复注册直接覆盖，便于插件式扩展与 HMR
        this.commands.delete(cmd.id);
      }
      this.commands.set(cmd.id, cmd);
    }
    this.emit();
  }

  unregister(id: string): void {
    if (this.commands.delete(id)) this.emit();
  }

  get(id: string): Command | undefined {
    return this.commands.get(id) ?? this.all().find((cmd) => cmd.aliases?.includes(id));
  }

  all(): Command[] {
    return [...this.commands.values()];
  }

  async execute(id: string, ctx: CommandContext): Promise<void> {
    const cmd = this.get(id);
    if (!cmd) throw new Error(`unknown command: ${id}`);
    const executionKey = `${ctx.repoPath ?? ""}:${cmd.id}`;
    if (this.running.has(executionKey)) return;
    this.running.add(executionKey);
    let progress: ReturnType<NonNullable<CommandContext["notify"]>> | undefined;
    try {
      const check = () => {
        const reason = getCommandDisabledReason(cmd, ctx);
        if (reason) throw new Error(`command not available in current context: ${id}（${reason}）`);
      };
      check();
      if (cmd.revalidate && !/^git\.(fetch|pull|push|publish|sync|mergeBranch|createWorktree)/.test(cmd.id)) {
        const label = cmd.title.match(/[（(]([^()（）]*[一-龥][^()（）]*)[)）]$/)?.[1] ?? cmd.title;
        progress = ctx.notify?.({ kind: "info", text: `正在执行：${label}…`, progress: true, source: ctx.repoPath });
      }
      if (cmd.revalidate && ctx.revalidate) ctx = await ctx.revalidate(ctx, cmd.id);
      check();
      if (ctx.confirm) {
        if (!await confirmGitCommand(cmd.id, cmd.title, ctx.repoPath, ctx.confirm)) return;
      } else if (!await confirmGitCommand(cmd.id, cmd.title, ctx.repoPath)) return;
      // 确认框打开期间，仓库状态可能已发生变化。
      if (cmd.revalidate && ctx.revalidate) ctx = await ctx.revalidate(ctx, cmd.id);
      check();
      await cmd.run(ctx);
      recordCommandUse(cmd.id);
    } finally {
      progress?.close();
      this.running.delete(executionKey);
    }
  }

  /** 订阅变更，供 UI 重新渲染。返回取消订阅函数。 */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

/** 简单模糊匹配：按字符顺序命中，连续命中与开头命中加权。 */
export function fuzzyScore(query: string, target: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = target.toLowerCase();

  // 直接子串命中优先级最高
  const idx = t.indexOf(q);
  if (idx >= 0) {
    return 1000 - idx + (idx === 0 ? 100 : 0);
  }

  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      streak += 1;
      score += 10 + streak * 2;
      qi += 1;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : 0;
}

/**
 * 分层命中权重。
 *
 * 单纯用 `fuzzyScore` 排序会让「精确 ID」「ID 前缀」「标题子串」得到相同分数，
 * 于是并列后按标题字典序决定先后 —— 这正是 `git.commitStaged` 会命中
 * `git.commitStagedAmend` 的原因。分层评分让「用户明确输入的标识」永远压过
 * 「标题里恰好出现这几个字」。
 */
const MATCH_EXACT = 5000;
const MATCH_ID_PREFIX_BASE = 4000;
const MATCH_TITLE_WORD_BASE = 3000;
const MATCH_TITLE_BASE = 2500;
const MATCH_KEYWORD_BASE = 2000;

function wordIndex(target: string, query: string): number {
  const idx = target.indexOf(query);
  if (idx < 0) return -1;
  // 只把「词首」当作强命中：`git.pull` 命中 `Git: Pull` 的 Pull，而不是 Plus 中间的 ull。
  if (idx === 0) return 0;
  const before = target[idx - 1];
  if (!/[a-z0-9]/.test(before)) return idx;
  return -1;
}

function matchScore(command: Command, query: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const identifiers = [command.id, ...(command.aliases ?? [])].map((value) =>
    value.toLowerCase(),
  );
  if (identifiers.includes(q)) return MATCH_EXACT;
  const prefixDeltas = identifiers
    .filter((value) => value.startsWith(q))
    .map((value) => value.length - q.length);
  if (prefixDeltas.length) return MATCH_ID_PREFIX_BASE - Math.min(...prefixDeltas);

  const title = command.title.toLowerCase();
  const word = wordIndex(title, q);
  if (word >= 0) return MATCH_TITLE_WORD_BASE - word;
  const at = title.indexOf(q);
  if (at >= 0) return MATCH_TITLE_BASE - at;

  let keyword = 0;
  for (const haystack of [...(command.keywords ?? []), ...(command.aliases ?? [])]) {
    const idx = haystack.toLowerCase().indexOf(q);
    if (idx >= 0) keyword = Math.max(keyword, MATCH_KEYWORD_BASE - idx);
  }
  if (keyword) return keyword;

  // 最后才退到「按顺序包含字符」的宽松匹配。
  return Math.min(1000, fuzzyScore(q, title));
}

export function getCommandDisabledReason(command: Command, ctx: CommandContext): string | undefined {
  return command.disabledReason?.(ctx)
    ?? (command.enabled && !command.enabled(ctx) ? "当前上下文不可用，请先打开仓库或检查操作条件" : undefined);
}

export interface CommandMatch {
  command: Command;
  score: number;
  disabledReason?: string;
}

export interface MatchOptions {
  /** 覆盖 MRU 顺序；测试与「不依赖浏览器存储」的场景使用。 */
  recent?: string[];
}

/** 按查询串过滤并排序命令。 */
export function matchCommands(
  commands: Command[],
  query: string,
  ctx: CommandContext,
  options: MatchOptions = {},
): CommandMatch[] {
  const trimmed = query.trim();
  const cleanQuery = trimmed.startsWith(">") ? trimmed.slice(1).trimStart() : trimmed;
  const recent = options.recent ?? recentCommandIds();
  const recentRank = new Map(recent.map((id, index) => [id, index]));

  const results: CommandMatch[] = [];
  for (const cmd of commands) {
    const score = matchScore(cmd, cleanQuery);
    if (!score) continue;
    // 隐藏命令只在用户明确输入其 ID/别名时出现（VS Code 的显式输入逃生口）。
    if (cmd.hiddenInPalette && (cleanQuery === "" || score < MATCH_ID_PREFIX_BASE)) continue;
    results.push({ command: cmd, score, disabledReason: getCommandDisabledReason(cmd, ctx) });
  }
  results.sort(
    (a, b) =>
      b.score - a.score ||
      (recentRank.get(a.command.id) ?? Number.POSITIVE_INFINITY) -
        (recentRank.get(b.command.id) ?? Number.POSITIVE_INFINITY) ||
      a.command.id.length - b.command.id.length ||
      a.command.title.localeCompare(b.command.title, undefined, { numeric: true }),
  );
  return results;
}

export type { ReactNode };
