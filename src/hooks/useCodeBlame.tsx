import { useSyncExternalStore } from "react";
import { GitCommitHorizontal } from "lucide-react";
import { IconButton } from "../components/IconButton";

const listeners = new Set<() => void>();
let enabled = true;
try { enabled = localStorage.getItem("git-hunk.code-blame") !== "false"; } catch { /* 默认开启 */ }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useCodeBlame() { return useSyncExternalStore(subscribe, () => enabled, () => true); }
export function CodeBlameButton() {
  const active = useCodeBlame();
  return <IconButton aria-label="显示行归属" aria-pressed={active}
    tooltip={active ? "关闭行归属" : "显示行归属"} variant={active ? "active" : "ghost"}
    icon={<GitCommitHorizontal size={13}/>} onClick={() => {
      enabled = !enabled;
      try { localStorage.setItem("git-hunk.code-blame", String(enabled)); } catch { /* 使用内存状态 */ }
      listeners.forEach(listener => listener());
    }} />;
}
