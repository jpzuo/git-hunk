/**
 * Stash 工作区储藏面板（VS Code Dark Modern 100% 原子化实现）
 */

import { memo, useMemo, useState } from "react";
import { ArchiveRestore, Check, GitBranch, RefreshCw, Trash2, X } from "lucide-react";
import type { StashInfo } from "../types";
import type { CommitDetail } from "../historyTypes";
import { FileTree } from "./FileTree";
import { IconButton } from "./IconButton";
import { ResizableSplit } from "./ResizableSplit";

interface Props {
  stashes: StashInfo[];
  selectedStashOid: string | null;
  loading: boolean;
  detail: CommitDetail | null;
  detailLoading: boolean;
  detailError: string | null;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
  onRefresh: () => Promise<void>;
  onSelectStash: (stash: StashInfo) => void;
  onClear: () => Promise<void>;
  operationRunning: boolean;
  onPop: (index: number) => void;
  onApply: (index: number) => void;
  onDrop: (stash: StashInfo) => void;
  onBranch: (stash: StashInfo) => void;
}

function formatDate(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

export const StashPanel = memo(function StashPanel({
  stashes,
  selectedStashOid,
  loading,
  detail,
  detailLoading,
  detailError,
  selectedPath,
  onSelectFile,
  onRefresh,
  onSelectStash,
  onClear,
  operationRunning,
  onPop,
  onApply,
  onDrop,
  onBranch,
}: Props) {
  const [filter, setFilter] = useState("");
  const [clearingAll, setClearingAll] = useState(false);
  const selectedStash = stashes.find(stash => stash.oid === selectedStashOid);

  const filteredStashes = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return stashes;
    return stashes.filter(
      (s) =>
        s.message.toLowerCase().includes(q) ||
        `stash@{${s.index}}`.includes(q) ||
        String(s.index) === q ||
        formatDate(s.timestamp).toLowerCase().includes(q),
    );
  }, [stashes, filter]);

  const handleClearConfirm = async () => {
    setClearingAll(false);
    await onClear();
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#181818]">
      <div className="flex items-center justify-between px-3 h-[35px] shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#cccccc]">
            Stash 储藏
          </span>
          <span className="px-1.5 py-0.5 rounded-full bg-[#313131] text-[#cccccc] text-[10px] leading-none font-semibold">
            {stashes.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {stashes.length > 0 && (
            <button
              type="button"
              className="inline-flex items-center gap-1 h-[22px] px-2 text-[11px] rounded-[2px] bg-transparent border border-transparent text-[#f14c4c] hover:bg-[#f14c4c]/15 cursor-pointer"
              title="清空所有储藏记录 (Clear All)"
              onClick={() => setClearingAll(true)}
            >
              <Trash2 size={12} strokeWidth={1.75} />
              <span>清空</span>
            </button>
          )}
          <button
            type="button"
            className="flex items-center justify-center w-[22px] h-[22px] rounded-[4px] border-none bg-transparent text-[#cccccc] hover:bg-[#2a2d2e] hover:text-white cursor-pointer p-0"
            title="刷新 Stash 列表"
            disabled={loading}
            onClick={() => void onRefresh()}
          >
            <RefreshCw size={12} strokeWidth={1.75} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      <div className="px-2.5 py-1.5 bg-[#181818] shrink-0">
        <div className="flex items-center bg-[#313131] border border-[#3c3c3c] focus-within:border-[#0078d4] rounded-[2px] px-2 h-[26px]">
          <input
            type="text"
            className="border-none bg-transparent text-[#cccccc] placeholder-[#868686] text-[12px] w-full outline-none"
            placeholder="过滤储藏说明、索引或时间..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button
              type="button"
              className="flex items-center justify-center border-none bg-transparent text-[#9d9d9d] hover:text-white p-0.5 cursor-pointer"
              onClick={() => setFilter("")}
            >
              <X size={12} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>

      <ResizableSplit
        id="stash" orientation="vertical" label="调整储藏记录与文件列表高度"
        defaultSize={40} unit="percent" minFirstSize={64} minSecondSize={96}
        first={
      <div className="h-full overflow-y-auto min-h-0 py-1" aria-label="储藏记录">
        {filteredStashes.length === 0 ? (
          <div className="py-8 px-4 text-center text-[#868686] text-[12px]">
            {loading ? "正在读取储藏记录…" : filter ? "无匹配的储藏记录" : "暂无 Stash 储藏记录"}
          </div>
        ) : (
          filteredStashes.map((s) => {
            const isSelected = selectedStashOid === s.oid;
            return (
              <div
                key={s.oid || s.index}
                className={`px-3 py-2 cursor-pointer select-none transition-colors ${
                  isSelected
                    ? "bg-[#04395e] text-white"
                    : "text-[#cccccc] hover:bg-[#2a2d2e]"
                }`}
                onClick={() => onSelectStash(s)}
                title={s.message || "选择储藏后，在下方选择文件查看差异"}
              >
                <div className="flex items-center justify-between mb-1">
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      isSelected ? "text-white" : "text-[#9d9d9d]"
                    }`}
                  >
                    stash@{`{${s.index}}`}
                  </span>
                  <span className={`text-[11px] ${isSelected ? "text-white/75" : "text-[#868686]"}`}>
                    {formatDate(s.timestamp)}
                  </span>
                </div>
                <div className="text-[12px] truncate">
                  {s.message || "（无说明）"}
                </div>
              </div>
            );
          })
        )}
      </div>
        }
      >
      <section className="flex h-full min-h-0 flex-col overflow-hidden" aria-label="储藏的文件修改">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {detailLoading ? (
            <div role="status" className="px-3 py-6 text-center text-[12px] text-[#868686]">正在读取储藏文件…</div>
          ) : detailError ? (
            <div role="alert" className="px-3 py-6 break-words text-[12px] text-[#f48771]">读取储藏文件失败：{detailError}</div>
          ) : !selectedStashOid ? (
            <div className="px-3 py-6 text-center text-[12px] text-[#868686]">选择储藏记录后查看修改文件</div>
          ) : detail ? (
            <FileTree
              key={selectedStashOid}
              files={detail.files}
              selectedPath={selectedPath}
              onSelectFile={onSelectFile}
              title="储藏的文件修改"
              headerActions={
                <div className="flex shrink-0 items-center gap-0.5">
                  <IconButton tooltip="应用并删除储藏 (git stash pop)" disabled={operationRunning || !selectedStash} icon={<ArchiveRestore size={13} />} onClick={() => selectedStash && onPop(selectedStash.index)} />
                  <IconButton tooltip="仅应用储藏 (git stash apply)" disabled={operationRunning || !selectedStash} icon={<Check size={13} />} onClick={() => selectedStash && onApply(selectedStash.index)} />
                  <IconButton tooltip="基于储藏新建分支" disabled={operationRunning || !selectedStash} icon={<GitBranch size={13} />} onClick={() => selectedStash && onBranch(selectedStash)} />
                  <IconButton tooltip="丢弃此储藏" disabled={operationRunning || !selectedStash} variant="danger" align="right" icon={<Trash2 size={13} />} onClick={() => selectedStash && onDrop(selectedStash)} />
                </div>
              }
            />
          ) : null}
        </div>
      </section>
      </ResizableSplit>

      {clearingAll && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55"
          onClick={() => setClearingAll(false)}
        >
          <div
            className="w-[420px] max-w-[90vw] bg-[#252526] border border-[#454545] rounded-[6px] p-4 shadow-[0_12px_36px_rgba(0,0,0,0.7)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-[14px] font-semibold text-white mb-2">清空所有储藏 (Clear All)</div>
            <p className="text-[12.5px] text-[#cccccc] mb-2 mt-0">
              确定要清空仓库中全部的 <strong className="text-white">{stashes.length}</strong> 条 Stash 储藏记录吗？
            </p>
            <p className="text-[12px] text-[#f14c4c] mb-4 mt-0 leading-relaxed">
              警告：所有历史储藏的代码快照将被永久删除且无法恢复，请确保没有需要保留的重要未提交代码！
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 text-[12px] rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] text-[#cccccc] border border-[#3c3c3c] cursor-pointer"
                onClick={() => setClearingAll(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="px-3 py-1.5 text-[12px] rounded-[2px] bg-[#c74e39] hover:bg-[#e45b43] text-white border-none cursor-pointer font-medium"
                onClick={() => void handleClearConfirm()}
              >
                确定清空所有储藏
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
