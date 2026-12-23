import React, { useEffect, useRef, useState } from "react";
import { X, Plus, Pencil, XSquare } from "lucide-react";
import type { WorkspaceSummary } from "../types";
import { sameWorkspace } from "../utils/workspaceIdentity";

export interface WorkspaceTabsProps {
  workspaces: WorkspaceSummary[];
  activePath: string | null;
  onSwitch: (path: string) => void;
  onClose: (path: string) => void;
  onCloseOthers?: (path: string) => void;
  onRename?: (path: string, currentAlias: string | null, originalName: string) => void;
  onNew: () => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  ws: WorkspaceSummary;
}

export const WorkspaceTabs = React.memo(function WorkspaceTabs({
  workspaces,
  activePath,
  onSwitch,
  onClose,
  onCloseOthers,
  onRename,
  onNew,
}: WorkspaceTabsProps) {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleGlobalClick = () => setContextMenu(null);
    window.addEventListener("click", handleGlobalClick);
    return () => window.removeEventListener("click", handleGlobalClick);
  }, []);

  useEffect(() => {
    const container = listRef.current;
    if (!container || !activePath) return;
    for (const child of Array.from(container.children)) {
      if (child instanceof HTMLElement && child.getAttribute("data-ws-path") === activePath) {
        child.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
        break;
      }
    }
  }, [activePath, workspaces.length]);

  return (
    <div className="flex items-center min-w-0 h-full gap-1 overflow-hidden pl-1 [-webkit-app-region:no-drag]">
      <div
        ref={listRef}
        className="flex items-center min-w-0 flex-1 overflow-x-auto scrollbar-none h-full"
        onWheel={(e) => {
          if (e.deltaY !== 0) {
            e.currentTarget.scrollLeft += e.deltaY;
          }
        }}
      >
        {workspaces.map((ws) => {
          const isActive = !!activePath && sameWorkspace(ws.path, activePath);
          const pending = ws.restore_state === "pending" || ws.restore_state === "opening";
          const branchLabel = ws.restore_state === "unavailable" ? "无法打开" : pending ? (ws.restore_state === "opening" ? "正在打开…" : "待加载") : ws.branch
            ? ws.detached
              ? `(${ws.branch})`
              : ws.branch
            : ws.detached
              ? "(detached)"
              : "(无分支)";

          const projectName = ws.alias || ws.project_name || ws.group || ws.original_name || ws.name;
          const directoryName = ws.path.replace(/\\/g, "/").split("/").filter(Boolean).pop() || ws.original_name || ws.name;
          const tooltip = `项目: ${projectName}\n分支: ${branchLabel}\n路径: ${ws.path}${ws.alias ? `\n别名: ${ws.alias}` : ""}`;

          return (
            <div
              key={ws.path}
              data-ws-path={ws.path}
              className={`group flex items-center gap-1.5 h-[30px] px-2.5 text-[12px] rounded-[10px] cursor-pointer whitespace-nowrap select-none transition-colors shrink-0 ${
                isActive
                  ? "bg-vsc-active-inactive text-vsc-fg-bright shadow-vsc-highlight"
                  : "bg-transparent text-vsc-fg-dim hover:bg-vsc-hover hover:text-vsc-fg"
              }`}
              onClick={() => onSwitch(ws.path)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  e.stopPropagation();
                  onClose(ws.path);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  ws,
                });
              }}
              title={ws.restore_error ? `${tooltip}\n${ws.restore_error}` : tooltip}
            >
              <span className="font-medium whitespace-nowrap shrink-0">{directoryName}</span>

              {ws.has_changes && (
                <span
                  className="w-1.5 h-1.5 rounded-full bg-vsc-warning shrink-0"
                  title="有未提交的变更"
                />
              )}
              {!pending && ws.restore_state !== "unavailable" && ws.has_changes === null && <span title="Git 状态尚未读取" className="text-[10px] text-vsc-fg-dim">…</span>}

              <button
                type="button"
                className={`inline-flex items-center justify-center w-4 h-4 rounded-lg border-none bg-transparent text-current hover:bg-vsc-fg-bright/15 cursor-pointer p-0 transition-opacity ${
                  isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-75 hover:!opacity-100"
                }`}
                title="关闭工作区 (Ctrl+W)"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(ws.path);
                }}
              >
                <X size={12} strokeWidth={2} />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="flex items-center justify-center w-7 h-7 mx-0.5 rounded-[10px] border-none bg-transparent text-vsc-fg-dim hover:bg-vsc-hover hover:text-vsc-fg-bright cursor-pointer shrink-0 transition-colors p-0"
        title="打开新工作区 (Ctrl+O)"
        onClick={onNew}
      >
        <Plus size={13} strokeWidth={2} />
      </button>

      {contextMenu && (
        <div
          className="fixed z-50 min-w-[190px] bg-vsc-elevated border border-vsc-border-strong rounded-xl py-1.5 shadow-vsc-menu text-[12px] text-vsc-fg"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {onRename && (
            <div
              className="mx-1.5 flex items-center gap-2 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
              onClick={() => {
                const ws = contextMenu.ws;
                setContextMenu(null);
                onRename(ws.path, ws.alias ?? null, ws.original_name ?? ws.name);
              }}
            >
              <Pencil size={12} strokeWidth={1.75} />
              <span>重命名显示别名...</span>
            </div>
          )}
          <div className="mx-2 my-1 h-px bg-vsc-fg-bright/5" />
          <div
            className="mx-1.5 flex items-center gap-2 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
            onClick={() => {
              const p = contextMenu.ws.path;
              setContextMenu(null);
              onClose(p);
            }}
          >
            <X size={12} strokeWidth={2} />
            <span>关闭工作区</span>
          </div>
          {onCloseOthers && workspaces.length > 1 && (
            <div
              className="mx-1.5 flex items-center gap-2 rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
              onClick={() => {
                const p = contextMenu.ws.path;
                setContextMenu(null);
                onCloseOthers(p);
              }}
            >
              <XSquare size={12} strokeWidth={1.75} />
              <span>关闭其他工作区</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
