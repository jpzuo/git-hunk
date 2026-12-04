import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { MergeCodePane as CodePane, type MergeScroll } from "./MergeCodePane";
import { MergeConnector } from "./MergeConnector";
import { buildMergeLayout } from "../utils/mergeLayout";
import type { ConflictMergeApply, ConflictMergeData } from "../historyTypes";

import { mergeDraftKey, readMergeDraft, saveMergeDraft, removeMergeDraft, previousMergeDraft, type MergeDraft } from "../utils/mergeDrafts";
import { confirmGitAction } from "../commands/confirmation";

interface Props {
  workspace?: string;
  files: ConflictMergeData[];
  initialPath?: string;
  loading: boolean;
  error: string | null;
  onApply: (input: ConflictMergeApply) => Promise<void>;
  onReload: () => Promise<void>;
  onClose: () => void;
}

interface ConflictRange { from: number; to: number; current: string; incoming: string }
function containsConflictMarker(text: string): boolean {
  return text.split(/\r?\n/).some((line) => /^(?:<{7}|>{7}|={7}|\|{7})(?:\s|$)/.test(line));
}
function conflictRanges(text: string): ConflictRange[] {
  const ranges: ConflictRange[] = [];
  const lines = text.split(/(?<=\n)/);
  let offset = 0;
  let active: { from: number; current: string; incoming: string; side: "current" | "base" | "incoming" } | null = null;
  for (const line of lines) {
    const marker = line.replace(/[\r\n]+$/, "");
    if (!active && /^<{7}(?:\s|$)/.test(marker)) {
      active = { from: offset, current: "", incoming: "", side: "current" };
    } else if (active && /^={7}(?:\s|$)/.test(marker)) {
      active.side = "incoming";
    } else if (active && /^\|{7}(?:\s|$)/.test(marker)) {
      active.side = "base";
    } else if (active && /^>{7}(?:\s|$)/.test(marker)) {
      ranges.push({ from: active.from, to: offset + line.length, current: active.current, incoming: active.incoming });
      active = null;
    } else if (active) {
      if (active.side === "current") active.current += line;
      else if (active.side === "incoming") active.incoming += line;
    }
    offset += line.length;
  }
  return ranges;
}

