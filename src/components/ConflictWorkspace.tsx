import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  GitMerge,
  MoreHorizontal,
  Redo2,
  Undo2,
} from "lucide-react";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import type { ConflictMergeApply, ConflictMergeData } from "../historyTypes";
import { confirmGitAction } from "../commands/confirmation";
import {
  parseConflictDocument,
  summarizeConflictDocument,
  type ConflictSummary,
} from "../utils/conflictDocument";
import { resolveWholeFile } from "../utils/conflictResolution";
import { cleanMergeAncestor } from "../utils/mergeMarkers";
import {
  legacyMergeDraftExists,
  mergeDraftKey,
  previousMergeDraft,
  readMergeDraft,
  removeLegacyMergeDraft,
  removeMergeDraft,
  saveMergeDraft,
  type MergeDraft,
} from "../utils/mergeDrafts";
import {
  ConflictInlineEditor,
  type ConflictCompareRequest,
  type ConflictInlineEditorHandle,
} from "./ConflictInlineEditor";
import { ConflictCodeBlock } from "./ConflictCodeBlock";

interface Props {
  workspace?: string;
  files: ConflictMergeData[];
  initialPath?: string;
  loading: boolean;
  error: string | null;
  operation?: string | null;
  onApply: (input: ConflictMergeApply) => Promise<void>;
  onReload: () => Promise<void>;
  onContinue?: () => Promise<void>;
  onClose: () => void;
  onSelectFile?: (path: string) => void;
  closeGuard?: { current: () => Promise<boolean> };
}

type CompareState =
  | { kind: "block"; index: number; ours: string; theirs: string; base: string | null }
  | { kind: "base"; content: string };

interface InitialState {
  text: string;
  exists: boolean;
  summary: ConflictSummary;
  olderDraft: MergeDraft | null;
}

const normalizeText = (text: string) => text.replace(/\r\n/g, "\n");

const iconButton =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#aeb8c2] transition-colors hover:bg-[#323941] hover:text-[#f4f6f8] disabled:cursor-default disabled:opacity-35 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#3f8f68]";
const menuButton =
  "flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[#dfe4e9] transition-colors hover:bg-[#2d3239] disabled:cursor-default disabled:opacity-35";
const secondaryButton =
  "inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-[#252a30] px-3 py-1.5 text-[11.5px] text-[#d1d7de] transition-colors hover:border-white/20 hover:bg-[#2e353d] hover:text-white disabled:cursor-default disabled:opacity-40";
const primaryButton =
  "inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#3f8f68] px-3 py-1.5 text-[12px] text-white transition-colors hover:bg-[#357a59] disabled:cursor-default disabled:opacity-40";
