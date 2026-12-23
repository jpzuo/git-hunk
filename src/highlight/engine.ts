/**
 * 语法高亮：基于 Shiki 的按行 token 化。
 *
 * 为什么用 Shiki：
 * - 用 TextMate 语法（VS Code 同款），语言覆盖与着色准确度都是业界最好
 * - `codeToTokens` 一次输出双主题 token（`--shiki-light` / `--shiki-dark`），
 *   正好匹配我们左右对齐的行结构；主题切换只改 CSS 变量，无需重新分词
 *
 * 为什么用 JavaScript 正则引擎而不是 Oniguruma(WASM)：
 * - 免去 WASM 资源加载，Tauri 打包更简单
 * - 对本项目的常见语言足够，性能也可接受
 *
 * 性能策略：
 * - highlighter 单例，语言按需懒加载（只有真正遇到该语言才加载语法）
 * - 按「文件内容」缓存 token 结果，切换文件时不会重复解析同一份内容
 * - 超过阈值的大文件直接降级为纯文本，避免卡死 UI
 */

import { MAX_HIGHLIGHT_CHARS } from "./languages";
import { WeightedLru } from "../utils/weightedLru";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

/** 深色主题：VS Code Dark+（与 VS Code 的 dark_plus 主题同源）。 */
const DARK_THEME = "dark-plus";
/** 亮色主题：Gruvbox Light Soft，颜色经下面的暖纸柔色替换。 */
const LIGHT_THEME = "gruvbox-light-soft";

/**
 * Gruvbox Light Soft → 暖纸柔光色板的颜色替换。
 *
 * Shiki 用 `color.toLowerCase()` 查表，所以键必须小写（主题数据里的颜色在
 * 运行时会被规范成大写）。这里覆盖了 gruvbox-light-soft 的全部 tokenColors
 * 颜色，保证不会漏掉高饱和的 Gruvbox 原色。主题自带的 editor.background
 * 不参与渲染（`defaultColor:false` 且本模块不读取 Shiki 的 bg），亮色代码
 * 底色由页面编辑器的 `--color-vsc-editor` 提供。
 */
const LIGHT_COLOR_REPLACEMENTS: Record<string, string> = {
  "#3c3836": "#39322a",
  "#928374": "#6c6053",
  "#9d0006": "#9b4638",
  "#af3a03": "#9b4638",
  "#79740e": "#52622d",
  "#b57614": "#8a5328",
  "#427b58": "#356652",
  "#076678": "#356a70",
  "#8f3f71": "#6a5582",
  "#689d6a": "#356f48",
  "#d65d0e": "#9b4638",
  "#cc241d": "#9b4638",
  "#d79921": "#8a5328",
  "#458588": "#356a70",
  "#504945": "#6b6052",
  "#665c54": "#6b6052",
  "#7c6f64": "#6b6052",
  "#b16286": "#8b5a6e",
  "#98971a": "#52622d",
};

/** 单个文件超过此字符数则不做高亮（降级为纯文本渲染，保护主线程响应度）。
 * 80,000 字符约合 2,000~2,500 行，超过此规模走纯文本极速渲染。 */

/** 一个 token：文本 + 双主题颜色 + 共用字体样式。 */
export interface Token {
  content: string;
  /** 亮色主题（暖纸柔光）下的颜色。 */
  lightColor?: string;
  /** 深色主题（dark-plus）下的颜色。 */
  darkColor?: string;
  /** 旧版单主题字段，仅兼容历史调用方与测试；新 token 不再写入。 */
  color?: string;
  fontStyle?: number;
}

/** 按行组织的 token 结果；null 表示该行无需特殊着色。 */
export type LineTokens = Token[];

/**
 * 扩展名 → Shiki 语言 id。
 *
 * 只映射常用语言；未命中的扩展名会返回 undefined，此时走纯文本渲染。
 * 值必须与 Shiki 的 BundledLanguage 一致。
 */
// ---------------------------------------------------------------------------
// highlighter 单例
// ---------------------------------------------------------------------------

