// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getThemeState,
  initTheme,
  resetThemeForTests,
  setThemePreference,
} from "../themeStore";
import { THEME_STORAGE_KEY } from "../theme";

function installMatchMedia(initialDark: boolean) {
  let matches = initialDark;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const query = {
    get matches() { return matches; },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    addListener: (listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeListener: (listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    dispatchEvent: () => true,
  };
  const matchMedia = vi.fn(() => query);
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: matchMedia });
  return {
    matchMedia,
    change(nextDark: boolean) {
      matches = nextDark;
      for (const listener of [...listeners]) listener({ matches: nextDark } as MediaQueryListEvent);
    },
  };
}

describe("主题 store", () => {
  beforeEach(() => {
    resetThemeForTests();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
  });
  afterEach(() => {
    resetThemeForTests();
    localStorage.clear();
  });

  it("初始化读取持久化亮色并同步根节点", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    initTheme();
    expect(getThemeState()).toEqual({ preference: "light", resolved: "light" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("切换即生效、持久化，并忽略显式模式的系统变化", () => {
    const media = installMatchMedia(true);
    initTheme();
    expect(getThemeState().resolved).toBe("dark");

    setThemePreference("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(getThemeState().resolved).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    media.change(false);
    media.change(true);
    expect(getThemeState()).toEqual({ preference: "light", resolved: "light" });
  });

  it("跟随系统时实时响应系统深浅切换", () => {
    const media = installMatchMedia(false);
    localStorage.setItem(THEME_STORAGE_KEY, "system");
    initTheme();
    expect(getThemeState()).toEqual({ preference: "system", resolved: "light" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    media.change(true);
    expect(getThemeState()).toEqual({ preference: "system", resolved: "dark" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");

    media.change(false);
    expect(getThemeState()).toEqual({ preference: "system", resolved: "light" });
  });

  it("localStorage 不可用时仍能在内存中切换", () => {
    installMatchMedia(true);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    setThemePreference("light");
    setItem.mockRestore();
    expect(getThemeState()).toEqual({ preference: "light", resolved: "light" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});
