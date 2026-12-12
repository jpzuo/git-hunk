import { useSyncExternalStore } from "react";
import { WrapText } from "lucide-react";
import { IconButton } from "../components/IconButton";

const listeners = new Set<() => void>();
let enabled = true;
try { enabled = localStorage.getItem("git-hunk.code-wrap") !== "false"; } catch { /* Use the default when storage is unavailable. */ }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useCodeWrap() {
  return useSyncExternalStore(subscribe, () => enabled, () => true);
}
export function CodeWrapButton() {
  const wrap = useCodeWrap();
  return <IconButton aria-label="自动换行" aria-pressed={wrap}
    tooltip={wrap ? "关闭自动换行，使用横向滚动" : "开启自动换行"}
    variant={wrap ? "active" : "ghost"}
    icon={<WrapText size={13} />}
    onClick={() => {
      enabled = !enabled;
      try { localStorage.setItem("git-hunk.code-wrap", String(enabled)); } catch { /* The in-memory preference still works. */ }
      listeners.forEach(listener => listener());
    }} />;
}
