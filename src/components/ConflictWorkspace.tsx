import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Undo2, Redo2, ArrowDown, ArrowUp, CheckCheck, LockKeyhole, MoreHorizontal } from "lucide-react";
import { EditorView } from "codemirror";
import { flushSync } from "react-dom";
import { MergeCodePane as CodePane, type MergeMetrics, type MergePaneControl, type MergeScroll } from "./MergeCodePane";
import { MergeConnector } from "./MergeConnector";
import { buildMergeLayout, mapMergeLine, type MergeSide } from "../utils/mergeLayout";
import { DiffMinimap, type MinimapLayer } from "./DiffMinimap";
import { scrollCodeToRatio } from "../utils/codeMinimap";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import { chooseMergeChange, createMergeSession, editMergeSession, modelForFile, normalizeMergeText, restoreMergeSession,
  type MergeChoice, type MergeSession, type MergeTextEdit } from "../utils/mergeModel";
import type { ConflictMergeApply, ConflictMergeData } from "../historyTypes";
import { containsConflictMarker } from "../utils/conflictResolution";
import { mergeDraftKey, readMergeDraft, saveMergeDraft, removeMergeDraft, previousMergeDraft } from "../utils/mergeDrafts";
import { confirmGitAction } from "../commands/confirmation";
import { buildMergeDisplay } from "../utils/mergeDisplay";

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
const action = "inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] text-[#b9bdc5] hover:bg-[#393b40] disabled:opacity-35 disabled:cursor-default";
const primary = "rounded bg-[#365880] px-3 py-1.5 text-[12px] text-white hover:bg-[#416b9e] disabled:opacity-40";

