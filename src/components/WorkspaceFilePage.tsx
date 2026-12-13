import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Code, Copy, Eye, ExternalLink, RefreshCw, Search } from "lucide-react";
import { marked } from "marked";
import { useDocument } from "../documents/useDocument";
import { checkDocument, documentKey, subscribeDocumentContent } from "../documents/store";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import { sanitizeMarkdownHtml } from "../utils/sanitizeHtml";
import { requestFind } from "../utils/findBridge";
import type { EditorTab } from "../types";
import { DocumentCodeEditor } from "./DocumentCodeEditor";
import { DocumentStatus } from "./DocumentStatus";
import { EditorBreadcrumbs } from "./EditorBreadcrumbs";
import { IconButton } from "./IconButton";

export function WorkspaceFilePage({workspace, path, refreshNonce, activeTab, onNavigateFile, onOpenFileExternal, fallback, onShowToast}: {
  workspace: string; path: string; refreshNonce: number; activeTab?: EditorTab | null; onNavigateFile?: (path: string) => void;
  onOpenFileExternal?: (path: string) => void; fallback: ReactNode; onShowToast?: (kind: "info" | "error", text: string) => void;
}) {
  const {doc, error} = useDocument(workspace, path, refreshNonce);
  const wrap = useCodeWrap();
  const [preview, setPreview] = useState(false);
  const contentVersion = useSyncExternalStore(fn => preview ? subscribeDocumentContent(documentKey(workspace, path), fn) : () => {}, () => preview ? doc?.contentRevision ?? 0 : 0);
  const markdown = /\.(md|markdown|mdown|mkd)$/i.test(path);
  const html = useMemo(() => preview && markdown && doc ? sanitizeMarkdownHtml(marked.parse(doc.text, {gfm: true, breaks: true}) as string) : "", [preview, markdown, doc?.key, doc?.generation, contentVersion]);
  const report = (cause: unknown) => onShowToast?.("error", String(cause));
  if (error) return <div className="flex-1 p-6 text-[13px] text-[#e2c08d]">无法打开工作区文件：{path}<p>{error}</p><button onClick={() => onOpenFileExternal?.(path)}>外部打开</button></div>;
  if (!doc) return <div className="flex-1 p-4 text-[12px] text-[#858585]">正在打开文件…</div>;
  if (doc.disk.content === null && doc.disk.exists) return <div className="flex min-h-0 flex-1 flex-col"><div className="px-3 py-1 text-[12px] text-[#e2c08d]">{doc.disk.read_only_reason}</div>{fallback}</div>;
  const tab: EditorTab = {...(activeTab ?? {id: `preview:${path}`, kind: "preview", title: path.split("/").pop()!, path}), isReadOnly: Boolean(doc.disk.read_only_reason)};
  return <div className="flex min-h-0 flex-1 flex-col bg-[#1f1f1f]">
    <EditorBreadcrumbs activeTab={tab} workdir={workspace} onOpenFile={onNavigateFile} rightSlot={<>
      <span className="mr-1 text-[11px]">{doc.saving ? "正在保存…" : doc.dirty ? "未保存" : ""}</span>
      <CodeWrapButton />
      {markdown && <IconButton tooltip={preview ? "查看源码" : "预览 Markdown"} icon={preview ? <Code size={13}/> : <Eye size={13}/>} onClick={() => setPreview(value => !value)}/>}
      {!preview && <IconButton tooltip="在当前文件中查找 (Ctrl+F)" icon={<Search size={13}/>} onClick={() => requestFind()}/>}
      <IconButton tooltip="复制文件内容" icon={<Copy size={13}/>} onClick={() => void navigator.clipboard.writeText(doc.raw).catch(report)}/>
      {onOpenFileExternal && <IconButton tooltip="外部打开" icon={<ExternalLink size={13}/>} onClick={() => onOpenFileExternal(path)}/>}
      <IconButton tooltip="刷新文件" icon={<RefreshCw size={13}/>} onClick={() => void checkDocument(doc)}/>
    </>}/>
    <DocumentStatus doc={doc}/>
    {!doc.disk.exists && !doc.dirty ? <div className="p-6 text-[13px] text-[#858585]">当前工作区中不存在 {path}。历史版本仍可在原标签中查看。</div> :
      preview ? <div className="flex-1 overflow-auto px-10 py-7"><div className="markdown-body" dangerouslySetInnerHTML={{__html: html}}/></div> :
      <DocumentCodeEditor doc={doc} wrap={wrap} activeTab={activeTab} readOnly={Boolean(doc.disk.read_only_reason)}/> }
  </div>;
}
