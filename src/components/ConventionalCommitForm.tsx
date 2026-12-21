/**
 * 规范化提交信息表单 (Conventional Commits Form) —— VS Code Dark Modern 100% 原子化实现
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronUp, Loader2, MoreHorizontal, Sparkles, Square } from "lucide-react";
import type { MenuEntry } from "../commands/menus";
import type { AiCommitDraft } from "../ai/types";
import { useAiCommitGeneration } from "../ai/useAiCommitGeneration";

/** AI 只读取对应工作区的暂存区；命令面板不提供 AI 入口。 */
export interface CommitAiContext {
  workspace: string;
}

export interface CommitTypeOption {
  value: string;
  label: string;
  desc: string;
  badgeColor: string;
}

export const COMMIT_TYPES: CommitTypeOption[] = [
  { value: "feat", label: "Features", desc: "新功能", badgeColor: "#10b981" },
  { value: "fix", label: "Bug Fixes", desc: "Bug 修复", badgeColor: "#ef4444" },
  {
    value: "docs",
    label: "Documentation",
    desc: "文档更新",
    badgeColor: "#3b82f6",
  },
  {
    value: "style",
    label: "Styles",
    desc: "代码格式/样式",
    badgeColor: "#8b5cf6",
  },
  {
    value: "refactor",
    label: "Code Refactoring",
    desc: "重构",
    badgeColor: "#f59e0b",
  },
  {
    value: "perf",
    label: "Performance",
    desc: "性能优化",
    badgeColor: "#ec4899",
  },
  { value: "test", label: "Tests", desc: "测试用例", badgeColor: "#06b6d4" },
  {
    value: "build",
    label: "Build System",
    desc: "构建系统/依赖",
    badgeColor: "#64748b",
  },
  {
    value: "ci",
    label: "Continuous Integration",
    desc: "CI/CD 配置",
    badgeColor: "#6366f1",
  },
  { value: "chore", label: "Chores", desc: "杂项/维护", badgeColor: "#78716c" },
  {
    value: "revert",
    label: "Reverts",
    desc: "回退提交",
    badgeColor: "#e11d48",
  },
];

const ALLOWED_COMMIT_TYPES = COMMIT_TYPES.map((type) => type.value);

export function buildCommitMessage(
  type: string,
  scope: string,
  subject: string,
  body: string,
  breaking?: string,
  closes?: string,
): string {
  const cleanSubject = subject.trim();
  if (!cleanSubject) return "";

  const cleanScope = scope.trim();
  const header = cleanScope
    ? `${type}(${cleanScope}): ${cleanSubject}`
    : `${type}: ${cleanSubject}`;

  const parts = [header];
  if (body.trim()) {
    parts.push("", body.trim());
  }
  if (breaking?.trim()) {
    parts.push("", `BREAKING CHANGE: ${breaking.trim()}`);
  }
  if (closes?.trim()) {
    const issueText = closes.trim().startsWith("#")
      ? `Closes ${closes.trim()}`
      : `Closes #${closes.trim()}`;
    parts.push("", issueText);
  }

  return parts.join("\n");
}

export function extractScopeFromBranch(
  branch: string | null | undefined,
): string {
  if (!branch) return "";
  const cleanBranch = branch.trim();
  if (!cleanBranch) return "";

  const ticketMatch = cleanBranch.match(
    /(?:^|[^a-zA-Z0-9])([a-zA-Z]+[a-zA-Z0-9]*-\d+)(?:[^a-zA-Z0-9]|$)/,
  );
  if (ticketMatch && ticketMatch[1]) {
    return ticketMatch[1].toUpperCase();
  }

  const ignored = new Set([
    "main",
    "master",
    "develop",
    "dev",
    "test",
    "staging",
    "prod",
    "production",
    "release",
    "head",
  ]);
  if (ignored.has(cleanBranch.toLowerCase())) {
    return "";
  }

  const prefixRegex =
    /^(?:feature|feat|fix|bugfix|hotfix|chore|refactor|perf|test|docs|release)[/_-]/i;
  let remaining = cleanBranch.replace(prefixRegex, "");
  if (!remaining) return "";

  if (remaining.includes("/")) {
    const parts = remaining.split("/").filter(Boolean);
    if (parts.length > 0) {
      remaining = parts[0];
    }
  }

  if (remaining.includes("-")) {
    const segments = remaining.split("-").filter(Boolean);
    if (segments.length > 1 && segments[0].length <= 20) {
      return segments[0];
    }
  }

  return remaining;
}

