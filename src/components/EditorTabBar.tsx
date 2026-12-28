/**
 * VS Code Dark Modern 风格的编辑器/对比标签栏 (EditorTabBar)。
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  X,
  Lock,
  FileText,
  FileCode,
  Image as ImageIcon,
  FileDiff,
  File,
  Copy,
  FolderOpen,
  History,
  GitMerge,
} from "lucide-react";
import { IconButton } from "./IconButton";
import type { EditorTab, FileStatus } from "../types";

interface Props {
  tabs: EditorTab[];
  activeTabId: string | null;
  showHistoryAction?: boolean;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onCloseOtherTabs?: (id: string) => void;
  onCloseTabsToRight?: (id: string) => void;
  onCloseAllTabs?: () => void;
  /** 双击标签栏空白处创建临时文件；提供后即使没有标签也保留标签栏。 */
  onCreateUntitled?: () => void;
  onShowHistory?: () => void;
  onCopyPath?: (path: string) => void;
  onRevealInExplorer?: (path: string) => void;
}

const STATUS_COLOR_MAP: Partial<Record<FileStatus, string>> = {
  added: "text-vsc-git-added",
  untracked: "text-vsc-git-added",
  modified: "text-vsc-git-modified",
  deleted: "text-vsc-git-deleted",
  renamed: "text-vsc-git-added",
  conflicted: "text-vsc-git-conflict",
  type_change: "text-vsc-git-modified",
};

function renderTabIcon(tab: EditorTab) {
  if (tab.kind === "conflict-workspace") return <GitMerge size={13} className="text-vsc-git-modified" />;
  if (tab.untitled) return <FileText size={13} className="text-vsc-fg-muted" />;
  const ext = tab.path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "vue") return <span className="font-mono text-[11px] font-extrabold leading-none text-vsc-lang-vue">V</span>;
  if (ext === "ts" || ext === "tsx") return <span className="font-mono text-[10px] font-extrabold leading-none text-vsc-lang-typescript">TS</span>;
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") return <span className="font-mono text-[10px] font-extrabold leading-none text-vsc-lang-javascript">JS</span>;
  if (ext === "rs") return <span className="font-mono text-[10px] font-extrabold leading-none text-vsc-lang-rust">RS</span>;
  if (ext === "py") return <span className="font-mono text-[10px] font-extrabold leading-none text-vsc-lang-python">PY</span>;

  if (tab.kind !== "preview" && tab.kind !== "commit-preview") {
    return <FileDiff size={13} className="text-vsc-accent-fg" />;
  }
  if (ext === "md" || ext === "markdown") {
    return <FileText size={13} className="text-vsc-accent-fg" />;
  }
  if (["png", "jpg", "jpeg", "svg", "webp", "gif", "ico"].includes(ext)) {
    return <ImageIcon size={13} className="text-vsc-lang-image" />;
  }
  if (["json", "jsonc", "yaml", "yml", "toml", "xml", "css", "scss", "html"].includes(ext)) {
    return <FileCode size={13} className="text-vsc-git-modified" />;
  }
  return <File size={13} className="text-vsc-fg-muted" />;
}

