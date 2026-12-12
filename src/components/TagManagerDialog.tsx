import { useEffect, useRef, type ComponentProps } from "react";
import { TagsPanel } from "./TagsPanel";

type Props = ComponentProps<typeof TagsPanel> & { onClose: () => void };

export function TagManagerDialog({ onClose, ...props }: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector("input")?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[48px]"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label="标签管理"
        className="flex h-[520px] max-h-[calc(100vh-80px)] w-[620px] max-w-[92vw] flex-col overflow-hidden rounded-[6px] border border-[#454545] bg-[#252526] text-[#cccccc] shadow-[0_12px_36px_rgba(0,0,0,0.7)]"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "Tab") {
            const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled)")]
              .filter(control => control.getClientRects().length > 0);
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }
        }}>
        <TagsPanel {...props} onClose={onClose} />
      </div>
    </div>
  );
}
