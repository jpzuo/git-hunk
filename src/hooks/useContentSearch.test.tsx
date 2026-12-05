// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RepositoryApi } from "../api";
import type { ContentSearchFile, ContentSearchProgress } from "../types";
import { useContentSearch } from "./useContentSearch";

it("coalesces metadata and immediately adopts the last page after completion without stale timers", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let notify!: (event: ContentSearchProgress) => void;
  let held: Promise<void> | null = null;
  let release!: () => void;
  let count = 1, version = 1;
  const api = {
    isCurrent: () => true,
    startContentSearch: vi.fn(async (_options: unknown, callback: (event: ContentSearchProgress) => void) => { notify = callback; return "1"; }),
    contentSearchFiles: vi.fn(async (_id: string, offset: number, _limit: number, since: number) => {
      if (held) await held;
      if (offset > 0 || since >= version) return [];
      return [{ id: 0, path: "file.txt", name: "file.txt", is_markdown: false, is_image: false, record_count: count, match_count: count }] as ContentSearchFile[];
    }),
    releaseContentSearch: vi.fn(async () => {}),
  } as unknown as RepositoryApi;
  let result!: ReturnType<typeof useContentSearch>;
  let arrays = 0;
  let previous: ContentSearchFile[] | undefined;
  function Probe() {
    result = useContentSearch(api);
    if (result.files !== previous) { previous = result.files; arrays++; }
    return null;
  }
  const emit = async (state: ContentSearchProgress["state"] = "running") => act(async () => notify({ search_id: "1", version, state, searched_files: 1, total_files: count > 0 ? 1 : 0, total_matches: count, skipped_binary: 0, skipped_encoding: 0, failed_files: 0, error: null }));
  try {
    await act(async () => { root.render(<Probe />); });
    await act(async () => { await result.start({ query: "needle" }); });
    await emit();
    expect(result.files[0].record_count).toBe(1);
    const before = arrays;
    for (let i = 0; i < 4; i++) {
      count++; version++;
      await emit();
      await act(async () => { vi.advanceTimersByTime(50); });
    }
    expect(arrays - before).toBe(1);
    expect(result.files[0].record_count).toBe(5);
    held = new Promise<void>(resolve => { release = resolve; });
    count = 6; version++;
    await emit();
    count = 7; version++;
    await emit("completed");
    expect(result.progress?.state).toBe("completed");
    await act(async () => { held = null; release(); });
    expect(result.files[0].record_count).toBe(7);
    // Replacement invalidates pending publication before its timeout fires.
    await act(async () => { await result.start({ query: "next" }); });
    version++; count = 1; await emit();
    version++; count = 2; await emit();
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => result.clear());
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(result.files).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers(); vi.unstubAllGlobals();
  }
});
