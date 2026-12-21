/**
 * 规范化提交信息表单 (Conventional Commits Form) —— VS Code Dark Modern 100% 原子化实现
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Check, Loader2, MoreHorizontal } from "lucide-react";
import type { MenuEntry } from "../commands/menus";
import type { AiCommitDraft } from "../ai/types";
import type { DraftEditableField } from "../ai/message";
import { AiCommitAssistant, type CommitAiContext } from "./AiCommitAssistant";

export type { CommitAiContext } from "./AiCommitAssistant";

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
  /** 提供后启用 AI 提交助手；未提供时保持原有表单行为。 */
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
    const [touched, setTouched] = useState<Set<DraftEditableField>>(() => new Set());

    const markTouched = (field: DraftEditableField) => {
      setTouched((current) => {
        if (current.has(field)) return current;
        const next = new Set(current);
        next.add(field);
        return next;
      });
    };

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
        setTouched(new Set());
      }
      previousMessage.current = initialMessage;
    }, [initialMessage]);

    const applyAiDraft = (draft: AiCommitDraft) => {
      if (COMMIT_TYPES.some((option) => option.value === draft.type)) setType(draft.type);
      setScope(draft.scope);
      setSubject(draft.subject);
      setBody(draft.body);
      setBreaking(draft.breaking);
      if (draft.body.trim() || draft.breaking.trim()) setShowMore(true);
      setTouched(new Set());
      setSubmissionError(null);
    };

    const handlePlanCommitted = async () => {
      setSubject("");
      setBody("");
      setBreaking("");
      setCloses("");
      setTouched(new Set());
      setSubmissionError(null);
      await aiContext?.onPlanCommitted?.();
    };

    const currentMessage = useRef(activeMessage);
    currentMessage.current = activeMessage;
    const handleExecuteCommit = async (action: "commit" | "commitAndPush") => {
      if (
        !isMessageValid ||
        hasConflicts ||
        stagedCount === 0 ||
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
          setTouched(new Set());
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
      if (!onPush || pushLoading) return;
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
              disabled={committing}
              className="flex-1 min-w-0 bg-[#2b3037] text-[#d4d9df] border border-[#39414b] focus:border-[#3f8f68] outline-none rounded-lg px-1.5 py-1 text-[12px] cursor-pointer"
              value={type}
              onChange={(e) => { setType(e.target.value); markTouched("type"); }}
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
              disabled={committing}
              type="text"
              className="w-[108px] shrink-0 bg-[#2b3037] text-[#d4d9df] placeholder-[#7f8995] border border-[#39414b] focus:border-[#3f8f68] outline-none rounded-lg px-2 py-1 text-[12px]"
              placeholder="模块 (选填)"
              value={scope}
              onChange={(e) => { setScope(e.target.value); markTouched("scope"); }}
            />
          </div>

          <div className="flex items-center gap-1.5">
            <input
              disabled={committing}
              autoFocus={autoFocus}
              type="text"
              className={`${inputCls} commit-input min-w-0 flex-1`}
              placeholder="消息 (Ctrl+Enter 提交)"
              value={subject}
              onChange={(e) => { setSubject(e.target.value); markTouched("subject"); }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  handleExecuteCommit("commit");
                }
              }}
            />
            {aiContext && (
              <AiCommitAssistant
                context={{ ...aiContext, onPlanCommitted: handlePlanCommitted }}
                stagedCount={stagedCount}
                hasConflicts={hasConflicts}
                allowedTypes={ALLOWED_COMMIT_TYPES}
                disabled={committing}
                noVerify={noVerify}
                currentFields={{ type, scope, subject, body, breaking }}
                touched={touched}
                onApplyDraft={applyAiDraft}
              />
            )}
          </div>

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
                disabled={committing}
                className={`${inputCls} resize-y min-h-[54px]`}
                placeholder="详细说明 (选填，分行描述变更细节)"
                rows={3}
                value={body}
                onChange={(e) => { setBody(e.target.value); markTouched("body"); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    handleExecuteCommit("commit");
                  }
                }}
              />
              <textarea
                disabled={committing}
                className={`${inputCls} resize-y min-h-[40px]`}
                placeholder="破坏性更新 (选填，例如 BREAKING CHANGE 说明)"
                rows={2}
                value={breaking}
                onChange={(e) => { setBreaking(e.target.value); markTouched("breaking"); }}
              />
              <input
                disabled={committing}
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
          <input type="checkbox" className="accent-[#3f8f68]" checked={noVerify} disabled={committing || syncLoading} onChange={event => onNoVerifyChange?.(event.target.checked)} />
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
              stagedCount === 0 && needsPublish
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
                className="flex h-[28px] w-[26px] items-center justify-center rounded-lg border-0 bg-white/5 text-[#d4d9df] transition-colors hover:bg-[#2d3239] hover:text-white"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label="更多提交操作"
                title="更多提交操作"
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
