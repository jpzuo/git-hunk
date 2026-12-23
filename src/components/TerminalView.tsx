import { useCallback, useEffect, useRef } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { TerminalRecord } from "../hooks/useTerminals";
import type { RepositoryApi } from "../api";
import { consumeTerminalOutput, type ConsumedOutput } from "../utils/terminalOutput";
import { readThemeColor } from "../theme/cssVars";
import { useResolvedTheme } from "../theme/themeStore";

/** xterm 只接受具体颜色：从当前主题的 CSS token 读取，缺省跟随编辑器与 ANSI 16 色。 */
function buildTerminalTheme(): ITheme {
  return {
    background: readThemeColor("editor"),
    foreground: readThemeColor("fg"),
    cursor: readThemeColor("fg"),
    cursorAccent: readThemeColor("editor"),
    selectionBackground: readThemeColor("selection-strong"),
    selectionInactiveBackground: readThemeColor("active-inactive"),
    black: readThemeColor("ansi-black"),
    red: readThemeColor("ansi-red"),
    green: readThemeColor("ansi-green"),
    yellow: readThemeColor("ansi-yellow"),
    blue: readThemeColor("ansi-blue"),
    magenta: readThemeColor("ansi-magenta"),
    cyan: readThemeColor("ansi-cyan"),
    white: readThemeColor("ansi-white"),
    brightBlack: readThemeColor("ansi-bright-black"),
    brightRed: readThemeColor("ansi-bright-red"),
    brightGreen: readThemeColor("ansi-bright-green"),
    brightYellow: readThemeColor("ansi-bright-yellow"),
    brightBlue: readThemeColor("ansi-bright-blue"),
    brightMagenta: readThemeColor("ansi-bright-magenta"),
    brightCyan: readThemeColor("ansi-bright-cyan"),
    brightWhite: readThemeColor("ansi-bright-white"),
  };
}

interface Props {
  terminal: TerminalRecord;
  active: boolean;
  api: RepositoryApi;
  /** 复制成功后通知外层（App 会在右下角弹出提示）。 */
  onCopied?: () => void;
}

export function TerminalView({ terminal, active, api, onCopied }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const consumedRef = useRef<ConsumedOutput | null>(null);
  const writeQueue = useRef(Promise.resolve());
  const resolvedTheme = useResolvedTheme();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      cursorBlink: true,
      convertEol: false,
      fontFamily: "Consolas, 'Cascadia Mono', 'Courier New', monospace",
      fontSize: 13,
      scrollback: 5000,
      theme: buildTerminalTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    xtermRef.current = term;
    let lastSize = "";

    const resize = () => {
      if (!active || host.clientWidth === 0 || host.clientHeight === 0) return;
      try {
        fit.fit();
        const size = term.cols + "x" + term.rows;
        if (size !== lastSize) {
          lastSize = size;
          void api.resizeTerminal(terminal.terminal_id, term.cols, term.rows).catch(() => {});
        }
      } catch { /* The panel can be between layout passes. */ }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    const dataSubscription = term.onData((data) => {
      writeQueue.current = writeQueue.current
        .then(() => api.writeTerminal(terminal.terminal_id, data))
        .catch(() => {});
    });
    resize();
    consumedRef.current = consumeTerminalOutput(terminal, null, text => term.write(text), () => {});

    return () => {
      observer.disconnect();
      dataSubscription.dispose();
      term.dispose();
      xtermRef.current = null;
      consumedRef.current = null;
    };
    // The record captured here only seeds the initial scrollback; later output
    // arrives through the outputVersion effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, api, terminal.terminal_id]);

  useEffect(() => {
    const term = xtermRef.current;
    if (!term) return;
    // 只替换调色板并触发 xterm 重绘；保留已有 scrollback、PTY 与事件订阅。
    void resolvedTheme;
    term.options.theme = buildTerminalTheme();
  }, [resolvedTheme]);

  useEffect(() => {
    const term = xtermRef.current;
    const consumed = consumedRef.current;
    if (!term || !consumed) return;
    consumedRef.current = consumeTerminalOutput(terminal, consumed, text => term.write(text), () => term.reset());
  }, [terminal.outputVersion]);

  useEffect(() => {
    if (!active) return;
    requestAnimationFrame(() => {
      const term = xtermRef.current;
      if (!term || !hostRef.current?.clientWidth) return;
      try { term.refresh(0, term.rows - 1); term.focus(); } catch { /* Ignore hidden layout. */ }
    });
  }, [active]);

  // 右击直接复制当前选区并清除选中；成功后由外层在右下角提示。
  const handleContextMenu = useCallback((event: React.MouseEvent) => {
    const term = xtermRef.current;
    if (!term) return;
    event.preventDefault();
    const text = term.getSelection();
    if (!text) return;
    void navigator.clipboard.writeText(text)
      .then(() => {
        term.clearSelection();
        term.focus();
        onCopied?.();
      })
      .catch(() => {});
  }, [onCopied]);

  return (
    <div className={active ? "relative h-full min-h-0 w-full" : "hidden"} onContextMenu={handleContextMenu}>
      <div ref={hostRef} className="h-full w-full px-1 py-1" />
      {terminal.status === "exited" && (
        <div className="absolute bottom-2 right-3 rounded-full bg-vsc-elevated px-2.5 py-1 text-[11px] text-vsc-fg-muted">
          Shell 已退出（状态码: {terminal.exit_code ?? "未知"}）
        </div>
      )}
    </div>
  );
}
