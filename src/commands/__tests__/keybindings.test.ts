import { describe, expect, it } from "vitest";
import { buildKeybindingHints, formatAccelerator, matchesAccelerator } from "../keybindings";

function event(key: string, overrides: Partial<KeyboardEventInit> = {}) {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  } as KeyboardEvent;
}

describe("accelerator matching", () => {
  it("maps ctrl+shift+p and case-insensitive keys", () => {
    expect(matchesAccelerator(event("P", { ctrlKey: true, shiftKey: true }), "ctrl+shift+p")).toBe(true);
    expect(matchesAccelerator(event("p", { ctrlKey: true, shiftKey: true }), "ctrl+shift+p")).toBe(true);
    expect(matchesAccelerator(event("p", { ctrlKey: true }), "ctrl+shift+p")).toBe(false);
    expect(matchesAccelerator(event("p", { shiftKey: true }), "ctrl+shift+p")).toBe(false);
  });

  it("treats = and + as the same accelerator, and - as -", () => {
    expect(matchesAccelerator(event("=", { ctrlKey: true }), "ctrl+=")).toBe(true);
    expect(matchesAccelerator(event("+", { ctrlKey: true }), "ctrl+=")).toBe(true);
    expect(matchesAccelerator(event("-", { ctrlKey: true }), "ctrl+-")).toBe(true);
    expect(matchesAccelerator(event("-", { ctrlKey: true }), "ctrl+=")).toBe(false);
  });

  it("accepts meta as a control modifier", () => {
    expect(matchesAccelerator(event("b", { metaKey: true }), "ctrl+b")).toBe(true);
  });

  it("formats accelerators for display", () => {
    expect(formatAccelerator("ctrl+shift+p")).toBe("Ctrl+Shift+P");
    expect(formatAccelerator("ctrl+=")).toBe("Ctrl+=");
    expect(formatAccelerator("ctrl+shift+tab")).toBe("Ctrl+Shift+Tab");
  });
});

describe("hint backfill", () => {
  it("backfills every registered command's hint from the table", () => {
    const hints = buildKeybindingHints();
    expect(hints.get("git.checkout")).toBe("Ctrl+B");
    expect(hints.get("git.revealInSideBar")).toBe("Ctrl+Shift+G");
    expect(hints.get("view.zoomReset")).toBe("Ctrl+0");
  });

  it("keeps a single accelerator per command", () => {
    const hints = buildKeybindingHints();
    for (const value of hints.values()) {
      const hasMultiple = value.includes(" / ");
      // 本表只写单条加速键，避免同一命令有歧义。
      expect(hasMultiple).toBe(false);
    }
  });
});
