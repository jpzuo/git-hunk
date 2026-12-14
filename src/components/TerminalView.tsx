import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { TerminalRecord } from "../hooks/useTerminals";
import type { RepositoryApi } from "../api";

interface Props {
  terminal: TerminalRecord;
  active: boolean;
  api: RepositoryApi;
}

export function TerminalView({ terminal, active, api }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const outputRef = useRef("");
  const writeQueue = useRef(Promise.resolve());

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      cursorBlink: true,
      convertEol: false,
      fontFamily: "Consolas, 'Cascadia Mono', 'Courier New', monospace",
      fontSize: 13,
      scrollback: 5000,
      theme: { background: "#1f1f1f", foreground: "#cccccc", cursor: "#cccccc", selectionBackground: "#264f78" },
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
    if (terminal.output) {
      term.write(terminal.output);
      outputRef.current = terminal.output;
    }

    return () => {
      observer.disconnect();
      dataSubscription.dispose();
      term.dispose();
      xtermRef.current = null;
      outputRef.current = "";
    };
  }, [active, api, terminal.terminal_id]);

  useEffect(() => {
    const term = xtermRef.current;
    if (!term) return;
    if (terminal.output.startsWith(outputRef.current)) {
      const delta = terminal.output.slice(outputRef.current.length);
      if (delta) term.write(delta);
    } else {
      term.reset();
      term.write(terminal.output);
    }
    outputRef.current = terminal.output;
  }, [terminal.output]);

  useEffect(() => {
    if (!active) return;
    requestAnimationFrame(() => {
      const term = xtermRef.current;
      if (!term || !hostRef.current?.clientWidth) return;
      try { term.refresh(0, term.rows - 1); term.focus(); } catch { /* Ignore hidden layout. */ }
    });
  }, [active]);

  return (
    <div className={active ? "h-full min-h-0 w-full" : "hidden"}>
      <div ref={hostRef} className="h-full w-full px-1 py-1" />
      {terminal.status === "exited" && (
        <div className="absolute bottom-2 right-3 rounded bg-[#252526] px-2 py-1 text-[11px] text-[#9d9d9d]">
          Shell 已退出（状态码: {terminal.exit_code ?? "未知"}）
        </div>
      )}
    </div>
  );
}
