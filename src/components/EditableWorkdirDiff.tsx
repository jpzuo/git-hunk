import { useRef, useState, type ComponentProps } from "react";
import { Copy, FileCode, Plus, RefreshCw, Undo2 } from "lucide-react";
import type { SideBySideDiff } from "./SideBySideDiff";
import { useDocument } from "../documents/useDocument";
import { checkDocument } from "../documents/store";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import { useImportNavigation } from "../hooks/useImportNavigation";
import { DocumentCodeEditor } from "./DocumentCodeEditor";
import { DocumentStatus } from "./DocumentStatus";
import { EditorBreadcrumbs } from "./EditorBreadcrumbs";
import { IconButton } from "./IconButton";
import { WorkdirHunkRail } from "./WorkdirHunkRail";

export function EditableWorkdirDiff(props: ComponentProps<typeof SideBySideDiff>) {
  const { pair, workdir, activeTab, onSelectHunk } = props;
  const { doc, error } = useDocument(workdir ?? null, pair?.path ?? null);
  const onImportActivate = useImportNavigation(workdir ?? null, doc, props.onOpenImport, props.onShowToast);
  const wrap = useCodeWrap();
  const [pendingHunk, setPendingHunk] = useState<number | null>(null);
  const pendingRef = useRef(false);
  if (error) return <div className="p-4 text-[13px] text-vsc-git-modified">{error}</div>;
  if (!doc || !pair) return <div className="p-4 text-[12px] text-vsc-gutter">正在打开差异编辑器…</div>;
  // Git hunk operations must use the saved disk version, never an unsaved draft.
  const hunkEnabled = !doc.dirty && !doc.saving && !doc.external && !props.loading
    && pair.new_content.replace(/\r\n/g, "\n").replace(/^\uFEFF/, "") === doc.text;
  const runHunkAction = (index: number, action: ((hunkIndex: number) => void | Promise<void>) | undefined) => {
    if (!hunkEnabled || !action || pendingRef.current || !pair.version_token) return;
    pendingRef.current = true;
    setPendingHunk(index);
    onSelectHunk?.(index, pair.version_token);
    let result: void | Promise<void>;
    try {
      result = action(index);
    } catch (cause) {
      pendingRef.current = false;
      setPendingHunk(null);
      throw cause;
    }
    void Promise.resolve(result).catch(() => { /* App reports the failed Git action and refreshes the diff. */ }).finally(() => {
      pendingRef.current = false;
      setPendingHunk(null);
    });
  };
  const status = doc.saving ? "正在保存…" : doc.dirty ? "未保存 · 保存后更新变更块操作" : props.loading ? "刷新中…"
    : pendingHunk !== null ? "正在更新变更块…" : !hunkEnabled ? (doc.external ? "磁盘文件已变化 · 刷新后更新变更块操作" : "等待差异刷新…") : "";
  const selectHunkAtLine = (line: number, side: "old" | "new") => {
    if (!hunkEnabled || !pair.version_token) return;
    const hunk = pair.hunks.find(hunk => side === "new"
      ? hunk.new_lines === 0 ? line === Math.max(1, hunk.new_start) : line >= hunk.new_start && line < hunk.new_start + hunk.new_lines
      : hunk.old_lines === 0 ? line === Math.max(1, hunk.old_start) : line >= hunk.old_start && line < hunk.old_start + hunk.old_lines);
    if (hunk) onSelectHunk?.(hunk.index, pair.version_token);
  };
  return <div className="flex min-h-0 flex-1 flex-col bg-vsc-editor">
    <EditorBreadcrumbs activeTab={activeTab ?? null} workdir={workdir ?? null} rightSlot={<>
      <CodeWrapButton />
      <span className="text-[11px]">{status}</span>
      <IconButton tooltip="打开工作区文件" icon={<FileCode size={13} />} onClick={props.onOpenFile} />
      <IconButton tooltip="复制相对路径" icon={<Copy size={13} />} onClick={props.onCopyPath} />
      {props.onStageFile && <IconButton tooltip="暂存文件" icon={<Plus size={13} />} onClick={props.onStageFile} />}
      {props.onDiscardFile && <IconButton tooltip="放弃更改" icon={<Undo2 size={13} />} onClick={props.onDiscardFile} />}
      <IconButton tooltip="刷新文件" icon={<RefreshCw size={13} />} onClick={() => void checkDocument(doc)} />
    </>} />
    <DocumentStatus doc={doc} />
    {!doc.disk.exists && !doc.dirty ? <div className="p-5 text-[12px] text-vsc-git-modified">工作区文件已被删除</div> : doc.disk.content === null && !doc.dirty ? <div className="p-5 text-[12px] text-vsc-git-modified">{doc.disk.read_only_reason}</div> :
      <DocumentCodeEditor doc={doc} wrap={wrap} original={pair.old_content} originalExists={pair.old_exists} activeTab={activeTab} isActive={props.isActive ?? true} readOnly={Boolean(doc.disk.read_only_reason)}
        onImportActivate={onImportActivate}
        onSelectLine={line => selectHunkAtLine(line, "new")}
        onSelectBaselineLine={line => selectHunkAtLine(line, "old")}
        renderMergeOverlay={(geometry, restoreFocus) => <WorkdirHunkRail
          geometry={geometry}
          hunks={pair.hunks}
          enabled={hunkEnabled}
          versionToken={pair.version_token}
          selectedHunkIndex={props.selectedHunkIndex}
          pending={pendingHunk !== null}
          onSelectHunk={onSelectHunk}
          onStageHunk={props.onStageHunk ? index => runHunkAction(index, props.onStageHunk) : undefined}
          onDiscardHunk={props.onDiscardHunk ? index => runHunkAction(index, props.onDiscardHunk) : undefined}
          onRestoreFocus={restoreFocus}
        />} />}
  </div>;
}
