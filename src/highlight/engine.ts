/**
 * 语法高亮：基于 Shiki 的按行 token 化。
 *
 * 为什么用 Shiki：
 * - 用 TextMate 语法（VS Code 同款），语言覆盖与着色准确度都是业界最好
 * - `codeToTokensWithThemes` 一次输出双主题 token，
 *   正好匹配我们左右对齐的行结构；主题切换只改 CSS 变量，无需重新分词
 *
 * 为什么用 JavaScript 正则引擎而不是 Oniguruma(WASM)：
 * - 免去 WASM 资源加载，Tauri 打包更简单
 * - 对本项目的常见语言足够，性能也可接受
 *
 * 性能策略：
 * - highlighter 单例，语言按需懒加载（只有真正遇到该语言才加载语法）
 * - 只把当前视口及必要的语法续算区间交给 Worker，不为文件尾部提前做工
 * - 会话内按行缓存 token 与 grammar 检查点，滚动时避免重复解析
 */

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
 * 不参与渲染（本模块不读取 Shiki 的 bg），亮色代码
 * 底色由页面编辑器的 `--color-vsc-editor` 提供。
 */
export const LIGHT_COLOR_REPLACEMENTS: Record<string, string> = {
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

/** 按行组织的 token 结果；空数组表示该行无需特殊着色。 */
export type LineTokens = Token[];

// ---------------------------------------------------------------------------
// highlighter 单例
// ---------------------------------------------------------------------------

let highlighterPromise: Promise<HighlighterCore> | null = null;
/** 已加载语法的语言集合，避免重复 loadLanguage。 */
const loadedLangs = new Set<string>();

/**
 * 懒加载 highlighter。
 *
 * 首次调用会初始化 Shiki 核心并加载主题；语言在 `createHighlightDocument` 里按需加载。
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

type GrammarState = NonNullable<
  Parameters<HighlighterCore["codeToTokensWithThemes"]>[1]["grammarState"]
>;

interface Selection {
  requestId: number;
  fromLine: number;
  toLine: number;
}

interface Checkpoint {
  /** Zero-based index of the next line that can be tokenized from `state`. */
  line: number;
  state: GrammarState | undefined;
}

/** Keep each worker turn short so newer viewport requests can pre-empt stale work. */
const CHUNK_LINES = 40;
const CHUNK_CHARS = 16_000;
const MAX_CHECKPOINTS = 128;

function toLineTokens(tokens: ReturnType<HighlighterCore["codeToTokensWithThemes"]>[number]): LineTokens {
  return tokens.map((token) => ({
    content: token.content,
    lightColor: token.variants.light.color,
    darkColor: token.variants.dark.color,
    fontStyle: token.variants.dark.fontStyle,
  }));
}

function tokensWeight(tokens: LineTokens): number {
  return 48 + tokens.reduce((sum, token) => sum + 64 + 2 * (
    token.content.length + (token.lightColor?.length ?? 0) + (token.darkColor?.length ?? 0)
  ), 0);
}