let highlighterPromise: Promise<HighlighterCore> | null = null;
/** 已加载语法的语言集合，避免重复 loadLanguage。 */
const loadedLangs = new Set<string>();

/**
 * 懒加载 highlighter。
 *
 * 首次调用会初始化 Shiki 核心并加载主题；语言在 `highlightLines` 里按需加载。
 * 初始化失败时返回 null，调用方降级为纯文本（不影响 diff 基本可用性）。
 */
async function getHighlighter(): Promise<HighlighterCore | null> {
  if (highlighterPromise) {
    try {
      return await highlighterPromise;
    } catch {
      return null;
    }
  }

  highlighterPromise = (async () => {
    const hl = await createHighlighterCore({
      themes: [
        import("shiki/themes/dark-plus.mjs"),
        import("shiki/themes/gruvbox-light-soft.mjs"),
      ],
      langs: [],
      engine: createJavaScriptRegexEngine(),
    });
    return hl;
  })();

  try {
    return await highlighterPromise;
  } catch {
    return null;
  }
}

/**
 * 语言 id → 加载函数的静态映射。
 *
 * 为什么不用 `import(\`shiki/langs/${lang}.mjs\`)` 这种动态模板：
 * Vite 在构建时无法静态分析它，会给出 import-analysis 警告，且生产构建可能
 * 无法正确打包这些模块。用显式映射表，Vite 能静态解析、按需切分 chunk。
 *
 * 只收录上面 EXT_TO_LANG / FILENAME_TO_LANG 里用到的语言，避免打包无关语法。
 */