export const EditorTabBar = React.memo(function EditorTabBar({
  tabs,
  activeTabId,
  showHistoryAction = false,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseAllTabs,
  onCreateUntitled,
  onShowHistory,
  onCopyPath,
  onRevealInExplorer,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    tab: EditorTab;
    index: number;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    if (containerRef.current && (e.deltaY !== 0 || e.deltaX !== 0)) {
      containerRef.current.scrollLeft += e.deltaY || e.deltaX;
    }
  }, []);

  const handleBlankDoubleClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!onCreateUntitled) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-tab-id], button, [data-tab-context-menu]')) return;
    event.preventDefault();
    onCreateUntitled();
  }, [onCreateUntitled]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        contextMenuRef.current &&
        !contextMenuRef.current.contains(e.target as Node)
      ) {
        setContextMenu(null);
      }
    };
    if (contextMenu) {
      window.addEventListener("mousedown", handleOutsideClick);
      return () => window.removeEventListener("mousedown", handleOutsideClick);
    }
  }, [contextMenu]);

  useEffect(() => {
    if (!activeTabId || !containerRef.current) return;
    const activeEl = containerRef.current.querySelector(
      `[data-tab-id="${CSS.escape(activeTabId)}"]`,
    ) as HTMLElement | null;
    if (activeEl) {
      activeEl.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
        inline: "nearest",
      });
    }
  }, [activeTabId]);

  if (tabs.length === 0 && !onCreateUntitled) {
    return null;
  }

  return (
    <div
      data-editor-tab-bar
      className="flex items-stretch h-[40px] gap-1 bg-vsc-sidebar px-2 py-1.5 border-b border-vsc-hover shrink-0 select-none"
      onDoubleClick={handleBlankDoubleClick}
    >
      <div
        ref={containerRef}
        className="flex items-stretch overflow-x-auto overflow-y-hidden flex-1 scrollbar-none"
        onWheel={handleWheel}
      >
        {tabs.length === 0 && (
          <div className="pointer-events-none flex h-full flex-1 select-none items-center px-2 text-[11px] text-vsc-fg-dim">
            双击标签栏空白处新建临时文件
          </div>
        )}
        {tabs.map((tab, idx) => {
          const isActive = tab.id === activeTabId;
          const statusColor = tab.statusKind ? (STATUS_COLOR_MAP[tab.statusKind] ?? "text-vsc-fg") : "text-vsc-fg";

          return (
            <div
              key={tab.id}
              data-tab-id={tab.id}
              className={`group inline-flex items-center h-full pl-3 pr-2 text-[12px] rounded-[10px] cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                isActive
                  ? "bg-vsc-active-inactive text-vsc-fg-bright font-medium shadow-vsc-highlight"
                  : "bg-transparent text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg"
              }`}
              onClick={() => onSelectTab(tab.id)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  tab,
                  index: idx,
                });
              }}
              title={tab.path}
            >
              <span className="inline-flex items-center justify-center mr-1.5 shrink-0">
                {renderTabIcon(tab)}
              </span>

              <span
                className={`whitespace-nowrap ${
                  tab.statusKind &&
                  (tab.kind === "preview" || tab.kind === "workdir-diff" || !isActive)
                    ? statusColor
                    : ""
                }`}
              >
                {tab.title}
              </span>

              {tab.subtitle && (
                <span
                  className={`ml-1.5 text-[11px] font-normal whitespace-nowrap ${
                    isActive ? "text-vsc-fg-muted" : "text-vsc-gutter"
                  }`}
                  title={tab.subtitle}
                >
                  {tab.subtitle}
                </span>
              )}

              {tab.statusLabel && (
                <span
                  className={`ml-1.5 text-[11px] font-semibold leading-none ${statusColor}`}
                  title={`状态: ${tab.statusKind || tab.statusLabel}`}
                >
                  {tab.statusLabel}
                </span>
              )}

              {tab.isDirty && <span className="ml-2 h-2 w-2 shrink-0 rounded-full bg-vsc-fg-bright" title="未保存修改" aria-label="未保存修改"/>}
              {tab.isReadOnly && (
                <span
                  className={`inline-flex items-center ml-1.5 shrink-0 ${
                    isActive ? "text-vsc-fg-muted" : "text-vsc-gutter"
                  }`}
                  title="只读"
                >
                  <Lock size={10} strokeWidth={2.2} />
                </span>
              )}

              <button
                type="button"
                className={`inline-flex items-center justify-center w-[18px] h-[18px] ml-2 border-none bg-transparent text-current rounded-lg p-0 cursor-pointer transition-opacity shrink-0 hover:bg-vsc-fg-bright/15 ${
                  isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-75 hover:!opacity-100"
                }`}
                title="关闭 (Ctrl+W)"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
              >
                <X size={12} strokeWidth={2} />
              </button>
            </div>
          );
        })}
      </div>

      {(showHistoryAction || tabs.length > 1) && (
        <div className="flex items-center gap-0.5 px-1 shrink-0">
          {showHistoryAction && onShowHistory && (
            <IconButton
              tooltip="回到提交历史列表"
              icon={<History size={13} />}
              onClick={onShowHistory}
            />
          )}
          {tabs.length > 1 && onCloseAllTabs && (
            <IconButton
              tooltip="全部关闭标签页"
              align="right"
              icon={<X size={13} />}
              onClick={onCloseAllTabs}
            />
          )}
        </div>
      )}

      {contextMenu && (
        <div
          ref={contextMenuRef}
          data-tab-context-menu
          className="fixed z-50 min-w-[180px] bg-vsc-elevated border border-vsc-border-strong rounded-xl py-1.5 shadow-vsc-menu text-[12px] text-vsc-fg"
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 200),
            top: Math.min(contextMenu.y, window.innerHeight - 220),
          }}
        >
          <button
            type="button"
            className="flex items-center gap-2 w-full text-left rounded-lg px-3 py-1.5 bg-transparent border-none text-inherit cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
            onClick={() => {
              onCloseTab(contextMenu.tab.id);
              setContextMenu(null);
            }}
          >
            <X size={13} />
            <span>关闭</span>
          </button>
          <button
            type="button"
            className="flex items-center gap-2 w-full text-left rounded-lg px-3 py-1.5 bg-transparent border-none text-inherit cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
            onClick={() => {
              onCloseOtherTabs?.(contextMenu.tab.id);
              setContextMenu(null);
            }}
          >
            <span>关闭其他标签页</span>
          </button>
          {contextMenu.index < tabs.length - 1 && (
            <button
              type="button"
              className="flex items-center gap-2 w-full text-left rounded-lg px-3 py-1.5 bg-transparent border-none text-inherit cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
              onClick={() => {
                onCloseTabsToRight?.(contextMenu.tab.id);
                setContextMenu(null);
              }}
            >
              <span>关闭右侧标签页</span>
            </button>
          )}
          <button
            type="button"
            className="flex items-center gap-2 w-full text-left rounded-lg px-3 py-1.5 bg-transparent border-none text-inherit cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
            onClick={() => {
              onCloseAllTabs?.();
              setContextMenu(null);
            }}
          >
            <span>全部关闭</span>
          </button>

          <div className="h-[1px] bg-vsc-border my-1" />

          {contextMenu.tab.path && !contextMenu.tab.untitled && (
            <>
              <button
                type="button"
                className="flex items-center gap-2 w-full text-left rounded-lg px-3 py-1.5 bg-transparent border-none text-inherit cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
                onClick={() => {
                  onCopyPath?.(contextMenu.tab.path);
                  setContextMenu(null);
                }}
              >
                <Copy size={13} />
                <span>复制相对路径</span>
              </button>
              {contextMenu.tab.kind !== "commit-preview" && <button
                type="button"
                className="flex items-center gap-2 w-full text-left rounded-lg px-3 py-1.5 bg-transparent border-none text-inherit cursor-pointer hover:bg-vsc-active-inactive hover:text-vsc-fg-bright"
                onClick={() => {
                  onRevealInExplorer?.(contextMenu.tab.path);
                  setContextMenu(null);
                }}
              >
                <FolderOpen size={13} />
                <span>在文件管理器中显示</span>
              </button>}
            </>
          )}
        </div>
      )}
    </div>
  );
});
