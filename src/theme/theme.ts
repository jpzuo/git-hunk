/**
 * 外观主题的纯函数与持久化约定。
 *
 * 不依赖 React / Tauri，便于启动脚本、store 和单元测试共用同一套语义。
 */

export const THEME_STORAGE_KEY = "git-hunk.theme";
export const DEFAULT_THEME_PREFERENCE = "dark" as const;
export const THEME_PREFERENCES = ["dark", "light", "system"] as const;

export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = "dark" | "light";

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "dark" || value === "light" || value === "system";
}

/** 缺失或非法偏好一律回退深色，保持升级前的默认外观。 */
export function parseThemePreference(value: string | null | undefined): ThemePreference {
  return isThemePreference(value) ? value : DEFAULT_THEME_PREFERENCE;
}

export function resolveTheme(
  preference: ThemePreference,
  prefersDark: boolean,
): ResolvedTheme {
  if (preference === "system") return prefersDark ? "dark" : "light";
  return preference;
}

/** matchMedia 不可用时跟随深色，与默认偏好保持一致。 */
export function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return true;
  }
}

export function readStoredThemePreference(): ThemePreference {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_THEME_PREFERENCE;
    return parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
}

export function writeStoredThemePreference(preference: ThemePreference): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(THEME_STORAGE_KEY, preference);
    }
  } catch {
    /* localStorage 不可用时保留内存状态，不影响本次会话切换。 */
  }
}

export function applyResolvedTheme(
  theme: ResolvedTheme,
  root: HTMLElement | null = typeof document === "undefined"
    ? null
    : document.documentElement,
): void {
  if (!root) return;
  root.setAttribute("data-theme", theme);
  root.style.colorScheme = theme;
}

/** 持久化偏好的当前解析结果（启动脚本的运行时对应物）。 */
export function readInitialResolvedTheme(): ResolvedTheme {
  return resolveTheme(readStoredThemePreference(), systemPrefersDark());
}