/** File selection belongs to Source Control. This area resolves the selected file's conflict text. */
export function ConflictWorkspace(props: Props) {
  const selected = props.files.find((file) => file.path === props.initialPath) ?? props.files[0] ?? null;
  const [reload, setReload] = useState(0);
  const [continuing, setContinuing] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);

  useEffect(() => {
    if (selected && selected.path !== props.initialPath) props.onSelectFile?.(selected.path);
  }, [selected?.path, props.initialPath, props.onSelectFile]);

  const continueOperation = async () => {
    if (!props.onContinue || continuing) return;
    setContinuing(true);
    setContinueError(null);
    try {
      await props.onContinue();
      props.onClose();
    } catch (error) {
      setContinueError(String(error));
    } finally {
      setContinuing(false);
    }
  };

  return (
    <section
      role="region"
      aria-label="解决合并冲突"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[#1e2226]"
    >
      {props.loading ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-[#99a2ad]">
          正在读取冲突文件…
        </div>
      ) : props.error ? (
        <div role="alert" className="p-4 text-[13px] text-[#f48771]">
          {props.error}
          <button
            type="button"
            className="ml-3 rounded-lg px-2 py-1 text-[11px] text-[#d1d7de] hover:bg-white/10"
            onClick={() => void props.onReload()}
          >
            重新加载
          </button>
        </div>
      ) : selected ? (
        <MergeFile
          key={
            (props.workspace ?? "") +
            selected.path +
            selected.version_token +
            selected.worktree_token +
            reload
          }
          {...props}
          file={selected}
          onReload={async () => {
            await props.onReload();
            setReload((value) => value + 1);
          }}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-[#99a2ad]">
          <span>没有未解决的冲突文件</span>
          {continueError && (
            <span role="alert" className="text-[#f48771]">
              {continueError}
            </span>
          )}
          <div className="flex gap-2">
            {props.operation && props.onContinue && (
              <button
                type="button"
                className={primaryButton}
                disabled={continuing}
                onClick={() => void continueOperation()}
              >
                {continuing ? "正在继续…" : "继续 " + props.operation}
              </button>
            )}
            <button type="button" className={secondaryButton} disabled={continuing} onClick={props.onClose}>
              关闭
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function MergeFile({
  file,
  workspace = "",
  files,
  onApply,
  onReload,
  onClose,
  onSelectFile,
  closeGuard,
}: Props & { file: ConflictMergeData }) {
  const key = mergeDraftKey(workspace, file);
  const wrap = useCodeWrap();
  const editorRef = useRef<ConflictInlineEditorHandle>(null);
  const moreMenu = useRef<HTMLDetailsElement>(null);

  const [initial] = useState<InitialState>(() => {
    const draft = readMergeDraft(key);
    const text = draft?.content ?? normalizeText(file.initial_result ?? "");
    const exists = draft?.exists ?? (file.initial_result !== null || file.worktree_exists);
    const document = parseConflictDocument(text);
    return {
      text,
      exists,
      summary: summarizeConflictDocument(document, document.blocks.length ? 0 : -1),
      olderDraft: draft ? null : previousMergeDraft(workspace, file),
    };
  });
  const [summary, setSummary] = useState<ConflictSummary>(initial.summary);
  const [exists, setExists] = useState(initial.exists);
  const [persistent, setPersistent] = useState(true);
  const [legacyNotice, setLegacyNotice] = useState(false);
  const [olderDraft, setOlderDraft] = useState<MergeDraft | null>(initial.olderDraft);
  const [compare, setCompare] = useState<CompareState | null>(null);
  const [autoStage, setAutoStage] = useState(() => {
    try {
      return localStorage.getItem("git-hunk.merge.auto-stage") !== "false";
    } catch {
      return true;
    }
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flight = useRef(false);

  const textRef = useRef(initial.text);
  const existsRef = useRef(initial.exists);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRef = useRef<Omit<MergeDraft, "schema">>({
    content: initial.text,
    exists: initial.exists,
    version: file.version_token,
    worktree: file.worktree_token,
    updated: Date.now(),
  });

  const writeDraft = () => {
    latestRef.current = {
      ...latestRef.current,
      content: textRef.current,
      exists: existsRef.current,
      updated: Date.now(),
    };
    return saveMergeDraft(key, latestRef.current);
  };

  const scheduleDraftSave = () => {
    dirtyRef.current = true;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      setPersistent(writeDraft());
    }, 120);
  };

  useEffect(() => {
    if (readMergeDraft(key)) return;
    if (!legacyMergeDraftExists(workspace, file)) return;
    setLegacyNotice(true);
    removeLegacyMergeDraft(workspace, file);
  }, [key, workspace, file]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (dirtyRef.current) {
        dirtyRef.current = false;
        writeDraft();
      }
    },
    [key],
  );

  const handleChange = (text: string) => {
    textRef.current = text;
    if (!existsRef.current && text.length > 0) {
      existsRef.current = true;
      setExists(true);
    }
    setCompare(null);
    scheduleDraftSave();
  };

  const acceptFile = (side: "ours" | "theirs") => {
    if (busy || flight.current) return;
    const result = resolveWholeFile(file, side);
    if (!result.available) return;
    const text = result.content === null ? "" : normalizeText(result.content);
    const nextExists = result.content !== null;
    editorRef.current?.replaceDocument(text);
    textRef.current = text;
    existsRef.current = nextExists;
    setExists(nextExists);
    const document = parseConflictDocument(text);
    setSummary(summarizeConflictDocument(document, document.blocks.length ? 0 : -1));
    setCompare(null);
    setOlderDraft(null);
    scheduleDraftSave();
  };

  const restoreOlderDraft = () => {
    if (!olderDraft || busy || flight.current) return;
    const text = olderDraft.content;
    editorRef.current?.replaceDocument(text);
    textRef.current = text;
    existsRef.current = olderDraft.exists;
    setExists(olderDraft.exists);
    const document = parseConflictDocument(text);
    setSummary(summarizeConflictDocument(document, document.blocks.length ? 0 : -1));
    setCompare(null);
    setOlderDraft(null);
    scheduleDraftSave();
  };

  const handleCompareRequest = (block: ConflictCompareRequest) => {
    if (busy) return;
    setCompare({
      kind: "block",
      index: block.index,
      ours: block.ours,
      theirs: block.theirs,
      base: block.base,
    });
  };

  const openBaseCompare = () => {
    if (busy || file.base_content === null) return;
    setCompare({ kind: "base", content: cleanMergeAncestor(normalizeText(file.base_content)) });
  };

  const canClose = async () => {
    if (flight.current || busy) return false;
    if (dirtyRef.current || readMergeDraft(key) !== null) {
      return confirmGitAction(workspace, "关闭会丢弃未保存的合并结果？", [file.path]);
    }
    return true;
  };

  useLayoutEffect(() => {
    if (!closeGuard) return;
    closeGuard.current = canClose;
    return () => {
      if (closeGuard.current === canClose) closeGuard.current = async () => true;
    };
  });

  const reload = async () => {
    if (flight.current || busy) return;
    if (
      (readMergeDraft(key) !== null || dirtyRef.current) &&
      !(await confirmGitAction(workspace, "丢弃当前草稿并重新读取磁盘？", [file.path]))
    ) {
      return;
    }
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyRef.current = false;
    removeMergeDraft(key);
    setCompare(null);
    try {
      await onReload();
    } catch (cause) {
      setError(String(cause));
    }
  };

  const apply = async (binarySide?: "ours" | "theirs", closeAfter = false) => {
    if (flight.current || busy) return;
    if (!binarySide && (file.binary || summary.hasMarkers || summary.incomplete)) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      const bytes = binarySide
        ? binarySide === "ours"
          ? file.ours_bytes_base64
          : file.theirs_bytes_base64
        : null;
      await onApply({
        path: file.path,
        version_token: file.version_token,
        worktree_token: file.worktree_token,
        result_content: binarySide ? null : existsRef.current ? textRef.current : null,
        result_bytes_base64: bytes,
        stage: autoStage,
      });
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      dirtyRef.current = false;
      removeMergeDraft(key);
      setCompare(null);
      const next = files.find((item) => item.path !== file.path);
      if (closeAfter) onClose();
      else if (next) onSelectFile?.(next.path);
    } catch (cause) {
      setError(String(cause));
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };

  const canApply = !busy && !file.binary && !summary.hasMarkers && !summary.incomplete;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          role="toolbar"
          aria-label="合并工具栏"
          className="relative z-20 flex h-11 shrink-0 items-center gap-1 border-b border-white/[0.06] bg-[#22262b] px-2.5"
        >
          <span
            aria-hidden="true"
            className="ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#2a3037] text-[#e2c08d]"
          >
            <GitMerge size={14} />
          </span>
          <span
            title={file.path}
            className="min-w-0 flex-1 truncate px-1 font-mono text-[12px] text-[#e5e9ee]"
          >
            {file.path}
          </span>
          {!file.binary && (
            <>
              <button
                type="button"
                className={iconButton}
                title="撤销 (Ctrl+Z)"
                aria-label="撤销合并编辑"
                disabled={busy}
                onClick={() => editorRef.current?.undo()}
              >
                <Undo2 size={14} />
              </button>
              <button
                type="button"
                className={iconButton}
                title="重做 (Ctrl+Shift+Z)"
                aria-label="重做合并编辑"
                disabled={busy}
                onClick={() => editorRef.current?.redo()}
              >
                <Redo2 size={14} />
              </button>
              <CodeWrapButton />
            </>
          )}
          <details
            ref={moreMenu}
            className="relative ml-0.5 shrink-0"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }
            }}
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) {
                event.currentTarget.open = false;
              }
            }}
          >
            <summary
              aria-label="更多合并操作"
              title="更多合并操作"
              className={iconButton + " list-none cursor-pointer [&::-webkit-details-marker]:hidden"}
            >
              <MoreHorizontal size={15} />
            </summary>
            <div
              role="menu"
              aria-label="更多合并操作"
              className="absolute right-0 top-full z-50 mt-1 w-56 rounded-xl border border-white/10 bg-[#272b31] p-1 text-[12px] text-[#e5e9ee] shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
              onClick={(event) => {
                const target = (event.target as HTMLElement).closest("button");
                if (target && !target.disabled && moreMenu.current) moreMenu.current.open = false;
              }}
            >
              <button
                type="button"
                role="menuitem"
                className={menuButton}
                disabled={busy || file.binary}
                onClick={() => acceptFile("ours")}
              >
                使用整个本地版本
              </button>
              <button
                type="button"
                role="menuitem"
                className={menuButton}
                disabled={busy || file.binary}
                onClick={() => acceptFile("theirs")}
              >
                使用整个传入版本
              </button>
              <div className="my-1 border-t border-white/5" />
              <button
                type="button"
                role="menuitem"
                className={menuButton}
                disabled={busy || file.base_content === null}
                onClick={openBaseCompare}
              >
                查看共同基准版本
              </button>
              <div className="my-1 border-t border-white/5" />
              <button
                type="button"
                role="menuitem"
                className={menuButton}
                disabled={busy}
                onClick={() => void reload()}
              >
                重新读取磁盘
              </button>
              <button
                type="button"
                role="menuitem"
                className={menuButton}
                disabled={busy}
                onClick={() =>
                  void canClose().then((allowed) => {
                    if (allowed) onClose();
                  })
                }
              >
                关闭合并编辑器
              </button>
            </div>
          </details>
        </header>

        {legacyNotice && (
          <div
            role="status"
            className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/[0.06] bg-[#1c1915] px-3 py-2 text-[11px] text-[#d7ba7d]"
          >
            <span>已忽略不兼容的旧版合并草稿，已重新读取磁盘内容。</span>
            <button
              type="button"
              className="ml-auto rounded-lg px-2 py-0.5 text-[11px] text-[#b9bdc5] hover:bg-white/[0.06]"
              aria-label="关闭旧版草稿提示"
              onClick={() => setLegacyNotice(false)}
            >
              忽略
            </button>
          </div>
        )}

        {summary.incomplete && (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-2 border-b border-[#6b5630]/40 bg-[#2a2217] px-3 py-1.5 text-[11px] text-[#e2c08d]"
          >
            <CircleAlert size={13} aria-hidden="true" className="shrink-0" />
            <span>存在无法识别或不完整的冲突标记，应用前请先修正。</span>
          </div>
        )}

        {file.binary ? (
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
            <div className="w-full max-w-lg rounded-2xl border border-white/[0.08] bg-[#1a1d21] p-6 text-center">
              <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-[#6b5630]/70 bg-[#332b1d] text-[#e2c08d]">
                <GitMerge size={20} />
              </div>
              <div className="text-[13px] font-medium text-[#eef1f4]">二进制文件无法逐行合并</div>
              <p className="mx-auto mb-4 mt-1 max-w-sm text-[11.5px] leading-relaxed text-[#8b95a0]">
                请选择要完整保留的版本，应用后会按当前选项写入该文件。
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={busy}
                  onClick={() => void apply("ours")}
                >
                  接受本地版本
                </button>
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={busy}
                  onClick={() => void apply("theirs")}
                >
                  接受传入版本
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col p-2.5">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-white/[0.07] bg-[#171a1e]">
              <ConflictInlineEditor
                ref={editorRef}
                initialText={initial.text}
                path={file.path}
                wrap={wrap}
                readOnly={busy}
                autoFocus
                onChange={handleChange}
                onSummary={setSummary}
                onRequestCompare={handleCompareRequest}
              />
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="shrink-0 whitespace-pre-wrap border-t border-white/[0.06] bg-[#17191d] px-3 py-2 text-[12px] text-[#f48771]"
          >
            {error}
          </div>
        )}

        <footer className="flex h-12 min-w-0 shrink-0 items-center gap-2 border-t border-white/[0.06] bg-[#17191d] px-3 text-[11px] text-[#99a2ad]">
          <div className="mr-auto flex min-w-0 items-center gap-2 overflow-hidden">
            {file.binary ? (
              <span className="truncate">二进制文件：请选择要保留的版本</span>
            ) : summary.count > 0 ? (
              <span className="flex shrink-0 items-center gap-1.5 text-[#e2c08d]">
                <GitMerge size={13} aria-hidden="true" />
                <span>{summary.count} 个冲突未解决</span>
              </span>
            ) : summary.hasMarkers || summary.incomplete ? (
              <span className="flex shrink-0 items-center gap-1.5 text-[#f48771]">
                <CircleAlert size={13} aria-hidden="true" />
                <span>仍有冲突标记</span>
              </span>
            ) : (
              <span className="flex shrink-0 items-center gap-1.5 text-[#93d2ae]">
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>所有冲突已解决</span>
              </span>
            )}
            {!file.binary && !exists && (
              <span className="hidden truncate text-[#e2c08d] sm:inline">应用后将删除该文件</span>
            )}
            {!persistent && <span className="shrink-0 text-[#f0b66b]">草稿仅保存在内存</span>}
          </div>
          <label
            className="flex shrink-0 items-center gap-1.5 whitespace-nowrap"
            title="应用更改后自动暂存该文件，使其离开冲突状态"
          >
            <input
              type="checkbox"
              className="accent-[#3f8f68]"
              checked={autoStage}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.checked;
                setAutoStage(next);
                try {
                  localStorage.setItem("git-hunk.merge.auto-stage", String(next));
                } catch {
                  /* Keep the preference in memory. */
                }
              }}
            />
            应用后暂存
          </label>
          {!file.binary && (
            <>
              <button
                type="button"
                className={secondaryButton}
                disabled={!canApply}
                onClick={() => void apply(undefined, true)}
              >
                保存并关闭
              </button>
              <button
                type="button"
                className={primaryButton}
                disabled={!canApply}
                onClick={() => void apply()}
              >
                {busy ? "应用中…" : "应用更改"}
              </button>
            </>
          )}
        </footer>

        {olderDraft && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-white/[0.06] bg-[#1c1915] px-3 py-2 text-[11px] text-[#d7ba7d]">
            <span>磁盘内容已变化，发现旧版本草稿。</span>
            <button
              type="button"
              className="rounded-lg px-2 py-1 text-[11px] text-[#d7ba7d] hover:bg-white/[0.06] disabled:opacity-40"
              disabled={busy}
              onClick={restoreOlderDraft}
            >
              恢复旧草稿
            </button>
            <button
              type="button"
              className="rounded-lg px-2 py-1 text-[11px] text-[#b9bdc5] hover:bg-white/[0.06] disabled:opacity-40"
              disabled={busy}
              onClick={() => setOlderDraft(null)}
            >
              忽略
            </button>
          </div>
        )}
      </div>

      {compare && (
        <aside
          data-conflict-compare
          aria-label={compare.kind === "block" ? "对照原始版本" : "共同基准版本"}
          className="absolute right-3 top-3 bottom-3 z-40 flex w-[min(460px,calc(100%-24px))] flex-col rounded-2xl border border-white/10 bg-[#171a1e] shadow-2xl"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.08] px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[#eef1f4]">
              {compare.kind === "block"
                ? "对照原始版本 · 冲突 " + (compare.index + 1)
                : "共同基准版本（只读）"}
            </span>
            <button
              type="button"
              className={iconButton + " text-[16px] leading-none"}
              aria-label="关闭对照"
              title="关闭对照"
              onClick={() => setCompare(null)}
            >
              ×
            </button>
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {compare.kind === "block" ? (
              <>
                <section>
                  <div className="mb-1 text-[11px] font-medium text-[#9ac8ee]">本地版本</div>
                  <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#1b1f24]">
                    <ConflictCodeBlock
                      text={compare.ours}
                      path={file.path}
                      wrap={wrap}
                      maxLines={20}
                    />
                  </div>
                </section>
                <section>
                  <div className="mb-1 text-[11px] font-medium text-[#d3b5ee]">传入版本</div>
                  <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#1b1f24]">
                    <ConflictCodeBlock
                      text={compare.theirs}
                      path={file.path}
                      wrap={wrap}
                      maxLines={20}
                    />
                  </div>
                </section>
                {compare.base !== null && (
                  <section>
                    <div className="mb-1 text-[11px] font-medium text-[#b8c0c8]">共同基准版本</div>
                    <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#1b1f24]">
                      <ConflictCodeBlock
                        text={compare.base}
                        path={file.path}
                        wrap={wrap}
                        maxLines={20}
                      />
                    </div>
                  </section>
                )}
              </>
            ) : (
              <>
                <p className="m-0 text-[11px] leading-relaxed text-[#8f9aa5]">
                  只读 · 本地与传入双方修改前的原始内容
                </p>
                <div className="overflow-hidden rounded-lg border border-white/[0.07] bg-[#1b1f24]">
                  <ConflictCodeBlock text={compare.content} path={file.path} wrap={wrap} />
                </div>
              </>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
