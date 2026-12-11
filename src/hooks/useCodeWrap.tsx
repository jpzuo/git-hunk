import { useSyncExternalStore } from "react";
import { WrapText } from "lucide-react";

const listeners = new Set<() => void>();
let enabled = true;
try { enabled = localStorage.getItem("git-hunk.code-wrap") !== "false"; } catch { /* Use the default when storage is unavailable. */ }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useCodeWrap() {
  return useSyncExternalStore(subscribe, () => enabled, () => true);
}
export function CodeWrapButton() {
  const wrap = useCodeWrap();
  return <button type="button" aria-label="自动换行" aria-pressed={wrap}
    title={wrap ? "关闭自动换行，使用横向滚动" : "开启自动换行"}
    className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11px] ${wrap ? "bg-[#2e436e] text-[#dfe1e5]" : "text-[#9da0a8] hover:bg-[#393b40]"}`}
    onClick={() => {
      enabled = !enabled;
      try { localStorage.setItem("git-hunk.code-wrap", String(enabled)); } catch { /* The in-memory preference still works. */ }
      listeners.forEach(listener => listener());
    }}><WrapText size={13} />换行</button>;
}
