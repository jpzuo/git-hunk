/** 单行代码渲染：把 Shiki 双主题 token 转成带颜色变量的 span，支持叠加词内查找高亮。 */

import React from "react";
import type { LineTokens } from "../highlighter";
import { SHIKI_TOKEN_CLASS, tokenHasColor, tokenReactStyle } from "../highlight/tokenStyle";

export interface CodeHighlightRange {
  start: number;
  end: number;
  active?: boolean;
}

interface Props {
  tokens: LineTokens | null;
  fallback: string;
  highlights?: CodeHighlightRange[];
}

function renderHighlightedSegment(
  text: string,
  segStart: number,
  highlights: CodeHighlightRange[] | undefined,
  style: React.CSSProperties | undefined,
  keyPrefix: string | number,
  tokenClass?: string,
): React.ReactNode {
  if (!highlights || highlights.length === 0) {
    return (
      <span key={keyPrefix} style={style} className={tokenClass}>
        {text}
      </span>
    );
  }

  const segEnd = segStart + text.length;
  const parts: React.ReactNode[] = [];
  let cursor = segStart;

  for (let idx = 0; idx < highlights.length; idx++) {
    const h = highlights[idx];
    if (h.end <= cursor) continue;
    if (h.start >= segEnd) break;

    const ovStart = Math.max(cursor, h.start);
    const ovEnd = Math.min(segEnd, h.end);

    if (ovStart > cursor) {
      parts.push(
        <span key={`${keyPrefix}-p-${idx}`} style={style} className={tokenClass}>
          {text.slice(cursor - segStart, ovStart - segStart)}
        </span>,
      );
    }

    if (ovEnd > ovStart) {
      parts.push(
        <span
          key={`${keyPrefix}-m-${idx}`}
          data-active-match={h.active ? "true" : undefined}
          style={style}
          className={[
            tokenClass,
            h.active
              ? "rounded-md bg-vsc-code-find-active-bg ring-1 ring-vsc-find-fg/70"
              : "rounded-md bg-vsc-code-find-bg",
          ].filter(Boolean).join(" ")}
        >
          {text.slice(ovStart - segStart, ovEnd - segStart)}
        </span>,
      );
    }

    cursor = ovEnd;
  }

  if (cursor < segEnd) {
    parts.push(
      <span key={`${keyPrefix}-t`} style={style} className={tokenClass}>
        {text.slice(cursor - segStart)}
      </span>,
    );
  }

  return <React.Fragment key={keyPrefix}>{parts}</React.Fragment>;
}

export const CodeLine = React.memo(function CodeLine({
  tokens,
  fallback,
  highlights,
}: Props) {
  if (!tokens) {
    const text = fallback || " ";
    if (!highlights || highlights.length === 0) {
      return <>{text}</>;
    }
    return <>{renderHighlightedSegment(text, 0, highlights, undefined, "plain")}</>;
  }

  if (tokens.length === 0) {
    return <> </>;
  }

  let cursor = 0;
  return (
    <>
      {tokens.map((t, i) => {
        const segStart = cursor;
        cursor += t.content.length;

        const style = tokenReactStyle(t) ?? undefined;
        const tokenClass = tokenHasColor(t) ? SHIKI_TOKEN_CLASS : undefined;

        if (!highlights || highlights.length === 0) {
          if (!style && !tokenClass) return <span key={i}>{t.content}</span>;
          return (
            <span key={i} style={style} className={tokenClass}>
              {t.content}
            </span>
          );
        }

        return renderHighlightedSegment(t.content, segStart, highlights, style, i, tokenClass);
      })}
    </>
  );
});
