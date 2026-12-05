import { useCallback, useMemo } from "react";
import type { CodeHighlightRange } from "../components/CodeLine";
import { compileFindRegex, findMatchesInLine, type FindQueryOptions } from "../utils/inFileSearch";

type Occurrence = { lineNumber: number; start: number; end: number };
type Target = { lineNumber: number; column?: number };

/** Query matching is independent of navigation; only the active line is decorated. */
export function usePreviewSearch(lines: string[], spec: FindQueryOptions | null, activeIndex: number | null, target: Target | null) {
  const query = spec?.query ?? "";
  const caseSensitive = spec?.caseSensitive ?? false;
  const wholeWord = spec?.wholeWord ?? false;
  const useRegex = spec?.useRegex ?? false;
  const { regex, error } = useMemo(() => compileFindRegex({ query, caseSensitive, wholeWord, useRegex }), [query, caseSensitive, wholeWord, useRegex]);
  const index = useMemo(() => {
    const occurrences: Occurrence[] = [];
    const highlights = new Map<number, CodeHighlightRange[]>();
    if (regex) {
      for (let line = 0; line < lines.length; line++) {
        const spans = findMatchesInLine(lines[line], regex);
        if (spans.length === 0) continue;
        highlights.set(line + 1, spans);
        for (const span of spans) occurrences.push({ lineNumber: line + 1, ...span });
      }
    }
    return { occurrences, highlights };
  }, [lines, regex]);

  const occurrence = activeIndex === null ? null : index.occurrences[activeIndex];
  const lineNumber = occurrence?.lineNumber ?? target?.lineNumber;
  const start = occurrence?.start ?? (target?.column === undefined ? undefined : target.column - 1);
  const activeHighlights = useMemo(() => {
    if (lineNumber === undefined) return undefined;
    const base = index.highlights.get(lineNumber) ?? [];
    let ranges = base;
    // A global-search target may lie beyond the normal dense-line highlight budget.
    // Look up that position directly instead of matching the rest of the file again.
    if (regex && start !== undefined && !base.some(range => range.start === start)) {
      regex.lastIndex = start;
      const match = regex.exec(lines[lineNumber - 1] ?? "");
      if (match && match.index === start && match[0].length > 0) {
        ranges = [...base, { start, end: start + match[0].length }];
      }
    }
    return ranges.map((range, i) => ({ ...range, active: start === undefined ? i === 0 : range.start === start }));
  }, [index, lineNumber, start, regex, lines]);
  const highlightsForLine = useCallback((line: number) => line === lineNumber ? activeHighlights : index.highlights.get(line), [index, lineNumber, activeHighlights]);
  return { occurrences: index.occurrences, highlightsForLine, error };
}
