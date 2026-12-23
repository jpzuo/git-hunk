import { useEffect, useMemo, useState } from "react";
import { CodeLine } from "./CodeLine";
import { detectLanguage, highlightLines, type LineTokens } from "../highlighter";

function previewLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized) return [];
  const lines = normalized.split("\n");
  if (normalized.endsWith("\n")) lines.pop();
  return lines;
}

interface Props {
  text: string;
  path: string;
  wrap: boolean;
  /** Fold long hunks until the reader explicitly expands them. */
  maxLines?: number;
  /** Render 1-based line numbers beside the code. */
  startLine?: number;
  muted?: boolean;
  emptyLabel?: string;
  className?: string;
}

/**
 * Read-only code preview used inside conflict cards. Syntax highlighting runs in
 * the shared worker; until it arrives (or when unavailable) the same text renders
 * as plain monospace, so reading is never blocked by tokenization.
 */
export function ConflictCodeBlock({
  text,
  path,
  wrap,
  maxLines,
  startLine,
  muted = false,
  emptyLabel,
  className = "",
}: Props) {
  const normalized = useMemo(() => text.replace(/\r\n/g, "\n"), [text]);
  const lines = useMemo(() => previewLines(normalized), [normalized]);
  const source = useMemo(
    () => (normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized),
    [normalized],
  );
  const highlightKey = path + "\u0000" + source;
  const [highlight, setHighlight] = useState<{ key: string; tokens: LineTokens[] | null } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const tokens = highlight?.key === highlightKey ? highlight.tokens : null;

  useEffect(() => {
    setExpanded(false);
    if (!source) return;
    let active = true;
    const language = detectLanguage(path);
    if (!language) return;
    void highlightLines(source, language)
      .then((next) => {
        if (active) setHighlight({ key: highlightKey, tokens: next });
      })
      .catch(() => {
        if (active) setHighlight({ key: highlightKey, tokens: null });
      });
    return () => {
      active = false;
    };
  }, [source, path, highlightKey]);

  const lineHeight = 19;
  const long = maxLines !== undefined && lines.length > maxLines;
  const folded = long && !expanded;
  const empty = normalized.length === 0;

  return (
    <div className={"overflow-hidden " + className} data-conflict-code-block>
      {empty && emptyLabel ? (
        <div className="px-3 py-2.5 font-sans text-[11.5px] italic text-vsc-fg-dim">{emptyLabel}</div>
      ) : (
        <div
          className={"overflow-auto " + (wrap ? "overflow-x-hidden" : "")}
          style={folded && maxLines ? { maxHeight: maxLines * lineHeight + 14 } : undefined}
          tabIndex={0}
        >
          <div
            className={
              "min-w-full py-1.5 font-mono text-[12px] leading-[19px] " +
              (wrap ? "w-full" : "w-max") +
              (muted ? " text-vsc-fg-dim opacity-85" : "")
            }
            style={{ tabSize: 4 }}
          >
            {lines.map((line, index) => (
              <div key={index} className="flex min-h-[19px]">
                {startLine !== undefined && (
                  <span
                    aria-hidden="true"
                    className="w-10 shrink-0 select-none pr-3 text-right text-[10.5px] text-vsc-fg-dim"
                  >
                    {startLine + index}
                  </span>
                )}
                <span
                  className={
                    "min-w-0 flex-1 " +
                    (startLine !== undefined ? "pr-3" : "px-3 ") +
                    (wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre")
                  }
                >
                  {tokens?.[index] ? <CodeLine tokens={tokens[index]} fallback={line} /> : line || " "}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {long && (
        <button
          type="button"
          aria-expanded={expanded}
          className="block w-full border-t border-vsc-fg-bright/[0.06] bg-vsc-inset/70 px-3 py-1 text-left text-[10.5px] text-vsc-fg-dim transition-colors hover:bg-vsc-hover hover:text-vsc-fg"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起" : "展开全部（" + lines.length + " 行）"}
        </button>
      )}
    </div>
  );
}
