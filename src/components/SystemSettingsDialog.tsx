import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Palette, Settings, Sparkles, X } from "lucide-react";
import { AiSettingsPanel } from "./AiSettingsPanel";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";

interface Props {
  onClose: () => void;
}

export function SystemSettingsDialog({ onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [category, setCategory] = useState<"ai" | "appearance">("ai");
  const busyRef = useRef(false);
  busyRef.current = busy;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (!busyRef.current) onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const close = () => { if (!busy) onClose(); };

  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-vsc-backdrop-strong p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="system-settings-title"
        className="flex h-[min(88vh,760px)] w-[min(940px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-vsc-border bg-vsc-panel text-vsc-fg shadow-vsc-dialog"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-vsc-border-subtle px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-vsc-fg-bright/[0.06] text-vsc-fg-muted"><Settings size={15} strokeWidth={1.8} /></span>
            <div className="min-w-0">
              <h2 id="system-settings-title" className="m-0 text-[15px] font-semibold text-vsc-fg-bright">系统设置</h2>
              <p className="mb-0 mt-0.5 text-[11px] text-vsc-fg-muted">应用级配置，对所有仓库生效</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭系统设置"
            title={busy ? "正在保存，请稍候" : "关闭系统设置 (Esc)"}
            className="rounded-lg p-1.5 text-vsc-fg-muted transition-colors hover:bg-vsc-fg-bright/10 hover:text-vsc-fg-bright disabled:cursor-default disabled:opacity-40"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          <nav aria-label="设置分类" className="flex w-[158px] shrink-0 flex-col gap-1 border-r border-vsc-border-subtle bg-vsc-inset p-2.5">
            <div className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wide text-vsc-fg-dim">设置</div>
            <button
              type="button"
              aria-current={category === "ai" ? "page" : undefined}
              className={`flex w-full items-center gap-2 rounded-lg border-0 px-2.5 py-2 text-left text-[12px] font-medium transition-colors ${
                category === "ai" ? "bg-vsc-selection text-vsc-fg-bright" : "bg-transparent text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright"
              }`}
              onClick={() => setCategory("ai")}
            >
              <Sparkles size={13} className="shrink-0 text-vsc-accent-fg" />
              <span>AI 提交</span>
            </button>
            <button
              type="button"
              aria-current={category === "appearance" ? "page" : undefined}
              className={`flex w-full items-center gap-2 rounded-lg border-0 px-2.5 py-2 text-left text-[12px] font-medium transition-colors ${
                category === "appearance" ? "bg-vsc-selection text-vsc-fg-bright" : "bg-transparent text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright"
              }`}
              onClick={() => setCategory("appearance")}
            >
              <Palette size={13} className="shrink-0 text-vsc-accent-fg" />
              <span>外观</span>
            </button>
            <div className="mt-auto px-2 py-1 text-[10px] leading-relaxed text-vsc-fg-dim">外观偏好仅保存在本机，切换立即生效。</div>
          </nav>
          <main className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
            <div hidden={category !== "ai"}>
              <AiSettingsPanel onBusyChange={setBusy} />
            </div>
            <div hidden={category !== "appearance"}>
              <AppearanceSettingsPanel />
            </div>
          </main>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-vsc-border-subtle bg-vsc-inset px-5 py-2.5 text-[10.5px] text-vsc-fg-dim">
          <span>设置保存在本机并立即生效；API Key 不会回显，也不会写入普通配置文件。</span>
          <button
            type="button"
            className="rounded-lg border border-vsc-border bg-vsc-elevated px-3 py-1.5 text-[11.5px] text-vsc-fg transition-colors hover:bg-vsc-hover disabled:cursor-default disabled:opacity-40"
            disabled={busy}
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