export function ConflictWorkspace({ workspace = "", files, initialPath, loading, error, onApply, onReload, onClose }: Props) {
  const [selectedPath, setSelectedPath] = useState(initialPath ?? files[0]?.path ?? "");
  const selected = files.find((file) => file.path === selectedPath) ?? files[0] ?? null;
  const [result, setResult] = useState(selected?.initial_result ?? "");
  const [resultExists, setResultExists] = useState(selected?.initial_result !== null && selected?.initial_result !== undefined ? true : (selected?.worktree_exists ?? true));
  const resultRef = useRef(result);
  const [applied, setApplied] = useState<Set<string>>(() => new Set());
  const [draftPersistent, setDraftPersistent] = useState(true);
  const [olderDraft, setOlderDraft] = useState<MergeDraft | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [scroll, setScroll] = useState<MergeScroll | null>(null);
  const [activeConflict, setActiveConflict] = useState(-1);
  const [reveal, setReveal] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  useEffect(() => {
    if (!selected) {
      setResult("");
      return;
    }
    const cached = readMergeDraft(mergeDraftKey(workspace, selected));
    const nextResult = cached?.content ?? selected.initial_result ?? "";
    setOlderDraft(previousMergeDraft(workspace, selected));
    setResult(nextResult);
    resultRef.current = nextResult;
    setResultExists(cached ? cached.exists : selected.initial_result !== null ? true : selected.worktree_exists);
    setApplyError(null);
    setActiveConflict(-1);
    setReveal(undefined);
    setScroll(null);
  }, [workspace, selected?.path, selected?.version_token, selected?.worktree_token, reloadNonce]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const apply = async (content: string | null = resultExists ? resultRef.current : null) => {
    if (!selected || busy) return;
    setBusy(true);
    setApplyError(null);
    try {
      await onApply({
        path: selected.path,
        version_token: selected.version_token,
        worktree_token: selected.worktree_token,
        result_content: content,
        result_bytes_base64: null,
      });
      setResult(content ?? "");
      resultRef.current = content ?? "";
      removeMergeDraft(mergeDraftKey(workspace, selected));
      setResultExists(content !== null);
      setApplied((previous) => new Set(previous).add(selected.path));
      const next = files.find((file) => file.path !== selected.path && !applied.has(file.path));
      if (next) setSelectedPath(next.path);
    } catch (cause) {
      setApplyError(String(cause));
    } finally {
      setBusy(false);
    }
  };

  const ranges = useMemo(() => conflictRanges(result), [result]);
  const deferredResult = useDeferredValue(result);
  const layout = useMemo(() => buildMergeLayout(selected?.ours_content ?? "", deferredResult, selected?.theirs_content ?? ""), [selected?.ours_content, deferredResult, selected?.theirs_content]);
  const replaceConflict = (index: number, side: "current" | "incoming" | "both") => {
    const range = ranges[index];
    if (!range) return;
    const replacement = side === "current" ? range.current : side === "incoming" ? range.incoming : range.current + range.incoming;
    changeResult(`${result.slice(0, range.from)}${replacement}${result.slice(range.to)}`);
  };
  const changeResult = (next: string) => {
    setResult(next);
    resultRef.current = next;
    setResultExists(true);
    if (selected) setDraftPersistent(saveMergeDraft(mergeDraftKey(workspace, selected), { content: next, exists: true, version: selected.version_token, worktree: selected.worktree_token, updated: Date.now() }));
  };
  const reloadFromDisk = async () => {
    if (!selected || busy) return;
    const key = mergeDraftKey(workspace, selected);
    if (readMergeDraft(key) && !await confirmGitAction(workspace, "丢弃当前草稿并重新读取磁盘？", [selected.path])) return;
    await onReload();
    removeMergeDraft(key);
    setApplied(new Set());
    setReloadNonce(previous => previous + 1);
  };
  const restoreOlderDraft = () => {
    if (!olderDraft || !selected) return;
    changeResult(olderDraft.content);
    setResultExists(olderDraft.exists);
    setDraftPersistent(saveMergeDraft(mergeDraftKey(workspace, selected), { ...olderDraft, worktree: selected.worktree_token, updated: Date.now() }));
    setOlderDraft(null);
  };
  const acceptBinary = async (side: "ours" | "theirs") => {
    if (!selected || busy) return;
    const bytes = side === "ours" ? selected.ours_bytes_base64 : selected.theirs_bytes_base64;
    setBusy(true);
    setApplyError(null);
    try {
      await onApply({
        path: selected.path,
        version_token: selected.version_token,
        worktree_token: selected.worktree_token,
        result_content: null,
        result_bytes_base64: bytes,
      });
      setResult("");
      resultRef.current = "";
      removeMergeDraft(mergeDraftKey(workspace, selected));
      setResultExists(bytes !== null);
      setApplied((previous) => new Set(previous).add(selected.path));
    } catch (cause) {
      setApplyError(String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/65 p-5" role="dialog" aria-modal="true" aria-label="解决合并冲突">
      <div className="flex h-[94vh] w-[98vw] min-h-0 flex-col overflow-hidden rounded-md border border-[#454545] bg-[#1e1e1e] shadow-2xl">
        <header className="flex h-10 shrink-0 items-center gap-3 px-4">
          <span className="font-sans text-[13px] font-medium text-[#cccccc]">解决冲突</span>
          <span className="text-[11px] text-[#858585]">{files.length} 个文件</span>
          <span className="flex-1 text-[11px] text-[#858585]">{draftPersistent ? "编辑草稿自动保存在本机" : "草稿仅保存在内存，存储空间不足"}</span>
          <button type="button" disabled={busy} className="rounded px-2 py-1 text-[11px] text-[#4daafc] disabled:opacity-40" onClick={() => void reloadFromDisk()}>重新读取磁盘</button>
          <button type="button" disabled={busy} className="rounded px-2 py-1 text-[11px] text-[#cccccc] hover:bg-[#333333] disabled:opacity-40" onClick={onClose}>关闭</button>
        </header>

        <div className="flex min-h-0 flex-1">
          <nav className="w-[230px] shrink-0 overflow-y-auto border-r border-[#333333] bg-[#181818] py-2">
            {files.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-[11px] ${selected?.path === file.path ? "bg-[#37373d] text-white" : "text-[#cccccc] hover:bg-[#2a2d2e]"}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${applied.has(file.path) ? "bg-[#73c991]" : "bg-[#d7ba7d]"}`} />
                <span title={file.path} className="min-w-0 flex-1 truncate">{file.path}</span>
                {applied.has(file.path) && <span className="font-sans text-[10px] text-[#73c991]">待暂存</span>}
              </button>
            ))}
          </nav>

          <main className="flex min-w-0 flex-1 flex-col">
            {loading ? (
              <div className="flex flex-1 items-center justify-center text-[13px] text-[#9d9d9d]">正在读取冲突文件…</div>
            ) : error ? (
              <div className="p-5 text-[13px] text-[#f48771]">{error}</div>
            ) : selected ? (
              <>
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[#333333] px-3 font-sans">
                  <span title={selected.path} className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#cccccc]">{selected.path}</span>
                  {selected.binary && <button type="button" disabled={busy || applied.has(selected.path)} onClick={() => void acceptBinary("ours")} className="rounded border border-[#454545] px-2 py-1 text-[11px] text-[#cccccc] disabled:opacity-40">接受本地版本</button>}
                  {selected.binary && <button type="button" disabled={busy || applied.has(selected.path)} onClick={() => void acceptBinary("theirs")} className="rounded border border-[#454545] px-2 py-1 text-[11px] text-[#cccccc] disabled:opacity-40">接受传入版本</button>}
                  {!selected.binary && (!selected.ours_exists || !selected.theirs_exists) && <button type="button" disabled={busy || applied.has(selected.path)} onClick={() => void apply(selected.ours_exists ? selected.ours_content : null)} className="rounded border border-[#454545] px-2 py-1 text-[11px] text-[#cccccc] disabled:opacity-40">{selected.ours_exists ? "保留本地文件" : "接受本地删除"}</button>}
                  {!selected.binary && (!selected.ours_exists || !selected.theirs_exists) && <button type="button" disabled={busy || applied.has(selected.path)} onClick={() => void apply(selected.theirs_exists ? selected.theirs_content : null)} className="rounded border border-[#454545] px-2 py-1 text-[11px] text-[#cccccc] disabled:opacity-40">{selected.theirs_exists ? "保留传入文件" : "接受传入删除"}</button>}
                </div>

                {!selected.binary && <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[#333333] bg-[#252526] px-3 text-[11px] text-[#cccccc]">
                  <span className="mr-auto">{ranges.length ? `${ranges.length} 个未解决冲突` : "所有冲突已解决"} · 绿色：源版本差异 · 蓝色：结果差异</span>
                  <button type="button" disabled={!ranges.length} onClick={() => { const index = activeConflict < 0 ? ranges.length - 1 : (activeConflict - 1 + ranges.length) % ranges.length; setActiveConflict(index); setReveal(ranges[index]?.from); }} className="rounded px-2 py-1 hover:bg-[#37373d] disabled:opacity-40">↑ 上一个</button>
                  <button type="button" disabled={!ranges.length} onClick={() => { const index = (activeConflict + 1) % ranges.length; setActiveConflict(index); setReveal(ranges[index]?.from); }} className="rounded px-2 py-1 hover:bg-[#37373d] disabled:opacity-40">↓ 下一个</button>
                </div>}
                {selected.binary ? (
                  <div className="flex flex-1 items-center justify-center text-[13px] text-[#9d9d9d]">二进制冲突，请在上方接受本地版本或传入版本。</div>
                ) : (
                  <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_52px_minmax(0,1fr)_52px_minmax(0,1fr)]">
                    <section className="flex min-h-0 min-w-0 flex-col">
                      <div className="h-8 shrink-0 bg-[#252526] px-3 py-1.5 font-sans text-[11px] text-[#9d9d9d]">本地版本（Current）</div>
                      <div className="min-h-0 flex-1"><CodePane key={`${selected.path}-ours`} pane="ours" compare={result} scroll={scroll} onScroll={setScroll} layout={layout} value={selected.ours_content ?? ""} path={selected.path} /></div>
                    </section>
                    <div className="flex min-h-0 flex-col"><div className="h-8 shrink-0 bg-[#252526]" /><div className="grid min-h-0 flex-1"><MergeConnector layout={layout} side="ours" top={scroll?.top ?? 0} result={result} conflicts={ranges} locked={busy || applied.has(selected.path)} onAccept={replaceConflict} /></div></div>
                    <section className="flex min-h-0 min-w-0 flex-col">
                      <div className="h-8 shrink-0 bg-[#252526] px-3 py-1.5 font-sans text-[11px] text-[#cccccc]">合并结果</div>
                      <div className="min-h-0 flex-1"><CodePane key={`${selected.path}-result`} pane="result" compare={selected.ours_content ?? ""} conflicts={ranges} scroll={scroll} onScroll={setScroll} layout={layout} reveal={reveal} locked={busy || applied.has(selected.path)} value={result} path={selected.path} editable onChange={changeResult} /></div>
                    </section>
                    <div className="flex min-h-0 flex-col"><div className="h-8 shrink-0 bg-[#252526]" /><div className="grid min-h-0 flex-1"><MergeConnector layout={layout} side="theirs" top={scroll?.top ?? 0} result={result} conflicts={ranges} locked={busy || applied.has(selected.path)} onAccept={replaceConflict} /></div></div>
                    <section className="flex min-h-0 min-w-0 flex-col">
                      <div className="h-8 shrink-0 bg-[#252526] px-3 py-1.5 font-sans text-[11px] text-[#9d9d9d]">传入版本（Incoming）</div>
                      <div className="min-h-0 flex-1"><CodePane key={`${selected.path}-theirs`} pane="theirs" compare={result} scroll={scroll} onScroll={setScroll} layout={layout} value={selected.theirs_content ?? ""} path={selected.path} /></div>
                    </section>
                  </div>
                )}
                {olderDraft && <div className="border-t border-[#333333] px-3 py-2 text-xs text-[#d7ba7d]">磁盘内容已变化，发现旧版本草稿。<button type="button" className="ml-2 text-[#4daafc]" onClick={restoreOlderDraft}>恢复旧草稿</button></div>}
                {(applyError || selected.initial_result === null) && (
                  <div className="shrink-0 border-t border-[#333333] px-3 py-1.5 text-[11px] text-[#f48771]">
                    {applyError ?? "无法自动合并，请在中间编辑器手动组合结果。"}
                    {applyError && (
                      <button type="button" className="ml-2 text-[#4daafc] hover:underline" onClick={() => void reloadFromDisk()}>
                        重新加载冲突
                      </button>
                    )}
                  </div>
                )}
                <footer className="flex h-11 shrink-0 items-center gap-2 border-t border-[#333333] px-3 font-sans">
                  <span className="flex-1 text-[11px] text-[#858585]">{applied.has(selected.path) ? "已写入工作区，待暂存。" : ranges.length ? `还有 ${ranges.length} 个冲突块未解决。` : "应用结果会写入工作区；完成后仍需手动暂存文件。"}</span>
                  <button type="button" disabled={!selected || busy || selected.binary || ranges.length > 0 || containsConflictMarker(result) || applied.has(selected.path)} onClick={() => void apply()} className="rounded bg-[#0e639c] px-3 py-1.5 text-[11px] text-white hover:bg-[#1177bb] disabled:opacity-40">{applied.has(selected?.path ?? "") ? "已写入，待暂存" : busy ? "应用中…" : "应用更改"}</button>
                </footer>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-[13px] text-[#9d9d9d]">没有未解决的冲突。</div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
