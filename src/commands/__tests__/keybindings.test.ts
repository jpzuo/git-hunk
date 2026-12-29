import { describe, expect, it } from "vitest";
import { buildKeybindingHints, formatAccelerator, keybindings, matchesAccelerator } from "../keybindings";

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
  it("maps ctrl+shift+e and case-insensitive keys", () => {
    expect(matchesAccelerator(event("E", { ctrlKey: true, shiftKey: true }), "ctrl+shift+e")).toBe(true);
    expect(matchesAccelerator(event("e", { ctrlKey: true, shiftKey: true }), "ctrl+shift+e")).toBe(true);
    expect(matchesAccelerator(event("e", { ctrlKey: true }), "ctrl+shift+e")).toBe(false);
    expect(matchesAccelerator(event("e", { shiftKey: true }), "ctrl+shift+e")).toBe(false);
  });

  it("binds explorer.search to Ctrl+Shift+E and no longer matches Ctrl+Shift+P", () => {
    const explorerSearch = keybindings.find((binding) => binding.id === "explorer.search");
    expect(explorerSearch).toMatchObject({ keys: ["ctrl+shift+e"] });
    expect(explorerSearch?.handledBy).toBeUndefined();
    expect(matchesAccelerator(event("E", { ctrlKey: true, shiftKey: true }), explorerSearch!.keys[0])).toBe(true);

    const ctrlShiftP = event("P", { ctrlKey: true, shiftKey: true });
    const cmdShiftP = event("P", { metaKey: true, shiftKey: true });
    expect(keybindings.filter((binding) => binding.keys.some((key) => matchesAccelerator(ctrlShiftP, key)))).toEqual([]);
    expect(keybindings.filter((binding) => binding.keys.some((key) => matchesAccelerator(cmdShiftP, key)))).toEqual([]);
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
    expect(formatAccelerator("ctrl+shift+e")).toBe("Ctrl+Shift+E");
    expect(formatAccelerator("CTRL+SHIFT+E")).toBe("Ctrl+Shift+E");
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
    expect(hints.get("explorer.search")).toBe("Ctrl+Shift+E");
    expect([...hints.values()]).not.toContain("Ctrl+Shift+P");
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
