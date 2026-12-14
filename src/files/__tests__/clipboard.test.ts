import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearFileClipboard,
  clipboardSources,
  getFileClipboard,
  setFileClipboard,
  subscribeFileClipboard,
} from "../clipboard";

beforeEach(() => {
  clearFileClipboard();
});

describe("explorer clipboard", () => {
  it("stores copied and cut paths without duplicates", () => {
    expect(getFileClipboard()).toBeNull();
    setFileClipboard("copy", ["a.txt", "b.txt", "a.txt"]);
    expect(getFileClipboard()).toEqual({ mode: "copy", paths: ["a.txt", "b.txt"] });
    setFileClipboard("cut", ["dir/file.ts"]);
    expect(getFileClipboard()?.mode).toBe("cut");
  });

  it("ignores empty sets and notifies subscribers", () => {
    const listener = vi.fn();
    const stop = subscribeFileClipboard(listener);
    setFileClipboard("copy", []);
    expect(getFileClipboard()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    setFileClipboard("copy", ["a.txt"]);
    expect(listener).toHaveBeenCalledTimes(1);
    clearFileClipboard();
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    clearFileClipboard();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("converts clipboard paths to backend source tokens", () => {
    expect(clipboardSources(null)).toEqual([]);
    setFileClipboard("cut", ["a/b.ts"]);
    expect(clipboardSources(getFileClipboard())).toEqual(["rel:a/b.ts"]);
  });
});