function yieldToWorkerQueue(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A single document's incremental TextMate session. It lives only inside the
 * worker because GrammarState is a parser-internal object and must not cross
 * the structured-clone boundary.
 */
export class HighlightDocument {
  private readonly lines: string[];
  private readonly checkpoints: Checkpoint[] = [{ line: 0, state: undefined }];
  private readonly cache = new WeightedLru<LineTokens>(1024 * 1024, 1024);
  private desired: Selection | null = null;
  private active: Selection | null = null;
  private activeCancelled = false;
  private runner: Promise<void> | null = null;
  private disposed = false;

  constructor(
    private readonly hl: HighlighterCore,
    private readonly lang: string,
    content: string,
    private readonly onResult: (selection: Selection, tokens: LineTokens[] | null) => void,
  ) {
    // Match the frontends: only CRLF is normalized, and a trailing newline
    // produces a final empty line just like CodeMirror's Text.
    this.lines = content.replace(/\r\n/g, "\n").split("\n");
  }

  /** Number of lines already fed through the grammar (diagnostics and tests). */
  get processedLineCount(): number {
    return this.checkpoints.reduce((furthest, checkpoint) => Math.max(furthest, checkpoint.line), 0);
  }

  request(selection: Selection) {
    if (this.disposed) return;
    const from = Math.max(0, Math.min(this.lines.length - 1, selection.fromLine));
    const to = Math.max(from, Math.min(this.lines.length - 1, selection.toLine));
    this.desired = { requestId: selection.requestId, fromLine: from, toLine: to };
    if (!this.runner) {
      this.runner = this.run();
    }
  }

  cancel(requestId: number) {
    if (this.desired?.requestId === requestId) this.desired = null;
    if (this.active?.requestId === requestId) this.activeCancelled = true;
  }

  dispose() {
    this.disposed = true;
    this.desired = null;
    this.activeCancelled = true;
    this.cache.clear();
    this.checkpoints.length = 1;
  }

  private async run() {
    try {
      while (!this.disposed) {
        const selection = this.desired;
        if (!selection) return;
        this.desired = null;
        this.active = selection;
        this.activeCancelled = false;
        const tokens = await this.compute(selection);
        this.active = null;
        if (this.disposed) return;
        if (!this.activeCancelled && this.desired === null) {
          this.onResult(selection, tokens);
        }
      }
    } finally {
      // Clear in the same task that emits a result, before awaiting callers can
      // enqueue the next viewport range.
      this.runner = null;
      this.active = null;
    }
  }

  private superseded(selection: Selection): boolean {
    return this.disposed || this.activeCancelled || this.desired !== null
      || this.active?.requestId !== selection.requestId;
  }

  private cachedRange(from: number, to: number): LineTokens[] | null {
    const result: LineTokens[] = [];
    for (let line = from; line <= to; line++) {
      const tokens = this.cache.get(String(line));
      if (!tokens) return null;
      result.push(tokens);
    }
    return result;
  }

  private checkpointAtOrBefore(line: number): Checkpoint {
    for (let index = this.checkpoints.length - 1; index >= 0; index--) {
      if (this.checkpoints[index].line <= line) return this.checkpoints[index];
    }
    return this.checkpoints[0];
  }

  private addCheckpoint(line: number, state: GrammarState | undefined) {
    const existing = this.checkpoints.findIndex((checkpoint) => checkpoint.line === line);
    if (existing >= 0) {
      this.checkpoints[existing].state = state;
      return;
    }
    this.checkpoints.push({ line, state });
    this.checkpoints.sort((left, right) => left.line - right.line);
    // Keep the initial checkpoint and the most recent recoverable positions.
    if (this.checkpoints.length > MAX_CHECKPOINTS) {
      this.checkpoints.splice(1, this.checkpoints.length - MAX_CHECKPOINTS);
    }
  }

  private async compute(selection: Selection): Promise<LineTokens[] | null> {
    const { fromLine: from, toLine: to } = selection;
    const cached = this.cachedRange(from, to);
    if (cached) return cached;

    const output: Array<LineTokens | undefined> = new Array(to - from + 1);
    const checkpoint = this.checkpointAtOrBefore(from);
    let line = checkpoint.line;
    let state = checkpoint.state;

    try {
      while (line <= to) {
        if (this.superseded(selection)) return null;
        let end = line;
        let chars = 0;
        while (
          end <= to
          && end - line < CHUNK_LINES
          && (end === line || chars + this.lines[end].length + 1 <= CHUNK_CHARS)
        ) {
          chars += this.lines[end].length + 1;
          end++;
        }
        // The trailing newline is parser context only. It advances multi-line
        // grammar state without becoming an extra tokenized source line.
        const text = `${this.lines.slice(line, end).join("\n")}${end < this.lines.length ? "\n" : ""}`;
        const raw = this.hl.codeToTokensWithThemes(text, {
          lang: this.lang,
          themes: { light: LIGHT_THEME, dark: DARK_THEME },
          colorReplacements: { [LIGHT_THEME]: LIGHT_COLOR_REPLACEMENTS },
          grammarState: state,
        });
        for (let index = 0; line + index < end; index++) {
          const sourceLine = line + index;
          const tokens = toLineTokens(raw[index] ?? []);
          this.cache.set(String(sourceLine), tokens, tokensWeight(tokens));
          if (sourceLine >= from) output[sourceLine - from] = tokens;
        }
        state = this.hl.getLastGrammarState(raw);
        line = end;
        this.addCheckpoint(line, state);
        // Let the worker receive a newer viewport request or a close/cancel.
        await yieldToWorkerQueue();
      }
      return output.map((tokens) => tokens ?? []);
    } catch {
      return null;
    }
  }
}

/** Create a document session after loading its language. Unknown languages return null. */
export async function createHighlightDocument(
  content: string,
  lang: string | null,
  onResult: (selection: Selection, tokens: LineTokens[] | null) => void,
): Promise<HighlightDocument | null> {
  if (!lang) return null;
  const hl = await getHighlighter();
  if (!hl || !(await ensureLanguage(hl, lang))) return null;
  try {
    return new HighlightDocument(hl, lang, content, onResult);
  } catch {
    return null;
  }
}
