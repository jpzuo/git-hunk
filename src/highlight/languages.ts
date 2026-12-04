const EXT_TO_LANG: Record<string, string> = {
  // 前端
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  vue: "vue",
  svelte: "svelte",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  sass: "sass",
  less: "less",

  // 系统 / 后端
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  scala: "scala",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  rb: "ruby",
  py: "python",
  lua: "lua",
  pl: "perl",
  r: "r",
  dart: "dart",
  ex: "elixir",
  exs: "elixir",
  erl: "erlang",
  hs: "haskell",
  clj: "clojure",

  // 脚本 / 配置
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  ps1: "powershell",
  psm1: "powershell",
  bat: "bat",
  cmd: "bat",
  json: "json",
  jsonc: "jsonc",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "ini",
  xml: "xml",
  svg: "xml",
  sql: "sql",
  graphql: "graphql",
  gql: "graphql",
  proto: "proto",

  // 文档 / 其他
  md: "markdown",
  markdown: "markdown",
  rst: "rst",
  tex: "latex",
  diff: "diff",
  patch: "diff",
  dockerfile: "dockerfile",
  makefile: "make",
  mk: "make",
  cmake: "cmake",
  gradle: "groovy",
  groovy: "groovy",
  tf: "terraform",
  hcl: "hcl",
  nix: "nix",
  zig: "zig",
  nim: "nim",
  vim: "viml",
};

/** 无扩展名但可识别的文件名。 */
const FILENAME_TO_LANG: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "make",
  gnumakefile: "make",
  "cmakelists.txt": "cmake",
  ".env": "dotenv",
  "cargo.lock": "toml",
  "package-lock.json": "json",
  "pnpm-lock.yaml": "yaml",
};

/**
 * 根据文件路径推断语言。
 *
 * 返回 `null` 表示无法识别，调用方应回退到纯文本渲染。
 */
export function detectLanguage(path: string): string | null {
  const clean = path.replace(/\\/g, "/");
  const name = (clean.split("/").pop() ?? "").toLowerCase();

  if (name.startsWith(".env.")) return "dotenv";

  // 先看完整文件名（Dockerfile / Makefile 这类没有扩展名）
  if (FILENAME_TO_LANG[name]) return FILENAME_TO_LANG[name];

  // 再看扩展名
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = name.slice(dot + 1);
  return EXT_TO_LANG[ext] ?? null;
}

export const MAX_HIGHLIGHT_CHARS = 80_000;
export function isKnownLanguage(lang: string | null): boolean {
  return lang !== null;
}
