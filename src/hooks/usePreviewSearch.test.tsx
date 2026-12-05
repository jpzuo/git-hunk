// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import * as matching from "../utils/inFileSearch";
import { usePreviewSearch } from "./usePreviewSearch";

it("reuses query matches across navigation and only decorates the active line", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const spy = vi.spyOn(matching, "findMatchesInLine");
  const lines = Array.from({ length: 2000 }, () => "needle ".repeat(20));
  const dense = "needle ".repeat(320);
  lines[1] = dense;
  const options = { query: "needle", caseSensitive: false, wholeWord: false, useRegex: false };
  const container = document.createElement("div");
  const root = createRoot(container);
  let result!: ReturnType<typeof usePreviewSearch>;
  function Probe({ text = lines, current = 0, query = "needle", global = false }) {
    result = usePreviewSearch(text, { ...options, query }, global ? null : current, global ? { lineNumber: 2, column: 2101 } : null);
    return null;
  }
  try {
    await act(async () => { root.render(<Probe />); });
    expect(spy).toHaveBeenCalledTimes(lines.length);
    const occurrences = result.occurrences;
    const unaffected = result.highlightsForLine(10);
    const start = performance.now();
    for (let current = 1; current <= 10; current++) await act(async () => { root.render(<Probe current={current} />); });
    const navigationMs = performance.now() - start;
    expect(spy).toHaveBeenCalledTimes(lines.length);
    expect(result.occurrences).toBe(occurrences);
    expect(result.highlightsForLine(10)).toBe(unaffected);
    expect(result.highlightsForLine(1)?.filter(range => range.active)).toEqual([{ start: 70, end: 76, active: true }]);
    await act(async () => { root.render(<Probe global />); });
    expect(spy).toHaveBeenCalledTimes(lines.length);
    expect(result.highlightsForLine(2)?.filter(range => range.active)).toEqual([{ start: 2100, end: 2106, active: true }]);
    await act(async () => { root.render(<Probe query="absent" />); });
    expect(result.occurrences).toHaveLength(0);
    expect(spy).toHaveBeenCalledTimes(lines.length * 2);
    const changed = ["absent", ...lines.slice(1)];
    await act(async () => { root.render(<Probe query="absent" text={changed} />); });
    expect(result.occurrences).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(lines.length * 3);
    spy.mockRestore();
    const legacyStart = performance.now();
    for (let jump = 0; jump < 10; jump++) for (const line of lines) matching.findMatchesInLine(line, /needle/g);
    console.log(`PREVIEW_SAMPLE lines=${lines.length} jumps=10 legacy_replay_ms=${(performance.now() - legacyStart).toFixed(2)} cached_hook_navigation_ms=${navigationMs.toFixed(2)} legacy_line_matches=20000 cached_navigation_line_matches=0`);
  } finally {
    await act(async () => root.unmount());
    spy.mockRestore();
    vi.unstubAllGlobals();
  }
});
