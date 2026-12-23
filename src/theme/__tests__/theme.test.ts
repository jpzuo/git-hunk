// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyResolvedTheme,
  DEFAULT_THEME_PREFERENCE,
  parseThemePreference,
  readStoredThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  writeStoredThemePreference,
} from "../theme";

describe("主题偏好纯逻辑", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
  });

  it("默认深色，非法值回退深色", () => {
    expect(DEFAULT_THEME_PREFERENCE).toBe("dark");
    expect(parseThemePreference(null)).toBe("dark");
    expect(parseThemePreference("")).toBe("dark");
    expect(parseThemePreference("purple")).toBe("dark");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("system")).toBe("system");
  });

  it("跟随系统时才依赖系统深浅", () => {
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("读写本地持久化，存储异常时安全回退", () => {
    expect(readStoredThemePreference()).toBe("dark");
    writeStoredThemePreference("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(readStoredThemePreference()).toBe("light");

    localStorage.setItem(THEME_STORAGE_KEY, "not-a-theme");
    expect(readStoredThemePreference()).toBe("dark");

    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readStoredThemePreference()).toBe("dark");
    expect(() => writeStoredThemePreference("system")).not.toThrow();
    getItem.mockRestore();
    setItem.mockRestore();
  });

  it("把解析结果同步写入根节点属性与 color-scheme", () => {
    applyResolvedTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    applyResolvedTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });
});