/** File selection belongs to Source Control. This area only hosts the merge editor. */
export function ConflictWorkspace(props: Props) {
  const selected = props.files.find(file => file.path === props.initialPath) ?? props.files[0] ?? null;
  const [reload, setReload] = useState(0);
  const [continuing, setContinuing] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);
  useEffect(() => { if (selected && selected.path !== props.initialPath) props.onSelectFile?.(selected.path); }, [selected?.path, props.initialPath, props.onSelectFile]);
  const continueOperation = async () => {
    if (!props.onContinue || continuing) return;
    setContinuing(true); setContinueError(null);
    try { await props.onContinue(); props.onClose(); }
    catch (error) { setContinueError(String(error)); }
    finally { setContinuing(false); }
  };
  return <section role="region" aria-label="解决合并冲突" className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[#1e1f22]">
    {props.loading ? <div className="flex flex-1 items-center justify-center text-[13px] text-[#9da0a8]">正在读取冲突文件…</div>
      : props.error ? <div role="alert" className="p-4 text-[13px] text-[#f48771]">{props.error}<button className={action} onClick={() => void props.onReload()}>重新加载</button></div>
      : selected ? <MergeFile key={(props.workspace ?? "") + selected.path + selected.version_token + selected.worktree_token + reload}
        {...props} file={selected} onReload={async () => { await props.onReload(); setReload(value => value + 1); }} />
      : <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-[#9da0a8]">
        <span>没有未解决的冲突文件</span>
        {continueError && <span role="alert" className="text-[#f48771]">{continueError}</span>}
        <div className="flex gap-2">{props.operation && props.onContinue && <button className={primary} disabled={continuing} onClick={() => void continueOperation()}>{continuing ? "正在继续…" : "继续 " + props.operation}</button>}<button className={action} disabled={continuing} onClick={props.onClose}>关闭</button></div>
      </div>}
  </section>;
}

function MergeFile({ file, workspace = "", files, onApply, onReload, onClose, onSelectFile, closeGuard }: Props & { file: ConflictMergeData }) {
  const key = mergeDraftKey(workspace, file);
  const model = useMemo(() => modelForFile(file), [file]);
  const [session, setSession] = useState(() => restoreMergeSession(model, readMergeDraft(key), file.initial_result));
  const sessionRef = useRef(session); sessionRef.current = session;
  const [exists, setExists] = useState(() => readMergeDraft(key)?.exists ?? (file.initial_result !== null || file.worktree_exists));
  const [persistent, setPersistent] = useState(true);
  const [olderDraft, setOlderDraft] = useState(() => readMergeDraft(key) ? null : previousMergeDraft(workspace, file));
  const [autoStage, setAutoStage] = useState(() => { try { return localStorage.getItem("git-hunk.merge.auto-stage") !== "false"; } catch { return true; } });
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [showBase, setShowBase] = useState(false);
  const [active, setActive] = useState(-1);
  const [onlyConflicts, setOnlyConflicts] = useState(true);
  const [menu, setMenu] = useState<{ index: number; x: number; y: number } | null>(null);
  const moreMenu = useRef<HTMLDetailsElement>(null);
  const undoStack = useRef<{ session: MergeSession; exists: boolean }[]>([]);
  const redoStack = useRef<{ session: MergeSession; exists: boolean }[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const lastEdit = useRef(0);
  const views = useRef<Partial<Record<MergeSide, EditorView>>>({});
  const controls = useRef<Partial<Record<MergeSide, MergePaneControl>>>({});
  const wrap = useCodeWrap();
  const [metrics, setMetrics] = useState<Partial<Record<MergeSide, MergeMetrics>>>({});
  const resultText = showBase ? model.base : session.text;
  const baseSession = useMemo(() => createMergeSession(model, model.base), [model]);
  const displayedSession = useMemo(() => showBase ? { ...session, text: model.base, ranges: baseSession.ranges } : session, [showBase, session, model.base, baseSession]);
  const fragments = useMemo(() => buildMergeDisplay(model, displayedSession, file.ours_content ?? "", file.theirs_content ?? ""), [model, displayedSession, file.ours_content, file.theirs_content]);
  const layout = useMemo(() => buildMergeLayout(file.ours_content ?? "", resultText, file.theirs_content ?? "", fragments), [file.ours_content, file.theirs_content, resultText, fragments]);
  const minimapLayers = useMemo<MinimapLayer[]>(() => {
    const colors = { ours: "#70a5d9", result: "#73c991", theirs: "#c29bdf" };
    const count = resultText.split("\n").length;
    return (["ours", "result", "theirs"] as const).map(side => {
      const position = (line: number) => Math.max(0, Math.min(1, mapMergeLine(layout, side, "result", line) / count));
      return {
        markers: fragments.filter(fragment => fragment.pending && fragment.painted[side]).map(fragment => ({
          from: position(fragment[side].from), to: position(fragment[side].to), color: colors[side],
        })) };
    });
  }, [file.ours_content, file.theirs_content, resultText, layout, fragments]);
  const expected = useRef({ layout, fragments, wrap, texts: { ours: normalizeMergeText(file.ours_content ?? ""), result: resultText, theirs: normalizeMergeText(file.theirs_content ?? "") } });
  expected.current = { layout, fragments, wrap, texts: { ours: normalizeMergeText(file.ours_content ?? ""), result: resultText, theirs: normalizeMergeText(file.theirs_content ?? "") } };
  const generation = useRef(0), appliedFrame = useRef(0), refreshFrame = useRef<number | null>(null);
  const activeSide = useRef<MergeSide>("result"), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => {
    mounted.current = false; generation.current++;
    if (refreshFrame.current !== null) cancelAnimationFrame(refreshFrame.current);
    refreshFrame.current = null;
  }; }, []);
  const readSnapshot = useCallback((frame: number) => {
    const snapshot: Partial<Record<MergeSide, MergeMetrics>> = {};
    const current = expected.current;
    for (const side of ["ours", "result", "theirs"] as const) {
      const metric = controls.current[side]?.read(frame);
      if (!metric || !metric.width || !metric.viewportHeight || metric.layout !== current.layout || metric.fragments !== current.fragments || metric.wrap !== current.wrap || metric.text !== current.texts[side]) return null;
      snapshot[side] = metric;
    }
    return snapshot;
  }, []);
  const publishSnapshot = useCallback((frame: number, snapshot: Partial<Record<MergeSide, MergeMetrics>> | null, immediate = false) => {
    if (!mounted.current || !snapshot || frame !== generation.current || frame < appliedFrame.current) return;
    const current = expected.current;
    for (const side of ["ours", "result", "theirs"] as const) {
      const metric = snapshot[side];
      if (!metric || metric.layout !== current.layout || metric.fragments !== current.fragments || metric.wrap !== current.wrap || metric.text !== current.texts[side]) return;
    }
    appliedFrame.current = frame;
    const publish = () => setMetrics(snapshot);
    if (immediate) flushSync(publish); else publish();
  }, []);
  const onMeasure = useCallback(() => {
    generation.current++;
    if (!mounted.current || refreshFrame.current !== null) return;
    refreshFrame.current = requestAnimationFrame(() => {
      refreshFrame.current = null;
      if (!mounted.current) return;
      const leader = controls.current[activeSide.current];
      if (leader) {
        const anchor = leader.anchor();
        for (const side of ["ours", "result", "theirs"] as const) controls.current[side]?.scrollTo(anchor);
      }
      // Reading the anchor can finish a pending editor measurement and advance the generation.
      const frame = generation.current;
      const view = views.current[activeSide.current] ?? views.current.result;
      view?.requestMeasure({ key: generation, read: () => readSnapshot(frame), write: snapshot => publishSnapshot(frame, snapshot) });
    });
  }, [readSnapshot, publishSnapshot]);
  const onScroll = useCallback((anchor: MergeScroll, immediate = false) => {
    activeSide.current = anchor.origin;
    const frame = ++generation.current;
    for (const side of ["ours", "result", "theirs"] as const) controls.current[side]?.scrollTo(anchor);
    publishSnapshot(frame, readSnapshot(frame), immediate);
    onMeasure();
  }, [readSnapshot, publishSnapshot, onMeasure]);
  const readyForInitialReveal = useRef(false);
  useEffect(() => {
    if (readyForInitialReveal.current || showBase || !metrics.result?.width) return;
    const change = model.changes.find(change => change.conflict && ["pending", "edited"].includes(sessionRef.current.choices[change.index]));
    const view = views.current.result;
    if (!view) return;
    readyForInitialReveal.current = true;
    if (change) { setActive(change.index); view.dispatch({ effects: EditorView.scrollIntoView(sessionRef.current.ranges[change.index].from, { y: "center" }) }); }
  }, [metrics.result?.width, showBase, model]);
  const save = (next: MergeSession, nextExists = exists) => {
    sessionRef.current = next; setSession(next); setExists(nextExists);
    setPersistent(saveMergeDraft(key, { content: next.text, exists: nextExists, version: file.version_token, worktree: file.worktree_token, updated: Date.now(), mergeSession: next }));
  };
  const commit = (next: MergeSession, nextExists = exists, typing = false) => {
    if (flight.current) return;
    const now = Date.now();
    if (!typing || now - lastEdit.current > 500 || !undoStack.current.length) {
      undoStack.current.push({ session: sessionRef.current, exists });
      if (undoStack.current.length > 100) undoStack.current.shift();
    }
    lastEdit.current = typing ? now : 0;
    redoStack.current = []; save(next, nextExists); setHistoryVersion(value => value + 1);
  };
  const undo = () => {
    if (flight.current || showBase) return false;
    const previous = undoStack.current.pop(); if (!previous) return false;
    redoStack.current.push({ session: sessionRef.current, exists }); save(previous.session, previous.exists);
    lastEdit.current = 0; setHistoryVersion(value => value + 1); return true;
  };
  const redo = () => {
    if (flight.current || showBase) return false;
    const next = redoStack.current.pop(); if (!next) return false;
    undoStack.current.push({ session: sessionRef.current, exists }); save(next.session, next.exists);
    lastEdit.current = 0; setHistoryVersion(value => value + 1); return true;
  };
  const choose = (index: number, choice: MergeChoice) => {
    if (busy || showBase) return;
    const nextExists = choice === "ours" ? file.ours_exists : choice === "theirs" ? file.theirs_exists : true;
    commit(chooseMergeChange(model, sessionRef.current, index, choice), nextExists); setActive(index); setMenu(null);
  };
  const applySimple = (side?: "ours" | "theirs") => {
    let next = sessionRef.current;
    for (const change of model.changes) {
      if (change.conflict || next.choices[change.index] !== "pending" || (side && !change[side === "ours" ? "oursChanged" : "theirsChanged"])) continue;
      next = chooseMergeChange(model, next, change.index, side ?? (change.oursChanged ? "ours" : "theirs"));
    }
    if (next !== sessionRef.current) commit(next, true);
  };
  const acceptFile = (side: "ours" | "theirs") => {
    const text = normalizeMergeText((side === "ours" ? file.ours_content : file.theirs_content) ?? "");
    const next = { ...restoreMergeSession(model, null, text), choices: model.changes.map(() => side) };
    commit(next, side === "ours" ? file.ours_exists : file.theirs_exists);
  };
  const pending = model.changes.filter(change => session.choices[change.index] === "pending" || session.choices[change.index] === "edited");
  const conflicts = pending.filter(change => change.conflict);
  const simple = pending.filter(change => !change.conflict);
  const navigate = (direction: 1 | -1) => {
    const targets = onlyConflicts ? conflicts : pending;
    if (!targets.length) return;
    const next = direction === 1 ? targets.find(change => change.index > active) ?? targets[0]
      : [...targets].reverse().find(change => change.index < active) ?? targets[targets.length - 1];
    setActive(next.index);
    const position = Math.min(session.ranges[next.index]?.from ?? 0, views.current.result?.state.doc.length ?? 0);
    const view = views.current.result;
    if (view) { view.dispatch({ effects: EditorView.scrollIntoView(position, { y: "center" }) }); view.focus(); }
  };
  const onReady = useCallback((pane: MergeSide, view: EditorView | null, control?: MergePaneControl) => {
    if (view && control) { views.current[pane] = view; controls.current[pane] = control; }
    else { delete views.current[pane]; delete controls.current[pane]; }
    onMeasure();
  }, [onMeasure]);
  const canClose = async () => {
    if (flight.current) return false;
    return persistent || await confirmGitAction(workspace, "关闭会丢弃未保存的合并结果？", [file.path]);
  };
  useLayoutEffect(() => {
    if (!closeGuard) return;
    closeGuard.current = canClose;
    return () => { if (closeGuard.current === canClose) closeGuard.current = async () => true; };
  });
  const apply = async (binarySide?: "ours" | "theirs", closeAfter = false) => {
    if (flight.current || (!binarySide && (pending.length || containsConflictMarker(session.text)))) return;
    flight.current = true; setBusy(true); setError(null);
    try {
      const bytes = binarySide ? (binarySide === "ours" ? file.ours_bytes_base64 : file.theirs_bytes_base64) : null;
      await onApply({ path: file.path, version_token: file.version_token, worktree_token: file.worktree_token,
        result_content: binarySide ? null : exists ? session.text : null, result_bytes_base64: bytes, stage: autoStage });
      removeMergeDraft(key);
      const next = files.find(item => item.path !== file.path);
      if (closeAfter) onClose(); else if (next) onSelectFile?.(next.path);
    } catch (cause) { setError(String(cause)); }
    finally { flight.current = false; setBusy(false); }
  };
  const reload = async () => {
    if (flight.current) return;
    if (readMergeDraft(key) && !await confirmGitAction(workspace, "丢弃当前草稿并重新读取磁盘？", [file.path])) return;
    try { removeMergeDraft(key); await onReload(); } catch (cause) { setError(String(cause)); }
  };
  useEffect(() => {
    const dismiss = (event: MouseEvent) => {
      setMenu(null);
      if (moreMenu.current && !moreMenu.current.contains(event.target as Node)) moreMenu.current.open = false;
    };
    window.addEventListener("click", dismiss);
    return () => window.removeEventListener("click", dismiss);
  }, []);
  const inspect = (position: number, x: number, y: number) => {
    const index = session.ranges.findIndex(range => position >= range.from && position <= range.to);
    if (index >= 0 && !showBase && !busy) { setActive(index); setMenu({ index, x, y }); return true; }
    return false;
  };
  const pane = (side: MergeSide, title: string, value: string) => <section className="flex min-h-0 min-w-0 flex-col">
    <div className="flex h-[26px] shrink-0 items-center gap-1.5 border-b border-[#393b40] bg-[#25262a] px-3 text-[11px] text-[#a8abb3]" title={side === "result" && !showBase ? "可编辑合并结果" : "只读版本"}>
      {(side !== "result" || showBase) && <LockKeyhole size={11} className="shrink-0 text-[#6f737a]" aria-hidden="true" />}
      {title}
    </div>
    <div className="min-h-0 flex-1"><CodePane path={file.path} pane={side} value={value} layout={layout} wrap={wrap}
      editable={side === "result"} locked={busy || showBase} onScroll={onScroll} onMeasure={onMeasure} onReady={onReady}
      fragments={fragments} onUndo={undo} onRedo={redo} onNavigate={navigate} onInspect={inspect}
      onChange={(text, edits?: MergeTextEdit[]) => { activeSide.current = "result"; commit(editMergeSession(sessionRef.current, text, edits ?? []), true, true); }} /></div>
  </section>;
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-merge-history={historyVersion}>
    <header role="toolbar" aria-label="合并工具栏" className="relative z-20 flex h-8 min-w-0 shrink-0 items-center gap-1 border-b border-[#393b40] bg-[#25262a] px-2">
      <span title={file.path} className="min-w-0 flex-1 truncate px-1 font-mono text-[12px] text-[#dfe1e5]">{file.path}</span>
      {!file.binary && <>
        <button className={action} title="撤销 (Ctrl+Z)" aria-label="撤销合并编辑" disabled={busy || showBase || !undoStack.current.length} onClick={undo}><Undo2 size={14} /></button>
        <button className={action} title="重做 (Ctrl+Shift+Z)" aria-label="重做合并编辑" disabled={busy || showBase || !redoStack.current.length} onClick={redo}><Redo2 size={14} /></button>
        <CodeWrapButton />
        {simple.length > 0 && <button className={action} title="应用全部非冲突更改" aria-label="应用全部非冲突更改" disabled={busy || showBase} onClick={() => applySimple()}><CheckCheck size={14} /></button>}
        <span className="mx-1 h-3 border-l border-[#45474c]" />
        <button className={action} title="上一个未处理块 (Shift+F7)" aria-label="上一个未处理块" disabled={busy || showBase || !(onlyConflicts ? conflicts : pending).length} onClick={() => navigate(-1)}><ArrowUp size={14} /></button>
        <button className={action} title="下一个未处理块 (F7)" aria-label="下一个未处理块" disabled={busy || showBase || !(onlyConflicts ? conflicts : pending).length} onClick={() => navigate(1)}><ArrowDown size={14} /></button>
      </>}
      <details ref={moreMenu} className="relative shrink-0" onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); }
      }} onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) event.currentTarget.open = false; }}>
        <summary aria-label="更多合并操作" title="更多合并操作" className={action + " list-none cursor-pointer [&::-webkit-details-marker]:hidden"}><MoreHorizontal size={15} /></summary>
        <div role="menu" aria-label="更多合并操作" className="absolute right-0 top-full z-50 mt-1 w-52 rounded border border-[#45474c] bg-[#2b2d30] p-1 text-[12px] text-[#dfe1e5] shadow-xl" onClick={event => {
          const target = (event.target as HTMLElement).closest("button");
          if (target && !target.disabled && moreMenu.current) moreMenu.current.open = false;
        }}>
          {!file.binary && <>
            <button role="menuitem" className={action + " w-full text-left"} disabled={busy || showBase || !simple.some(change => change.oursChanged)} onClick={() => applySimple("ours")}>应用左侧非冲突更改</button>
            <button role="menuitem" className={action + " w-full text-left"} disabled={busy || showBase || !simple.some(change => change.theirsChanged)} onClick={() => applySimple("theirs")}>应用右侧非冲突更改</button>
            <button role="menuitem" className={action + " w-full text-left"} disabled={busy || file.base_content === null} onClick={() => setShowBase(value => !value)}>{showBase ? "返回合并结果" : "查看基准版本"}</button>
            <label className="flex items-center gap-2 rounded px-2 py-1 text-[11px] text-[#b9bdc5]"><input type="checkbox" checked={onlyConflicts} onChange={event => setOnlyConflicts(event.target.checked)} />仅定位冲突</label>
            <div className="my-1 border-t border-[#45474c]" />
            <button role="menuitem" className={action + " w-full text-left"} disabled={busy || showBase} onClick={() => acceptFile("ours")}>使用整个本地版本</button>
            <button role="menuitem" className={action + " w-full text-left"} disabled={busy || showBase} onClick={() => acceptFile("theirs")}>使用整个传入版本</button>
            <div className="my-1 border-t border-[#45474c]" />
          </>}
          <button role="menuitem" className={action + " w-full text-left"} disabled={busy} onClick={() => void reload()}>重新读取磁盘</button>
          <button role="menuitem" className={action + " w-full text-left"} disabled={busy} onClick={() => void canClose().then(allowed => { if (allowed) onClose(); })}>关闭合并编辑器</button>
        </div>
      </details>
    </header>
    {file.binary ? <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-[#9da0a8]">
      <span>二进制文件：选择保留的版本</span><div className="flex gap-2"><button className={primary} disabled={busy} onClick={() => void apply("ours")}>接受本地版本</button><button className={primary} disabled={busy} onClick={() => void apply("theirs")}>接受传入版本</button></div>
    </div> : <>
      <div className="flex min-h-0 flex-1">
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_36px_minmax(0,1fr)_36px_minmax(0,1fr)]">
        {pane("ours", "本地版本", file.ours_content ?? "")}
        <div className="flex min-h-0 flex-col"><div className="h-[26px] shrink-0 border-b border-[#393b40] bg-[#25262a]" /><MergeConnector fragments={fragments} layout={layout} metrics={metrics} side="ours" locked={busy || showBase} onChoose={choose} /></div>
        {pane("result", showBase ? "共同基准版本" : "合并结果", resultText)}
        <div className="flex min-h-0 flex-col"><div className="h-[26px] shrink-0 border-b border-[#393b40] bg-[#25262a]" /><MergeConnector fragments={fragments} layout={layout} metrics={metrics} side="theirs" locked={busy || showBase} onChoose={choose} /></div>
        {pane("theirs", "传入版本", file.theirs_content ?? "")}
      </div>
      <div className="grid w-[14px] shrink-0 grid-rows-[26px_minmax(0,1fr)]">
        <div className="h-[26px] shrink-0 border-b border-l border-[#393b40] bg-[#25262a]"
          title="蓝色：本地版本 · 绿色：合并结果 · 紫色：传入版本" />
        <DiffMinimap layers={minimapLayers} viewport={metrics.result?.minimapViewport ?? { from: 0, to: 1 }}
          label="合并冲突概览尺"
          onNavigate={ratio => {
            const view = views.current.result; if (!view) return;
            scrollCodeToRatio(view, ratio);
            const anchor = controls.current.result?.anchor(); if (anchor) onScroll(anchor);
          }}
          onScrollBy={delta => {
            const view = views.current.result; if (!view) return;
            view.scrollDOM.scrollTop += delta;
            const anchor = controls.current.result?.anchor(); if (anchor) onScroll(anchor);
          }} />
      </div>
      </div>
    </>}
    {error && <div role="alert" className="shrink-0 whitespace-pre-wrap border-t border-[#393b40] px-3 py-2 text-[12px] text-[#f48771]">{error}</div>}
    <footer className="flex h-10 min-w-0 shrink-0 items-center gap-2 border-t border-[#393b40] px-3 py-1.5 text-[11px] text-[#9da0a8]">
      <span className="mr-auto min-w-0 truncate">{conflicts.length ? conflicts.length + " 个冲突未解决" : "所有冲突已解决"}{simple.length ? " · " + simple.length + " 个非冲突更改待处理" : ""}{!persistent && " · 草稿仅保存在内存"}</span>
      <label className="flex items-center gap-1 whitespace-nowrap"><input type="checkbox" checked={autoStage} disabled={busy} onChange={event => { const next = event.target.checked; setAutoStage(next); try { localStorage.setItem("git-hunk.merge.auto-stage", String(next)); } catch { /* Keep the preference in memory. */ } }} />应用后暂存</label>
      {!file.binary && <>
        <button className={action} disabled={busy || pending.length > 0 || containsConflictMarker(session.text)} onClick={() => void apply(undefined, true)}>保存并关闭</button>
        <button className={primary} disabled={busy || pending.length > 0 || containsConflictMarker(session.text)} onClick={() => void apply()}>{busy ? "应用中…" : "应用更改"}</button>
      </>}
    </footer>
    {olderDraft && <div className="shrink-0 border-t border-[#393b40] px-3 py-2 text-[11px] text-[#d7ba7d]">磁盘内容已变化，发现旧版本草稿。<button className={action} disabled={busy} onClick={() => { commit(restoreMergeSession(model, olderDraft, null), olderDraft.exists); setOlderDraft(null); }}>恢复旧草稿</button><button className={action} onClick={() => setOlderDraft(null)}>忽略</button></div>}
    {menu && <div role="menu" className="fixed z-[90] min-w-40 rounded border border-[#45474c] bg-[#2b2d30] py-1 text-[12px] text-[#dfe1e5] shadow-xl" style={{ left: Math.min(menu.x, window.innerWidth - 190), top: Math.min(menu.y, window.innerHeight - 190) }}>
      {([ ["ours", "使用左侧解决"], ["theirs", "使用右侧解决"], ["both", "接受双方"], ["base", "保留基准内容"], ["manual", "标记此块已解决"], ["pending", "撤销此块的解决"] ] as const).map(([choice, title]) => <button key={choice} role="menuitem" className="block w-full px-3 py-1.5 text-left hover:bg-[#2e436e]" onClick={() => choose(menu.index, choice)}>{title}</button>)}
    </div>}
  </div>;
}