export type CommitAction = (
  message: string,
) => void | boolean | Promise<void | boolean>;

interface Props {
  noVerify?: boolean;
  onNoVerifyChange?: (value: boolean) => void;
  initialMessage?: string;
  onMessageChange?: (message: string) => void;
  branch?: string | null;
  stagedCount: number;
  needsPublish?: boolean;
  canPublish?: boolean;
  totalChangesCount?: number;
  hasConflicts: boolean;
  onCommit: CommitAction;
  onCommitAndPush: CommitAction;
  onAmend?: (message: string) => void;
  onStageAllAndCommit?: (message: string) => void;
  ahead?: number;
  behind?: number;
  onPush?: () => void | Promise<void>;
  syncLoading?: boolean;
  /** 「更多提交操作」菜单：与命令面板共用同一份命令定义。 */
  menuEntries?: MenuEntry[];
  onMenuCommand?: (id: string) => void;
  /** 嵌入命令面板时去掉侧栏底色并允许焦点直接落在消息输入框。 */
  embedded?: boolean;
  autoFocus?: boolean;
  /** 提供后显示 AI 生成图标；只生成并回填一条消息，不会暂存或提交。 */
  aiContext?: CommitAiContext;
}

const inputCls =
  "w-full bg-[#2b3037] text-[#d4d9df] placeholder-[#7f8995] border border-[#39414b] focus:border-[#3f8f68] outline-none rounded-lg px-2 py-1 text-[12px] transition-colors";

