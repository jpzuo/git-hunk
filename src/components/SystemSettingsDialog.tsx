import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Settings, Sparkles, X } from "lucide-react";
import { AiSettingsPanel } from "./AiSettingsPanel";

interface Props {
  onClose: () => void;
}

export function SystemSettingsDialog({ onClose }: Props) {
  const [busy, setBusy] = useState(false);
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
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/65 p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="system-settings-title"
        className="flex h-[min(88vh,760px)] w-[min(940px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#1c2025] text-[#d4d9df] shadow-[0_26px_80px_rgba(0,0,0,0.7)]"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[#aebac7]"><Settings size={15} strokeWidth={1.8} /></span>
            <div className="min-w-0">
              <h2 id="system-settings-title" className="m-0 text-[15px] font-semibold text-white">系统设置</h2>
              <p className="mb-0 mt-0.5 text-[11px] text-[#8e99a5]">应用级配置，对所有仓库生效</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭系统设置"
            title={busy ? "正在保存，请稍候" : "关闭系统设置 (Esc)"}
            className="rounded-lg p-1.5 text-[#9ba4af] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          <nav aria-label="设置分类" className="flex w-[158px] shrink-0 flex-col gap-1 border-r border-white/[0.07] bg-black/10 p-2.5">
            <div className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wide text-[#74808c]">设置</div>
            <button
              type="button"
              aria-current="page"
              className="flex w-full items-center gap-2 rounded-lg border-0 bg-[#343c45] px-2.5 py-2 text-left text-[12px] font-medium text-white"
              onClick={() => undefined}
            >
              <Sparkles size={13} className="shrink-0 text-[#9bd3b4]" />
              <span>AI 提交</span>
            </button>
            <div className="mt-auto px-2 py-1 text-[10px] leading-relaxed text-[#74808c]">本版系统设置暂时只包含 AI 提交配置。</div>
          </nav>
          <main className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
            <AiSettingsPanel onBusyChange={setBusy} />
          </main>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.07] bg-[#181c20] px-5 py-2.5 text-[10.5px] text-[#7f8995]">
          <span>设置保存在本机；API Key 不会回显，也不会写入普通配置文件。</span>
          <button
            type="button"
            className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-[11.5px] text-[#d4d9df] transition-colors hover:bg-white/10 disabled:cursor-default disabled:opacity-40"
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
