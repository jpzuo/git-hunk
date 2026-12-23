import { useSyncExternalStore } from "react";
import {
  applyResolvedTheme,
  isThemePreference,
  parseThemePreference,
  readStoredThemePreference,
  resolveTheme,
  systemPrefersDark,
  THEME_STORAGE_KEY,
  writeStoredThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from "./theme";

export interface ThemeState {
  preference: ThemePreference;
  resolved: ResolvedTheme;
}

const listeners = new Set<() => void>();
let state: ThemeState = { preference: "dark", resolved: "dark" };
let initialized = false;
let mediaQuery: MediaQueryList | null = null;
let storageBound = false;

function notify(): void {
  for (const listener of listeners) listener();
}

function prefersDark(): boolean {
  try {
    return mediaQuery ? mediaQuery.matches : systemPrefersDark();
  } catch {
    return true;
  }
}

function applyPreference(preference: ThemePreference): void {
  const resolved = resolveTheme(preference, prefersDark());
  state = { preference, resolved };
  applyResolvedTheme(resolved);
}

function onSystemThemeChange(): void {
  if (state.preference !== "system") return;
  const next = resolveTheme("system", prefersDark());
  if (next === state.resolved) return;
  state = { ...state, resolved: next };
  applyResolvedTheme(next);
  notify();
}

function bindSystemListener(): void {
  if (mediaQuery || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  try {
    mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", onSystemThemeChange);
    } else if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(onSystemThemeChange);
    }
  } catch {
    mediaQuery = null;
  }
}

function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
  const preference = parseThemePreference(event.newValue);
  applyPreference(preference);
  notify();
}

/** 幂等初始化：应用持久化偏好，并准备跟随系统主题。 */
export function initTheme(): void {
  if (initialized) return;
  initialized = true;
  bindSystemListener();
  applyPreference(readStoredThemePreference());
  if (typeof window !== "undefined" && !storageBound) {
    storageBound = true;
    window.addEventListener("storage", onStorage);
  }
}

export function setThemePreference(next: ThemePreference): void {
  initTheme();
  if (!isThemePreference(next)) return;
  writeStoredThemePreference(next);
  applyPreference(next);
  notify();
}

function subscribe(listener: () => void): () => void {
  initTheme();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ThemeState {
  return state;
}

export function getThemeState(): ThemeState {
  initTheme();
  return state;
}

/** 组件读取当前外观偏好与解析结果；JS 消费者用 resolved 重算或重绘。 */
export function useTheme(): ThemeState & { setPreference: (next: ThemePreference) => void } {
  initTheme();
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { ...snapshot, setPreference: setThemePreference };
}

export function useResolvedTheme(): ResolvedTheme {
  return useTheme().resolved;
}

/** 测试隔离：移除系统/跨窗口监听，恢复默认状态。 */
export function resetThemeForTests(): void {
  if (mediaQuery) {
    if (typeof mediaQuery.removeEventListener === "function") {
      mediaQuery.removeEventListener("change", onSystemThemeChange);
    } else if (typeof mediaQuery.removeListener === "function") {
      mediaQuery.removeListener(onSystemThemeChange);
    }
  }
  mediaQuery = null;
  if (typeof window !== "undefined" && storageBound) {
    window.removeEventListener("storage", onStorage);
  }
  storageBound = false;
  initialized = false;
  state = { preference: "dark", resolved: "dark" };
  listeners.clear();
}
