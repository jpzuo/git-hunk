import { useState } from "react";
import { checkDocument, discardDocument, saveDocument, type DocumentModel } from "../documents/store";
import { confirmGitAction } from "../commands/confirmation";
import { DocumentCodeEditor } from "./DocumentCodeEditor";
export function DocumentStatus({doc}: {doc: DocumentModel}) {
  const [compare, setCompare] = useState(false);
  const external = doc.external;
  const action = async (kind: "reload" | "overwrite") => {
    if (!external) return;
    if (!await confirmGitAction(doc.workspace, kind === "reload" ? "放弃未保存修改并重新读取磁盘？" : external.exists ? "用当前草稿覆盖磁盘文件？" : "在原路径重新创建文件？", [doc.path])) return;
    try { if (kind === "reload") await discardDocument(doc); else await saveDocument(doc, external.version, !external.exists); } catch { /* Retain error on document. */ }
  };
  const bannerButton = "rounded-lg border-none bg-transparent px-2 py-0.5 text-[12px] text-vsc-warning-fg cursor-pointer transition-colors hover:bg-vsc-warning/15";
  return <>
    {(doc.error || external || !doc.disk.exists || doc.disk.read_only_reason) && <div role="status" className="shrink-0 bg-vsc-warning-soft px-3 py-2 text-[12px] text-vsc-warning-fg">
      <span>{doc.error || (external ? external.exists ? "磁盘文件已变化，当前草稿已保留" : "磁盘文件已被删除，当前草稿已保留" : !doc.disk.exists ? "工作区中不存在此文件" : doc.disk.read_only_reason)}</span>
      {external && <span className="ml-2 inline-flex gap-1">
        <button className={bannerButton} onClick={() => setCompare(true)}>比较磁盘内容</button>
        <button className={bannerButton} onClick={() => void action("reload")}>重新读取并放弃草稿</button>
        <button className={bannerButton} onClick={() => void action("overwrite")}>{external.exists ? "覆盖磁盘" : "重新创建文件"}</button>
      </span>}
      {!external && doc.error && <button className={`${bannerButton} ml-2`} onClick={() => void checkDocument(doc)}>重新检查</button>}
    </div>}
    {compare && <div data-document-overlay="true" className="modal-backdrop fixed inset-0 z-[900] flex flex-col bg-vsc-editor p-5" role="dialog" aria-modal="true" aria-label="比较磁盘内容" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setCompare(false); } }}>
      <div className="mb-3 flex items-center justify-between text-[13px] text-vsc-fg"><span>左侧：磁盘版本 · 右侧：当前草稿 — {doc.path}</span><button autoFocus className="rounded-lg border-none bg-vsc-input px-2.5 py-1 text-[12px] text-vsc-fg cursor-pointer transition-colors hover:bg-vsc-active-inactive" onClick={() => setCompare(false)}>关闭比较</button></div>
      <DocumentCodeEditor doc={doc} original={external?.content ?? ""} wrap readOnly />
    </div>}
  </>;
}
