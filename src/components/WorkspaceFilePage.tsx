import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Code, Copy, Eye, ExternalLink, RefreshCw, Search, GitCommitHorizontal } from "lucide-react";
import { marked } from "marked";
import { useDocument } from "../documents/useDocument";
import { checkDocument, documentKey, subscribeDocumentContent } from "../documents/store";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import { useCodeBlame } from "../hooks/useCodeBlame";
import { useImportNavigation } from "../hooks/useImportNavigation";
import { sanitizeMarkdownHtml } from "../utils/sanitizeHtml";
import { requestFind } from "../utils/findBridge";
import type { EditorTab } from "../types";
import { DocumentCodeEditor } from "./DocumentCodeEditor";
import { DocumentStatus } from "./DocumentStatus";
import { EditorBreadcrumbs } from "./EditorBreadcrumbs";
import { IconButton } from "./IconButton";
import { createApi } from "../api";
import type { FileBlameHunk } from "../historyTypes";

export function WorkspaceFilePage({workspace, path, refreshNonce, activeTab, onNavigateFile, onOpenImport, onOpenFileExternal, fallback, onShowToast, onOpenFileHistory, onOpenCommit}: {
  workspace: string; path: string; refreshNonce: number; activeTab?: EditorTab | null; onNavigateFile?: (path: string) => void;
  onOpenImport?: (path: string) => void;
  onOpenFileExternal?: (path: string) => void; fallback: ReactNode; onShowToast?: (kind: "info" | "error", text: string) => void; onOpenFileHistory?: (path: string) => void; onOpenCommit?: (oid: string) => void;
}) {
  const {doc, error} = useDocument(workspace, path, refreshNonce);
  const untitled = Boolean(activeTab?.untitled);
  const onImportActivate = useImportNavigation(workspace, doc, onOpenImport, onShowToast);
  const blameContentVersion = useSyncExternalStore(
    listener => doc ? subscribeDocumentContent(doc.key, listener) : () => {},
    () => doc?.contentRevision ?? 0,
    () => 0,
  );
  const api = useMemo(() => createApi(workspace), [workspace]);
  const [blame, setBlame] = useState<FileBlameHunk[]>([]);
  const [blameError, setBlameError] = useState<string | null>(null);
  const [blameRetry, setBlameRetry] = useState(0);
  const blameEnabled = useCodeBlame() && !untitled;
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    setBlame([]);
    setBlameError(null);
    if (!doc || !blameEnabled) return () => { current = false; };
    timer = window.setTimeout(() => {
      void api.fileBlame(null, path, doc.text).then(value => {
        if (current && api.isCurrent() && doc.contentRevision === blameContentVersion) setBlame(value);
      }).catch(cause => {
        if (current && api.isCurrent()) setBlameError(String(cause));
      });
    }, blameContentVersion === 0 ? 0 : 300);
    return () => { current = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [api, path, doc?.key, doc?.generation, doc?.contentRevision, blameContentVersion, blameRetry, blameEnabled]);
  const wrap = useCodeWrap();
  const markdown = /\.(md|markdown|mdown|mkd)$/i.test(path);
  // 手动切换只对当前 path 生效；path/跳转目标变化后立即回到该文件类型的默认视图。
  // 带目标行（全局搜索命中）时保留源码视图，确保行定位和命中高亮仍然有效。
  const jumpNonce = activeTab?.jumpNonce;
  const defaultPreview = markdown && activeTab?.targetLine === undefined;
  const [viewOverride, setViewOverride] = useState<{path: string; jumpNonce?: number; preview: boolean} | null>(null);
  const preview = viewOverride?.path === path && viewOverride.jumpNonce === jumpNonce ? viewOverride.preview : defaultPreview;
  useEffect(() => { setViewOverride(null); }, [path, jumpNonce]);
  const contentVersion = useSyncExternalStore(fn => preview ? subscribeDocumentContent(documentKey(workspace, path), fn) : () => {}, () => preview ? doc?.contentRevision ?? 0 : 0);
  const html = useMemo(() => {
    if (!preview || !markdown || !doc) return "";
    try {
      return sanitizeMarkdownHtml(marked.parse(doc.text, {gfm: true, breaks: true}) as string);
    } catch (cause) {
      console.error("Markdown 解析异常:", cause);
      return "<p>Markdown 解析失败，请查看源码。</p>";
    }
  }, [preview, markdown, doc?.key, doc?.generation, contentVersion]);
  const report = (cause: unknown) => onShowToast?.("error", String(cause));
  if (error) return <div className="flex-1 p-6 text-[13px] text-vsc-git-modified">无法打开工作区文件：{path}<p>{error}</p>{!untitled && <button className="ml-1 cursor-pointer rounded-lg border-none bg-vsc-input px-2.5 py-1 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-active-inactive hover:text-vsc-fg-bright" onClick={() => onOpenFileExternal?.(path)}>外部打开</button>}</div>;
  if (!doc) return <div className="flex-1 p-4 text-[12px] text-vsc-gutter">正在打开文件…</div>;
  if (doc.disk.content === null && doc.disk.exists) return <div className="flex min-h-0 flex-1 flex-col"><div className="px-3 py-1 text-[12px] text-vsc-git-modified">{doc.disk.read_only_reason}</div>{fallback}</div>;
  const tab: EditorTab = {...(activeTab ?? {id: `preview:${path}`, kind: "preview", title: path.split("/").pop()!, path}), isReadOnly: Boolean(doc.disk.read_only_reason)};
  return <div className="flex min-h-0 flex-1 flex-col bg-vsc-editor">
    <EditorBreadcrumbs activeTab={tab} workdir={workspace} onOpenFile={onNavigateFile} rightSlot={<>
      <span className="mr-1 text-[11px] text-vsc-fg-muted">{doc.saving ? "正在保存…" : doc.dirty ? "未保存" : ""}</span>
      <CodeWrapButton />
      {blameError && <button type="button" title={blameError} className="cursor-pointer px-1 text-[10px] text-vsc-git-modified hover:text-vsc-fg-bright" onClick={() => setBlameRetry(n => n + 1)}>行归属读取失败 · 重试</button>}
      {onOpenFileHistory && !untitled && <IconButton tooltip="查看文件历史" icon={<GitCommitHorizontal size={13}/>} onClick={() => onOpenFileHistory(path)}/>}
      {markdown && <IconButton tooltip={preview ? "查看源码" : "预览 Markdown"} icon={preview ? <Code size={13}/> : <Eye size={13}/>} onClick={() => setViewOverride({path, jumpNonce, preview: !preview})}/>}
      {!preview && <IconButton tooltip="在当前文件中查找 (Ctrl+F)" icon={<Search size={13}/>} onClick={() => requestFind()}/>}
      <IconButton tooltip="复制文件内容" icon={<Copy size={13}/>} onClick={() => void navigator.clipboard.writeText(doc.raw).catch(report)}/>
      {onOpenFileExternal && !untitled && <IconButton tooltip="外部打开" icon={<ExternalLink size={13}/>} onClick={() => onOpenFileExternal(path)}/>}
      {!untitled && <IconButton tooltip="刷新文件" icon={<RefreshCw size={13}/>} onClick={() => void checkDocument(doc)}/>}
    </>}/>
    <DocumentStatus doc={doc}/>
    {!doc.disk.exists && !doc.dirty ? <div className="p-6 text-[13px] text-vsc-gutter">当前工作区中不存在 {path}。历史版本仍可在原标签中查看。</div> :
      preview ? <div className="flex-1 overflow-auto px-10 py-7"><div className="markdown-body" dangerouslySetInnerHTML={{__html: html}}/></div> :
      <DocumentCodeEditor doc={doc} wrap={wrap} activeTab={activeTab} readOnly={Boolean(doc.disk.read_only_reason)} blame={blame} blameEnabled={blameEnabled} onOpenCommit={onOpenCommit} onImportActivate={onImportActivate}/> }
  </div>;
}
