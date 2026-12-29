import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Keyboard, Palette, Settings, Sparkles, X, type LucideIcon } from "lucide-react";
import { AiSettingsPanel } from "./AiSettingsPanel";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { ShortcutsSettingsPanel } from "./ShortcutsSettingsPanel";

interface Props {
  onClose: () => void;
}

type SettingsCategory = "ai" | "appearance" | "shortcuts";

const NAV_ITEMS: ReadonlyArray<{ id: SettingsCategory; label: string; icon: LucideIcon }> = [
  { id: "ai", label: "AI 提交", icon: Sparkles },
  { id: "appearance", label: "外观", icon: Palette },
  { id: "shortcuts", label: "快捷键", icon: Keyboard },
];

const SIDEBAR_NOTES: Record<SettingsCategory, string> = {
  ai: "AI 配置仅保存在本机；API Key 不会回显。",
  appearance: "外观偏好仅保存在本机，切换立即生效。",
  shortcuts: "按范围归类，可搜索。",
};

const FOOTER_NOTES: Record<SettingsCategory, string> = {
  ai: "设置保存在本机并立即生效；API Key 不会回显，也不会写入普通配置文件。",
  appearance: "外观偏好保存在本机；切换主题立即生效，无需保存。",
  shortcuts: "快捷键为当前版本内置键位；本页仅用于查阅，按键标签会适配当前操作系统。",
};

export function SystemSettingsDialog({ onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [category, setCategory] = useState<SettingsCategory>("ai");
  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (!busyRef.current) onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const root = dialogRef.current;
    if (!root) return;
    const nodes = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((node) => !node.closest("[hidden]"));
    if (!nodes.length) {
      event.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === root)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const close = () => { if (!busy) onClose(); };

  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-vsc-backdrop-strong p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="system-settings-title"
        tabIndex={-1}
        onKeyDown={trapFocus}
        className="flex h-[min(88vh,760px)] w-[min(940px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-vsc-border bg-vsc-panel text-vsc-fg shadow-vsc-dialog outline-none"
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
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = category === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  className={`flex w-full items-center gap-2 rounded-lg border-0 px-2.5 py-2 text-left text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-vsc-focus ${
                    active ? "bg-vsc-selection text-vsc-fg-bright" : "bg-transparent text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright"
                  }`}
                  onClick={() => setCategory(item.id)}
                >
                  <Icon size={13} className="shrink-0 text-vsc-accent-fg" />
                  <span>{item.label}</span>
                </button>
              );
            })}
            <div className="mt-auto px-2 py-1 text-[10px] leading-relaxed text-vsc-fg-dim">{SIDEBAR_NOTES[category]}</div>
          </nav>
          <main className={`min-w-0 flex-1 px-5 py-4 ${category === "shortcuts" ? "overflow-hidden" : "overflow-y-auto"}`}>
            <div hidden={category !== "ai"}>
              <AiSettingsPanel onBusyChange={setBusy} />
            </div>
            <div hidden={category !== "appearance"}>
              <AppearanceSettingsPanel />
            </div>
            <div hidden={category !== "shortcuts"} className="h-full">
              <ShortcutsSettingsPanel />
            </div>
          </main>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-vsc-border-subtle bg-vsc-inset px-5 py-2.5 text-[10.5px] text-vsc-fg-dim">
          <span>{FOOTER_NOTES[category]}</span>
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