export const ConventionalCommitForm = React.memo(
  function ConventionalCommitForm({
    noVerify = false,
    onNoVerifyChange,
    initialMessage = "",
    onMessageChange,
    branch,
    stagedCount,
    needsPublish = false,
    canPublish = true,
    totalChangesCount: _totalChangesCount = 0,
    hasConflicts,
    onCommit,
    onCommitAndPush,
    onAmend: _onAmend,
    onStageAllAndCommit: _onStageAllAndCommit,
    ahead = 0,
    behind: _behind = 0,
    onPush,
    syncLoading = false,
    menuEntries,
    onMenuCommand,
    embedded = false,
    autoFocus = false,
    aiContext,
  }: Props) {
    const initial = useRef(
      initialMessage.match(
        /^(\w+)(?:\(([^)]+)\))?:\s*([^\n]*)(?:\n+([\s\S]*))?$/,
      ),
    );
    const [type, setType] = useState<string>(initial.current?.[1] ?? "feat");
    const [scope, setScope] = useState<string>(
      () => initial.current?.[2] ?? extractScopeFromBranch(branch),
    );
    const [subject, setSubject] = useState(
      initial.current?.[3] ?? initialMessage.split("\n")[0],
    );
    const [body, setBody] = useState(initial.current?.[4] ?? "");
    const [breaking, setBreaking] = useState("");
    const [closes, setCloses] = useState("");

    const prevBranchRef = useRef<string | null | undefined>(branch);

    useEffect(() => {
      if (prevBranchRef.current !== branch) {
        prevBranchRef.current = branch;
        const autoScope = extractScopeFromBranch(branch);
        setScope(autoScope);
      }
    }, [branch]);

    const [showMore, setShowMore] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [pushLoading, setPushLoading] = useState(false);
    const [committing, setCommitting] = useState(false);
    const [submissionError, setSubmissionError] = useState<string | null>(null);
    const submitting = useRef(false);

    const applyAiDraft = (draft: AiCommitDraft) => {
      if (COMMIT_TYPES.some((option) => option.value === draft.type)) setType(draft.type);
      setScope(draft.scope);
      setSubject(draft.subject);
      setBody(draft.body);
      setBreaking(draft.breaking);
      if (draft.body.trim() || draft.breaking.trim()) setShowMore(true);
      setSubmissionError(null);
    };

    const ai = useAiCommitGeneration({
      workspace: aiContext?.workspace ?? "",
      allowedTypes: ALLOWED_COMMIT_TYPES,
      disabled: !aiContext || committing || syncLoading,
      onApplyDraft: applyAiDraft,
    });
    const aiActive = ai.active;
    const fieldsDisabled = committing || aiActive;
    const aiDisabled = aiActive || committing || syncLoading || hasConflicts || stagedCount <= 0;
    const aiTitle = hasConflicts
      ? "存在未解决的冲突文件，无法生成提交信息"
      : stagedCount <= 0
        ? "请先暂存要提交的更改（AI 仅使用暂存区）"
        : committing
          ? "正在提交，暂时无法使用 AI 生成提交信息"
          : syncLoading
            ? "正在执行 Git 操作，暂时无法使用 AI 生成提交信息"
            : aiActive
              ? "正在生成提交信息…"
              : "AI 生成提交信息（仅使用暂存区）";
    const aiNoticeClass =
      ai.status === "error"
        ? "border-[#c74e39]/25 bg-[#c74e39]/10 text-[#f4aa9d]"
        : ai.status === "unconfigured"
          ? "border-[#d7ba7d]/25 bg-[#d7ba7d]/10 text-[#e7cfa7]"
          : ai.status === "success"
            ? "border-[#3f8f68]/30 bg-[#3f8f68]/10 text-[#a9d8bd]"
            : "border-white/[0.06] bg-white/[0.03] text-[#b9c6d3]";

    const activeMessage = useMemo(() => {
      return buildCommitMessage(type, scope, subject, body, breaking, closes);
    }, [type, scope, subject, body, breaking, closes]);

    const isMessageValid = Boolean(activeMessage.trim());
    const previousMessage = useRef(initialMessage);
    useEffect(() => {
      onMessageChange?.(activeMessage);
    }, [activeMessage, onMessageChange]);
    useEffect(() => {
      // Palette commits clear the shared draft after success too.
      if (!initialMessage && previousMessage.current) {
        setSubject("");
        setBody("");
        setBreaking("");
        setCloses("");
      }
      previousMessage.current = initialMessage;
    }, [initialMessage]);

    const currentMessage = useRef(activeMessage);
    currentMessage.current = activeMessage;
    const handleExecuteCommit = async (action: "commit" | "commitAndPush") => {
      if (
        !isMessageValid ||
        hasConflicts ||
        stagedCount === 0 ||
        aiActive ||
        committing ||
        submitting.current
      )
        return;
      submitting.current = true;
      setCommitting(true);
      setSubmissionError(null);
      const message = activeMessage;
      try {
        const result = await (action === "commit"
          ? onCommit(message)
          : onCommitAndPush(message));
        if (result !== false && currentMessage.current === message) {
          setSubject("");
          setBody("");
          setBreaking("");
          setCloses("");
        }
      } catch (error) {
        setSubmissionError(
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        submitting.current = false;
        setCommitting(false);
      }
    };

    const handlePushOnly = async () => {
      if (!onPush || pushLoading || aiActive) return;
      setPushLoading(true);
      setSubmissionError(null);
      try {
        await onPush();
      } catch (error) {
        setSubmissionError(
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        setPushLoading(false);
      }
    };

    return (
      <div className={(embedded ? "px-3 pt-2 pb-1 flex flex-col gap-1.5" : "px-2.5 py-2 bg-[#17191d] flex flex-col gap-1.5 shrink-0")}>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <select
              disabled={fieldsDisabled}
              className="flex-1 min-w-0 bg-[#2b3037] text-[#d4d9df] border border-[#39414b] focus:border-[#3f8f68] outline-none rounded-lg px-1.5 py-1 text-[12px] cursor-pointer"
              value={type}
              onChange={(e) => setType(e.target.value)}
              title="选择提交类型"
            >
              {COMMIT_TYPES.map((t) => (
                <option
                  key={t.value}
                  value={t.value}
                  className="bg-[#272b31] text-[#d4d9df]"
                >
                  {t.label} ({t.value})
                </option>
              ))}
            </select>

            <input
              disabled={fieldsDisabled}
              type="text"
              className="w-[108px] shrink-0 bg-[#2b3037] text-[#d4d9df] placeholder-[#7f8995] border border-[#39414b] focus:border-[#3f8f68] outline-none rounded-lg px-2 py-1 text-[12px]"
              placeholder="模块 (选填)"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            />
          </div>

          <div className="flex items-center gap-1.5">
            <input
              disabled={fieldsDisabled}
              autoFocus={autoFocus}
              type="text"
              className={`${inputCls} commit-input min-w-0 flex-1`}
              placeholder="消息 (Ctrl+Enter 提交)"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  handleExecuteCommit("commit");
                }
              }}
            />
            {aiContext && (
              <button
                type="button"
                className="inline-flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-lg border border-[#4a7f64]/45 bg-[#233a2f] p-0 text-[#b5dfc5] transition-colors hover:border-[#5d9e7b]/60 hover:bg-[#2a4939] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#7db696] disabled:cursor-default disabled:opacity-45"
                aria-label="AI 生成提交信息"
                aria-busy={aiActive}
                title={aiTitle}
                disabled={aiDisabled}
                onClick={ai.start}
              >
                {aiActive ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} strokeWidth={2} />}
              </button>
            )}
          </div>

          {ai.message && (
            <div
              role={ai.status === "error" ? "alert" : "status"}
              className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] leading-snug ${aiNoticeClass}`}
            >
              {aiActive ? (
                <Loader2 size={12} className="shrink-0 animate-spin text-[#8fc9aa]" />
              ) : ai.status === "success" ? (
                <Check size={12} className="shrink-0" />
              ) : ai.status === "error" || ai.status === "unconfigured" ? (
                <AlertTriangle size={12} className="shrink-0" />
              ) : (
                <Sparkles size={12} className="shrink-0" />
              )}
              <span
                className={aiActive ? "min-w-0 flex-1 truncate" : "min-w-0 flex-1 break-words"}
                title={aiActive && ai.message ? ai.message : undefined}
              >
                {ai.message}
              </span>
              {aiActive && (
                <button
                  type="button"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10.5px] text-[#d7dee5] transition-colors hover:bg-white/10"
                  onClick={ai.stop}
                >
                  <Square size={8} fill="currentColor" /> 停止
                </button>
              )}
            </div>
          )}

          <div className="flex items-center">
            <button
              type="button"
              className="inline-flex items-center gap-1 text-[11px] text-[#7f8995] hover:text-[#d4d9df] hover:bg-[#2d3239] bg-transparent border-none px-1.5 py-0.5 -ml-1.5 rounded-lg cursor-pointer transition-colors"
              onClick={() => setShowMore((v) => !v)}
            >
              {showMore ? (
                <>
                  <ChevronUp size={12} strokeWidth={2} />
                  <span>收起更多</span>
                </>
              ) : (
                <>
                  <ChevronDown size={12} strokeWidth={2} />
                  <span>更多 (详细说明 / 破坏性更新 / ISSUE)</span>
                </>
              )}
            </button>
          </div>

          {showMore && (
            <div className="flex flex-col gap-1.5 pt-0.5">
              <textarea
                disabled={fieldsDisabled}
                className={`${inputCls} resize-y min-h-[54px]`}
                placeholder="详细说明 (选填，分行描述变更细节)"
                rows={3}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    handleExecuteCommit("commit");
                  }
                }}
              />
              <textarea
                disabled={fieldsDisabled}
                className={`${inputCls} resize-y min-h-[40px]`}
                placeholder="破坏性更新 (选填，例如 BREAKING CHANGE 说明)"
                rows={2}
                value={breaking}
                onChange={(e) => setBreaking(e.target.value)}
              />
              <input
                disabled={fieldsDisabled}
                type="text"
                className={inputCls}
                placeholder="关闭的 ISSUE (选填，例如 #123)"
                value={closes}
                onChange={(e) => setCloses(e.target.value)}
              />
            </div>
          )}

          {subject.trim() && (
            <div
              className="px-2.5 py-1.5 rounded-xl bg-white/5 text-[11px] text-[#99a2ad] truncate"
              title="实时生成的 Commit 信息"
            >
              <span className="text-[#7f8995] mr-1.5">预览:</span>
              <code className="font-mono text-[#73c991]">
                {scope.trim()
                  ? `${type}(${scope.trim()}): ${subject.trim()}`
                  : `${type}: ${subject.trim()}`}
              </code>
            </div>
          )}
        </div>

        <label className="flex items-center gap-2 text-[11px] text-[#99a2ad]" title="使用 --no-verify 跳过本次提交的 pre-commit 和 commit-msg 校验；提交成功后自动恢复">
          <input type="checkbox" className="accent-[#3f8f68]" checked={noVerify} disabled={fieldsDisabled || syncLoading} onChange={event => onNoVerifyChange?.(event.target.checked)} />
          跳过本次校验
        </label>
        {submissionError && (
          <div role="alert" className="text-xs text-[#f48771]">
            {submissionError}
          </div>
        )}
        <div className="flex items-stretch gap-1 pt-0.5">
          <button
            type="button"
            className="flex-1 h-[28px] min-w-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#3f8f68] hover:bg-[#357a59] disabled:bg-[#3f8f68]/45 disabled:text-white/50 disabled:cursor-default text-white text-[12px] font-medium border-none cursor-pointer transition-colors"
            disabled={
              pushLoading ||
              committing ||
              aiActive ||
              syncLoading ||
              (stagedCount === 0
                ? (!needsPublish && ahead === 0) || !onPush || !canPublish
                : hasConflicts || !isMessageValid)
            }
            onClick={() => {
              if (stagedCount === 0 && (needsPublish || ahead > 0))
                void handlePushOnly();
              else void handleExecuteCommit("commit");
            }}
            title={
              aiActive
                ? "AI 正在生成提交信息，请等待完成或先停止生成"
                : stagedCount === 0 && needsPublish
                ? canPublish
                  ? "发布当前本地分支到远程，并设置上游"
                  : "请先创建第一个提交，再发布分支"
                : stagedCount === 0 && ahead > 0
                  ? pushLoading
                    ? "正在推送本地提交…"
                    : `推送本地领先的 ${ahead} 个提交到远程仓库`
                  : hasConflicts
                    ? "存在未解决的冲突文件，无法提交"
                    : stagedCount === 0
                      ? "暂存区为空，请先暂存文件后再提交"
                      : !isMessageValid
                        ? "请输入提交简述 (Ctrl+Enter 提交)"
                        : "提交已暂存的变更 (Ctrl+Enter)"
            }
          >
            {pushLoading ? (
              <Loader2 size={14} strokeWidth={2} className="animate-spin" />
            ) : (
              <Check size={14} strokeWidth={2} />
            )}
            <span className="truncate">
              {committing
                ? "提交中…"
                : pushLoading
                  ? needsPublish
                    ? "发布中…"
                    : "推送中…"
                  : stagedCount > 0
                    ? `提交 (${stagedCount})`
                    : needsPublish
                      ? "发布分支"
                      : ahead > 0
                        ? `推送 (${ahead})`
                        : "提交"}
            </span>
          </button>
          {menuEntries && menuEntries.length > 0 && (
            <div className="relative shrink-0">
              <button
                type="button"
                className="flex h-[28px] w-[26px] items-center justify-center rounded-lg border-0 bg-white/5 text-[#d4d9df] transition-colors hover:bg-[#2d3239] hover:text-white disabled:cursor-default disabled:opacity-40"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label="更多提交操作"
                title="更多提交操作"
                disabled={aiActive || committing || syncLoading}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <MoreHorizontal size={14} strokeWidth={2} />
              </button>
              {menuOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
                  <div
                    role="menu"
                    className="absolute bottom-full right-0 z-40 mb-1 w-[240px] rounded-xl border border-white/10 bg-[#1e2226] p-1 text-[12px] text-[#d4d9df] shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
                  >
                    {menuEntries.map((entry, index) =>
                      entry.kind === "separator" ? (
                        <div key={`separator-${index}`} className="my-1 h-[1px] bg-[#39414b]" />
                      ) : (
                        <button
                          key={entry.id}
                          type="button"
                          role="menuitem"
                          disabled={!!entry.disabledReason}
                          title={entry.disabledReason}
                          className="block w-full cursor-pointer truncate rounded-lg border-none bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[#d4d9df] transition-colors hover:bg-[#2d3239] hover:text-white disabled:cursor-default disabled:text-[#7f8995]"
                          onClick={() => {
                            setMenuOpen(false);
                            onMenuCommand?.(entry.id);
                          }}
                        >
                          {entry.title}
                        </button>
                      ),
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    );
  },
);