const LANG_LOADERS: Record<string, () => Promise<unknown>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sass: () => import("shiki/langs/sass.mjs"),
  less: () => import("shiki/langs/less.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  scala: () => import("shiki/langs/scala.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  perl: () => import("shiki/langs/perl.mjs"),
  r: () => import("shiki/langs/r.mjs"),
  dart: () => import("shiki/langs/dart.mjs"),
  elixir: () => import("shiki/langs/elixir.mjs"),
  erlang: () => import("shiki/langs/erlang.mjs"),
  haskell: () => import("shiki/langs/haskell.mjs"),
  clojure: () => import("shiki/langs/clojure.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  bat: () => import("shiki/langs/bat.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  proto: () => import("shiki/langs/proto.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  rst: () => import("shiki/langs/rst.mjs"),
  latex: () => import("shiki/langs/latex.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  make: () => import("shiki/langs/make.mjs"),
  cmake: () => import("shiki/langs/cmake.mjs"),
  groovy: () => import("shiki/langs/groovy.mjs"),
  terraform: () => import("shiki/langs/terraform.mjs"),
  hcl: () => import("shiki/langs/hcl.mjs"),
  nix: () => import("shiki/langs/nix.mjs"),
  zig: () => import("shiki/langs/zig.mjs"),
  nim: () => import("shiki/langs/nim.mjs"),
  viml: () => import("shiki/langs/viml.mjs"),
  dotenv: () => import("shiki/langs/dotenv.mjs"),
};

/**
 * 按语言动态加载语法。
 *
 * 用静态映射表而非模板字符串动态 import，保证 Vite 能正确分析并按需打包。
 */
const languageLoads = new Map<string, Promise<boolean>>();
async function ensureLanguage(
  hl: HighlighterCore,
  lang: string,
): Promise<boolean> {
  const existing = languageLoads.get(lang);
  if (existing) return existing;
  const promise = loadLanguage(hl, lang);
  languageLoads.set(lang, promise);
  try {
    return await promise;
  } finally {
    languageLoads.delete(lang);
  }
}
async function loadLanguage(
  hl: HighlighterCore,
  lang: string,
): Promise<boolean> {
  if (loadedLangs.has(lang)) return true;

  const loader = LANG_LOADERS[lang];
  if (!loader) return false;

  try {
    const mod = (await loader()) as { default?: unknown };
    await hl.loadLanguage((mod.default ?? mod) as never);
    loadedLangs.add(lang);
    return true;
  } catch {
    // 该语言加载失败：调用方降级为纯文本
    return false;
  }
}

/** 内容 → 行 token 的缓存，避免重复解析同一份文本。 */
const tokenCache = new WeightedLru<LineTokens[]>(12 * 1024 * 1024, 100);
const cacheKey = (lang: string, content: string) => JSON.stringify([lang, content]);
function putCache(key: string, value: LineTokens[]) {
  const weight =
    key.length * 2 +
    value.reduce(
      (sum, line) =>
        sum +
        24 +
        line.reduce(
          (n, token) =>
            n +
            token.content.length * 2 +
            (token.lightColor?.length ?? 0) * 2 +
            (token.darkColor?.length ?? 0) * 2 +
            64,
          0,
        ),
      0,
    );
  tokenCache.set(key, value, weight);
}

const SHIKI_LIGHT = "--shiki-light";
const SHIKI_DARK = "--shiki-dark";

const colorValue = (value: string | undefined): string | undefined =>
  value && value !== "inherit" ? value : undefined;

/**
 * 从 Shiki 双主题 `htmlStyle` 还原共用 fontStyle。
 *
 * `defaultColor:false` 时 Shiki 只输出 `--shiki-*-font-style` 等变量。字体
 * 样式取 dark-plus 的取值，保持深色视图与旧版一致；亮色视图复用同一组
 * 粗体/斜体/下划线标志。`inherit` 表示该主题没有额外字体样式。
 */
function fontStyleOf(
  style: Record<string, string> | undefined,
  theme: "light" | "dark",
): number | undefined {
  if (!style) return undefined;
  let flags = 0;
  if (style[`--shiki-${theme}-font-style`] === "italic") flags |= 1;
  if (style[`--shiki-${theme}-font-weight`] === "bold") flags |= 2;
  if ((style[`--shiki-${theme}-text-decoration`] ?? "").includes("underline")) flags |= 4;
  return flags || undefined;
}

/**
 * 把源码按行 token 化。
 *
 * 返回的数组长度与 `splitLines(content)` 一致（末尾换行不产生额外行），
 * 这样调用方可以直接用行号索引，与左右对齐行一一对应。
 *
 * 任何失败（语言不支持、内容过大、初始化失败）都返回 `null`，
 * 调用方应回退到纯文本渲染。
 */
export async function highlightLines(
  content: string,
  lang: string | null,
): Promise<LineTokens[] | null> {
  if (!lang) return null;
  if (content.length > MAX_HIGHLIGHT_CHARS) return null;

  const key = cacheKey(lang, content);
  const cached = tokenCache.get(key);
  if (cached) return cached;

  const hl = await getHighlighter();
  if (!hl) return null;

  const ok = await ensureLanguage(hl, lang);
  if (!ok) return null;

  try {
    const { tokens: lines } = hl.codeToTokens(content, {
      lang,
      themes: { light: LIGHT_THEME, dark: DARK_THEME },
      defaultColor: false,
      colorReplacements: { [LIGHT_THEME]: LIGHT_COLOR_REPLACEMENTS },
    });

    const result: LineTokens[] = lines.map((tokens) =>
      tokens.map((t) => {
        const style = t.htmlStyle;
        return {
          content: t.content,
          lightColor: colorValue(style?.[SHIKI_LIGHT]),
          darkColor: colorValue(style?.[SHIKI_DARK]),
          fontStyle: fontStyleOf(style, "dark"),
        };
      }),
    );

    // Shiki 对空内容会返回 [ [] ]，这里统一为 0 行，与 splitLines 语义一致
    const normalized = content === "" ? [] : result;

    putCache(key, normalized);
    return normalized;
  } catch {
    return null;
  }
}

/**
 * 判断某个语言是否可用（不实际加载）。
 *
 * 用于 UI 提前决定是否显示「高亮不可用」提示；失败静默返回 false。
 */
export function isKnownLanguage(lang: string | null): boolean {
  return lang !== null;
}
