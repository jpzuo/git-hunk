/**
 * 提交详情侧栏面板 (CommitDetailSidebar) —— VS Code Dark Modern 100% 原子化实现
 */

import React from "react";
import { ArrowLeft, FolderTree, GitCommitHorizontal, Tag } from "lucide-react";
import type { CommitDetail } from "../historyTypes";
import { FileTree } from "./FileTree";
import { IconButton } from "./IconButton";
import { CommitSnapshotTree, type SnapshotTreeState } from "./CommitSnapshotTree";

interface Props {
  detail: CommitDetail | null;
  loading: boolean;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
  onCreateTag?: (oid: string) => void;
  snapshot: { workdir: string; state: SnapshotTreeState } | null;
  onToggleSnapshot: () => void;
  onShowToast?: (kind: "info" | "error", text: string) => void;
}

function formatDate(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

export const CommitDetailSidebar = React.memo(function CommitDetailSidebar({
  detail,
  loading,
  selectedPath,
  onSelectFile,
  onCreateTag,
  snapshot,
  onToggleSnapshot,
  onShowToast,
}: Props) {
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      onShowToast?.("info", `已复制${label}`);
    } catch {
      onShowToast?.("error", "复制失败，请重试");
    }
  }

  const copyClass = "cursor-pointer text-left transition-colors hover:bg-vsc-fg-bright/5 focus-visible:outline focus-visible:outline-vsc-accent disabled:cursor-default";

  return (
    <div className="flex flex-col h-full min-h-0 bg-vsc-inset">
      <div className="flex items-center justify-between px-3 h-[35px] shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-vsc-fg">
          <GitCommitHorizontal size={14} className="text-vsc-fg-muted" />
          <span>{snapshot ? "项目快照" : "提交详情"}</span>
          {detail && (
            <button type="button" disabled={loading} aria-label="复制完整提交 ID"
              title={`点击复制完整提交 ID：${detail.oid}`}
              onClick={() => void copy(detail.oid, "提交 ID")}
              className={`${copyClass} font-mono text-[11px] px-1.5 py-0.5 rounded-lg bg-vsc-fg-bright/[0.06] text-vsc-fg normal-case`}>
              {detail.short_oid}
            </button>
          )}
        </div>
        {detail && (
          <div className="flex shrink-0 items-center gap-0.5">
            {onCreateTag && <IconButton
              tooltip={`在 ${detail.short_oid} 上新建标签`}
              align="right"
              icon={<Tag size={13} />}
              onClick={() => onCreateTag(detail.oid)}
            />}
            <IconButton
              tooltip={snapshot ? "返回本次变更" : "项目快照"}
              align="right" disabled={loading} aria-pressed={Boolean(snapshot)}
              variant={snapshot ? "active" : "ghost"}
              icon={snapshot ? <ArrowLeft size={13} /> : <FolderTree size={13} />}
              onClick={onToggleSnapshot}
            />
          </div>
        )}
      </div>

      {loading && !detail ? (
        <div className="py-7 px-4 text-center text-vsc-fg-dim text-[12px]">正在加载提交详情…</div>
      ) : detail ? (
        <>
          <div className="mx-2 my-2 rounded-xl bg-vsc-panel px-3 py-2.5 shrink-0">
            <button type="button" disabled={loading || !detail.message} aria-label="复制完整提交描述"
              title={`点击复制完整提交描述：${detail.message}`}
              onClick={() => void copy(detail.message, "提交描述")}
              className={`${copyClass} block w-full rounded-lg text-[12.5px] font-semibold text-vsc-fg-bright leading-snug mb-1.5 break-words`}>
              {detail.summary || "(无提交信息)"}
            </button>
            <div className="flex items-center flex-wrap gap-2 text-[11px] text-vsc-fg-dim">
              <button type="button" disabled={loading} aria-label="复制作者信息"
                title={`点击复制作者：${detail.author_name}${detail.author_email ? ` <${detail.author_email}>` : ""}`}
                className={`${copyClass} rounded-lg text-vsc-fg`}
                onClick={() => void copy(`${detail.author_name}${detail.author_email ? ` <${detail.author_email}>` : ""}`, "作者信息")}>
                {detail.author_name}
              </button>
              <button type="button" disabled={loading} aria-label="复制提交时间"
                title="点击复制提交时间" className={`${copyClass} rounded-lg`}
                onClick={() => void copy(formatDate(detail.timestamp), "提交时间")}>
                {formatDate(detail.timestamp)}
              </button>
              {detail.parents.length > 1 && (
                <button type="button" disabled={loading} aria-label="复制父提交 ID"
                  title="点击复制全部父提交 ID" onClick={() => void copy(detail.parents.join("\n"), "父提交 ID")}
                  className={`${copyClass} px-2 py-0.5 text-[10px] rounded-full bg-vsc-fg-bright/[0.06] text-vsc-fg-muted font-medium`}>
                  合并 · {detail.parents.length} 父
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 min-h-0 flex flex-col">
            {snapshot ? <CommitSnapshotTree
              key={JSON.stringify([snapshot.workdir, detail.oid])}
              workdir={snapshot.workdir} oid={detail.oid} state={snapshot.state}
              selectedPath={selectedPath} onSelectFile={onSelectFile}
            /> : <FileTree
              files={detail.files}
              selectedPath={selectedPath}
              onSelectFile={onSelectFile}
              title="本提交变更"
            />}
          </div>
        </>
      ) : (
        <div className="py-7 px-4 text-center text-vsc-fg-dim text-[12px]">暂无提交记录</div>
      )}
    </div>
  );
});
