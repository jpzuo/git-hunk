import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useTheme } from "../theme/themeStore";
import type { ThemePreference } from "../theme/theme";

interface ThemeOption {
  value: ThemePreference;
  label: string;
  description: string;
  icon: LucideIcon;
}

const THEME_OPTIONS: readonly ThemeOption[] = [
  {
    value: "dark",
    label: "深色",
    description: "沿用石墨柔光主题，适合暗光环境。",
    icon: Moon,
  },
  {
    value: "light",
    label: "亮色",
    description: "暖燕麦纸底、深暖墨文字与低饱和鼠尾草绿，柔和不刺眼。",
    icon: Sun,
  },
  {
    value: "system",
    label: "跟随系统",
    description: "随操作系统的深浅外观自动切换。",
    icon: Monitor,
  },
];

export function AppearanceSettingsPanel() {
  const { preference, resolved, setPreference } = useTheme();

  return (
    <section aria-labelledby="appearance-settings-title" className="mx-auto flex w-full max-w-[680px] flex-col">
      <header className="mb-3">
        <h3 id="appearance-settings-title" className="m-0 text-[13px] font-semibold text-vsc-fg-bright">外观</h3>
        <p className="mb-0 mt-1 max-w-[620px] text-[11px] leading-relaxed text-vsc-fg-muted">
          选择界面配色。亮色主题使用暖纸色和高可读性的暖墨文字，不使用纯白背景或纯黑正文。
        </p>
      </header>

      <div role="radiogroup" aria-labelledby="appearance-settings-title" className="flex flex-col gap-2.5">
        {THEME_OPTIONS.map(({ value, label, description, icon: Icon }) => {
          const checked = preference === value;
          return (
            <label
              key={value}
              className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-3 transition-colors ${
                checked
                  ? "border-vsc-accent bg-vsc-accent-soft"
                  : "border-vsc-border bg-vsc-panel hover:bg-vsc-hover"
              }`}
            >
              <input
                type="radio"
                name="theme-preference"
                value={value}
                checked={checked}
                onChange={() => setPreference(value)}
                className="h-4 w-4 shrink-0 cursor-pointer accent-vsc-accent"
              />
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                  checked ? "bg-vsc-accent text-vsc-fg-on-accent" : "bg-vsc-inset text-vsc-fg-muted"
                }`}
              >
                <Icon size={17} strokeWidth={1.8} />
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block text-[12.5px] font-medium ${checked ? "text-vsc-fg-bright" : "text-vsc-fg"}`}>
                  {label}
                </span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-vsc-fg-muted">{description}</span>
              </span>
              <span className={`theme-preview theme-preview-${value}`} aria-hidden="true">
                <i />
                <b />
              </span>
            </label>
          );
        })}
      </div>

      <p role="status" className="mb-0 mt-3 rounded-lg border border-vsc-border bg-vsc-panel px-3 py-2 text-[11px] leading-relaxed text-vsc-fg-muted">
        当前显示：
        <strong className="font-medium text-vsc-fg">{resolved === "light" ? "亮色 · 暖纸柔光" : "深色 · 石墨柔光"}</strong>
        {preference === "system" ? "（由系统外观决定）" : ""}
      </p>
    </section>
  );
}
