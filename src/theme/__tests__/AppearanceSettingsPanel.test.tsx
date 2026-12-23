// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppearanceSettingsPanel } from "../../components/AppearanceSettingsPanel";
import { resetThemeForTests } from "../themeStore";
import { THEME_STORAGE_KEY } from "../theme";

describe("系统设置 · 外观", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    resetThemeForTests();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    resetThemeForTests();
    localStorage.clear();
  });

  it("提供深色、亮色、跟随系统三个单选项，选择后立即生效并持久化", async () => {
    await act(async () => { root.render(<StrictMode><AppearanceSettingsPanel /></StrictMode>); });

    const radios = [...document.body.querySelectorAll<HTMLInputElement>('input[type="radio"][name="theme-preference"]')];
    expect(radios.map((radio) => radio.value)).toEqual(["dark", "light", "system"]);
    expect(radios.find((radio) => radio.value === "dark")?.checked).toBe(true);
    expect(document.body.textContent).toContain("深色");
    expect(document.body.textContent).toContain("亮色");
    expect(document.body.textContent).toContain("跟随系统");

    const light = radios.find((radio) => radio.value === "light")!;
    await act(async () => light.click());
    expect(light.checked).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(document.body.textContent).toContain("亮色 · 暖纸柔光");

    const system = radios.find((radio) => radio.value === "system")!;
    await act(async () => system.click());
    expect(system.checked).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("system");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.body.textContent).toContain("由系统外观决定");
  });
});
