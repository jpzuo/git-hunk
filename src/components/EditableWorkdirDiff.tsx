import type { ComponentProps } from "react";
import { Copy, FileCode, Minus, Plus, RefreshCw, Undo2 } from "lucide-react";
import type { SideBySideDiff } from "./SideBySideDiff";
import { useDocument } from "../documents/useDocument";
import { checkDocument } from "../documents/store";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import { DocumentCodeEditor } from "./DocumentCodeEditor";
import { DocumentStatus } from "./DocumentStatus";
import { EditorBreadcrumbs } from "./EditorBreadcrumbs";
import { IconButton } from "./IconButton";

export function EditableWorkdirDiff(props: ComponentProps<typeof SideBySideDiff>) {
  const { pair, workdir, activeTab, onSelectHunk } = props;
  const { doc, error } = useDocument(workdir ?? null, pair?.path ?? null);
  const wrap = useCodeWrap();
  if (error) return <div className="p-4 text-[13px] text-[#e2c08d]">{error}</div>;
  if (!doc || !pair) return <div className="p-4 text-[12px] text-[#858585]">正在打开差异编辑器…</div>;
  // Git hunk operations must use the saved disk version, never an unsaved draft.
  const hunkEnabled = !doc.dirty && !doc.saving && !doc.external && !props.loading
    && pair.new_content.replace(/\r\n/g, "\n").replace(/^\uFEFF/, "") === doc.text;
  return <div className="flex min-h-0 flex-1 flex-col bg-[#1f1f1f]">
    <EditorBreadcrumbs activeTab={activeTab ?? null} workdir={workdir ?? null} rightSlot={<>
      <CodeWrapButton />
      <span className="text-[11px]">{doc.saving ? "正在保存…" : doc.dirty ? "未保存" : props.loading ? "刷新中…" : ""}</span>
      <IconButton tooltip="打开工作区文件" icon={<FileCode size={13} />} onClick={props.onOpenFile} />
      <IconButton tooltip="复制相对路径" icon={<Copy size={13} />} onClick={props.onCopyPath} />
      {props.onStageFile && <IconButton tooltip="暂存文件" icon={<Plus size={13} />} onClick={props.onStageFile} />}
      {props.onDiscardFile && <IconButton tooltip="放弃更改" icon={<Undo2 size={13} />} onClick={props.onDiscardFile} />}
      <IconButton tooltip="刷新文件" icon={<RefreshCw size={13} />} onClick={() => void checkDocument(doc)} />
    </>} />
    <DocumentStatus doc={doc} />
    <div className="grid grid-cols-2 border-b border-[#333] text-[11px] text-[#9d9d9d]"><span className="px-3 py-1">暂存版本 · 只读</span><span className="px-3 py-1">工作区 · {doc.disk.read_only_reason || "可编辑"}</span></div>
    {!doc.disk.exists && !doc.dirty ? <div className="p-5 text-[12px] text-[#e2c08d]">工作区文件已被删除</div> : doc.disk.content === null && !doc.dirty ? <div className="p-5 text-[12px] text-[#e2c08d]">{doc.disk.read_only_reason}</div> :
      <DocumentCodeEditor doc={doc} wrap={wrap} original={pair.old_content} activeTab={activeTab} isActive={props.isActive ?? true} readOnly={Boolean(doc.disk.read_only_reason)} onSelectLine={line => {
        if (!hunkEnabled || !pair.version_token) return;
        const hunk = pair.hunks.find(hunk => hunk.new_lines === 0 ? line === Math.max(1, hunk.new_start) : line >= hunk.new_start && line < hunk.new_start + hunk.new_lines);
        if (hunk) onSelectHunk?.(hunk.index, pair.version_token);
      }} />}
    <div aria-label="Git 变更块操作" className="max-h-[160px] shrink-0 overflow-auto border-t border-[#333] px-3 py-1 text-[11px] text-[#cccccc]">
      {!hunkEnabled && <span>请先保存文件并等待差异刷新，再操作 Git 变更块</span>}
      {pair.hunks.map(hunk => <div key={hunk.index} className={`flex items-center gap-2 py-0.5 ${props.selectedHunkIndex === hunk.index ? "bg-[#04395e]" : ""}`}>
        <button disabled={!hunkEnabled} onClick={() => onSelectHunk?.(hunk.index, pair.version_token!)}>变更块 {hunk.index + 1} · −{hunk.old_start},{hunk.old_lines} +{hunk.new_start},{hunk.new_lines}</button>
        {props.onStageHunk && <IconButton tooltip={`暂存变更块 ${hunk.index + 1}`} icon={<Plus size={12} />} disabled={!hunkEnabled} onClick={() => props.onStageHunk!(hunk.index)} />}
        {props.onUnstageHunk && <IconButton tooltip={`取消暂存变更块 ${hunk.index + 1}`} icon={<Minus size={12} />} disabled={!hunkEnabled} onClick={() => props.onUnstageHunk!(hunk.index)} />}
        {props.onDiscardHunk && <IconButton tooltip={`丢弃变更块 ${hunk.index + 1}`} icon={<Undo2 size={12} />} disabled={!hunkEnabled} onClick={() => props.onDiscardHunk!(hunk.index)} />}
      </div>)}
    </div>
  </div>;
}
