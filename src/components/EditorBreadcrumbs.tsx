/**
 * VS Code Dark Modern 风格的层级面包屑导航栏 (EditorBreadcrumbs)。
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { EditorTab } from "../types";
import { BreadcrumbPicker } from "./BreadcrumbPicker";

interface Props {
  activeTab: EditorTab | null;
  workdir: string | null;
  onOpenFile?: (path: string) => void;
  rightSlot?: React.ReactNode;
}

export const EditorBreadcrumbs = React.memo(function EditorBreadcrumbs({
  activeTab,
  workdir,
  onOpenFile,
  rightSlot,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [picker, setPicker] = useState<{ path: string; anchor: HTMLButtonElement } | null>(null);
  const navigable = activeTab?.kind === "preview" && !activeTab.untitled && Boolean(workdir && onOpenFile);
  useEffect(() => { setPicker(null); }, [activeTab?.id, workdir, navigable]);
  const segments = useMemo(() => {
    if (!activeTab || !activeTab.path) return [];
    if (activeTab.untitled) return [{ label: activeTab.title, isFile: true }];

    const normWorkdir = (workdir || "").replace(/\\/g, "/").replace(/\/$/, "");
    const parts: { label: string; fullPath?: string; isFile?: boolean }[] = [];

    if (normWorkdir) {
      const workdirParts = normWorkdir.split("/").filter(Boolean);
      if (workdirParts.length > 0) {
        parts.push({ label: workdirParts[workdirParts.length - 1] });
      }
    }

    const relParts = activeTab.path.replace(/\\/g, "/").split("/").filter(Boolean);
    let accum = "";
    relParts.forEach((part, index) => {
      accum = accum ? `${accum}/${part}` : part;
      parts.push({
        label: part,
        fullPath: accum,
        isFile: index === relParts.length - 1,
      });
    });

    return parts;
  }, [activeTab, workdir]);

  if (!activeTab || segments.length === 0) {
    return null;
  }

  return (
    <div ref={container} aria-label="文件路径" className="flex items-center justify-between gap-2 min-h-[28px] px-3 py-1 bg-vsc-editor text-[12px] text-vsc-fg-muted shrink-0 select-none">
      <div className="flex items-center overflow-x-auto scrollbar-none min-w-0 flex-1">
        {segments.map((seg, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && (
              <ChevronRight size={12} className="mx-1 text-vsc-gutter shrink-0" strokeWidth={1.75} />
            )}
            {navigable ? <button type="button"
              className={`cursor-pointer whitespace-nowrap rounded-md px-1 py-0.5 transition-colors hover:bg-vsc-hover hover:text-vsc-fg-bright focus-visible:outline focus-visible:outline-vsc-accent ${seg.isFile ? "text-vsc-fg font-medium" : "text-vsc-fg-muted"}`}
              aria-label={`浏览 ${seg.label} 的同级目录和文件`}
              aria-haspopup="dialog" aria-expanded={picker?.path === (seg.fullPath ?? "")}
              title="浏览同级目录和文件"
              onClick={event => setPicker(picker?.path === (seg.fullPath ?? "") ? null : { path: seg.fullPath ?? "", anchor: event.currentTarget })}
            >{seg.label}</button> : <span
              className={`cursor-default whitespace-nowrap ${seg.isFile ? "text-vsc-fg font-medium" : "text-vsc-fg-muted"}`}
              title={seg.fullPath || seg.label}
            >{seg.label}</span>}
          </React.Fragment>
        ))}

        {activeTab.subtitle && (
          <span className="ml-2 text-[11px] text-vsc-fg-dim whitespace-nowrap" title={activeTab.subtitle}>
            {activeTab.subtitle}
          </span>
        )}
      </div>

      {rightSlot && (
        <div className="flex items-center gap-1 shrink-0">
          {rightSlot}
        </div>
      )}
      {navigable && picker && workdir && onOpenFile && <BreadcrumbPicker
        key={JSON.stringify([workdir, activeTab.id, picker.path])}
        workdir={workdir} selectedPath={picker.path} anchor={picker.anchor}
        breadcrumbContainer={container.current}
        onOpenFile={path => { setPicker(null); onOpenFile(path); }}
        onClose={() => { setPicker(null); if (picker.anchor.isConnected) picker.anchor.focus(); }}
      />}
    </div>
  );
});
