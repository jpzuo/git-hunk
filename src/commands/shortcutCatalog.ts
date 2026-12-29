/**
 * 快捷键速查目录。
 *
 * 命令类快捷键的按键定义与分发仍以 `keybindings.ts` 为单一事实源；这里只为
 * 每条命令补充速查页需要的文案与分类，并登记由 App / 组件自行处理的快捷键
 * （命令面板、标签页、资源管理器导航、查找匹配等）。
 * 测试会校验 `keybindings.ts` 中的每一条命令都在本目录中有对应展示项。
 */

import { formatAccelerator, keybindings } from "./keybindings";

export type ShortcutCategoryId = "general" | "files" | "explorer" | "git" | "panels";
export type ShortcutCategoryFilter = ShortcutCategoryId | "all";
export type ShortcutPlatform = "windows-linux" | "macos";

export interface ShortcutCategory {
  id: ShortcutCategoryId;
  label: string;
  description: string;
}

export interface ShortcutEntry {
  id: string;
  title: string;
  description: string;
  category: ShortcutCategoryId;
  /** 触发范围或前提条件，例如「资源管理器」「提交信息框」。 */
  scope: string;
  /** 每组是一组同时按下的键帽；多个组表示可互相替代的按法。 */
  keyGroups: string[][];
  /** macOS 上需要保留原生键名（如 Ctrl+Tab）时的展示覆盖。 */
  macKeyGroups?: string[][];
  keywords: string[];
  /** 对应 `keybindings.ts` 中的命令 ID；组件自行处理的快捷键没有此字段。 */
  commandId?: string;
}

export interface ShortcutGroup extends ShortcutCategory {
  items: ShortcutEntry[];
  /** 分组补充说明，例如直接键入首字母定位条目。 */
  note?: string;
}

type CommandShortcutDetail = Pick<ShortcutEntry, "title" | "description" | "category" | "scope" | "keywords" | "macKeyGroups">;

const commandShortcutDetails: Record<string, CommandShortcutDetail> = {
  "file.save": {
    title: "保存当前文件",
    description: "保存当前正在编辑的文档",
    category: "files",
    scope: "当前可编辑文档",
    keywords: ["保存", "save", "文件"],
  },
  "file.saveAll": {
    title: "保存全部文件",
    description: "保存所有尚未保存的文档",
    category: "files",
    scope: "有未保存的文档",
    keywords: ["保存全部", "save all", "文件"],
  },
  "git.checkout": {
    title: "切换分支",
    description: "打开分支快速选择面板，搜索并检出到其他分支",
    category: "git",
    scope: "已打开仓库",
    keywords: ["分支", "切换分支", "checkout", "branch", "switch"],
  },
  "git.revealInSideBar": {
    title: "聚焦到变更视图",
    description: "切换到左侧「变更」视图，查看工作区改动",
    category: "git",
    scope: "已打开仓库",
    keywords: ["变更", "源代码管理", "source control", "scm", "changes"],
  },
  "view.searchFiles": {
    title: "全局搜索文件内容",
    description: "打开内容搜索并聚焦搜索框；支持正则、大小写与整词筛选，在搜索框中按 Enter 立即搜索",
    category: "general",
    scope: "已打开仓库",
    keywords: ["全局搜索", "搜索", "查找", "grep", "search", "find"],
  },
  "view.findInFile": {
    title: "在当前文件或对比中查找",
    description: "打开悬浮查找框，支持正则、大小写与整词匹配",
    category: "files",
    scope: "文件 / 文档 / 对比视图",
    keywords: ["查找", "搜索", "find", "search"],
  },
  "git.commit": {
    title: "提交当前更改",
    description: "在提交信息的标题或详细说明输入框中直接执行提交",
    category: "git",
    scope: "提交信息框",
    keywords: ["提交", "commit", "确认"],
  },
  "workspace.open": {
    title: "打开工作区",
    description: "选择本地仓库或文件夹并打开",
    category: "general",
    scope: "全局",
    keywords: ["打开", "仓库", "文件夹", "open", "workspace", "repo"],
  },
  "workspace.next": {
    title: "下一个工作区",
    description: "切换到下一个已打开的工作区",
    category: "general",
    scope: "至少两个工作区",
    macKeyGroups: [["Ctrl", "Tab"]],
    keywords: ["切换工作区", "next", "workspace"],
  },
  "workspace.prev": {
    title: "上一个工作区",
    description: "切换到上一个已打开的工作区",
    category: "general",
    scope: "至少两个工作区",
    macKeyGroups: [["Ctrl", "Shift", "Tab"]],
    keywords: ["切换工作区", "previous", "prev", "workspace"],
  },
  "view.zoomIn": {
    title: "放大界面",
    description: "增大界面缩放比例",
    category: "general",
    scope: "全局",
    keywords: ["缩放", "放大", "zoom in"],
  },
  "view.zoomOut": {
    title: "缩小界面",
    description: "减小界面缩放比例",
    category: "general",
    scope: "全局",
    keywords: ["缩放", "缩小", "zoom out"],
  },
  "view.zoomReset": {
    title: "重置缩放",
    description: "将界面缩放恢复为 100%",
    category: "general",
    scope: "全局",
    keywords: ["缩放", "重置", "zoom reset", "100%"],
  },
  "explorer.search": {
    title: "搜索目录或文件名",
    description: "切换到「文件目录」并聚焦搜索框，至少输入 3 个字符后搜索工作区目录与文件",
    category: "explorer",
    scope: "已打开仓库",
    keywords: ["搜索", "筛选", "文件名", "目录", "资源管理器", "explorer", "filter", "find"],
  },
  "explorer.rename": {
    title: "重命名",
    description: "为选中的文件或文件夹重命名",
    category: "explorer",
    scope: "资源管理器",
    keywords: ["重命名", "改名", "rename"],
  },
  "explorer.delete": {
    title: "删除（移入回收站）",
    description: "将选中的文件或文件夹移入系统回收站",
    category: "explorer",
    scope: "资源管理器",
    keywords: ["删除", "回收站", "delete", "remove"],
  },
  "explorer.deletePermanent": {
    title: "永久删除",
    description: "永久删除选中项，不经过回收站，无法恢复",
    category: "explorer",
    scope: "资源管理器",
    keywords: ["永久删除", "彻底删除", "delete permanently"],
  },
  "explorer.copy": {
    title: "复制文件",
    description: "复制选中的文件或文件夹，供后续粘贴",
    category: "explorer",
    scope: "资源管理器",
    macKeyGroups: [["Ctrl", "C"]],
    keywords: ["复制", "copy"],
  },
  "explorer.cut": {
    title: "剪切文件",
    description: "剪切选中的文件或文件夹，粘贴时移动位置",
    category: "explorer",
    scope: "资源管理器",
    macKeyGroups: [["Ctrl", "X"]],
    keywords: ["剪切", "移动", "cut"],
  },
  "explorer.paste": {
    title: "粘贴文件",
    description: "粘贴到选中的文件夹（或选中文件的父目录）；未选或多选时粘贴到工作区根目录",
    category: "explorer",
    scope: "资源管理器",
    macKeyGroups: [["Ctrl", "V"]],
    keywords: ["粘贴", "paste"],
  },
};

function commandShortcut(id: string): ShortcutEntry {
  const binding = keybindings.find((item) => item.id === id);
  const detail = commandShortcutDetails[id];
  if (!binding || !detail) throw new Error(`快捷键速查目录缺少命令定义：${id}`);
  return {
    id,
    commandId: id,
    ...detail,
    keyGroups: binding.keys.map((key) => formatAccelerator(key).split("+")),
  };
}

/** 不属于命令注册表的快捷键：由 App 或组件自行监听。 */
function referenceShortcut(entry: ShortcutEntry): ShortcutEntry {
  return entry;
}

const generalShortcuts: ShortcutEntry[] = [
  referenceShortcut({
    id: "command-palette",
    title: "打开命令面板",
    description: "连续轻按两次 Shift，快速打开命令面板",
    category: "general",
    scope: "全局",
    keyGroups: [["Shift", "Shift"]],
    keywords: ["双击", "双 Shift", "命令面板", "命令", "command", "palette", "double shift", "操作"],
  }),
  commandShortcut("workspace.open"),
  commandShortcut("workspace.next"),
  commandShortcut("workspace.prev"),
  referenceShortcut({
    id: "workspace.jump",
    title: "跳转到指定工作区",
    description: "按顺序直接切换到第 1～9 个已打开的工作区",
    category: "general",
    scope: "全局",
    keyGroups: [["Alt", "1…9"]],
    keywords: ["工作区", "跳转", "数字", "1-9", "workspace"],
  }),
  referenceShortcut({
    id: "tabs.cycle",
    title: "切换标签页",
    description: "切换到下一个 / 上一个标签页；至少打开两个标签页时生效",
    category: "general",
    scope: "至少两个标签页",
    keyGroups: [
      ["Ctrl", "PageDown"],
      ["Ctrl", "PageUp"],
    ],
    keywords: ["标签页", "标签", "下一个", "上一个", "tab", "next", "prev", "page up", "page down"],
  }),
  referenceShortcut({
    id: "tab.close",
    title: "关闭当前标签页 / 工作区",
    description: "优先关闭当前活动标签页；没有活动标签页时关闭当前工作区",
    category: "general",
    scope: "全局",
    keyGroups: [["Ctrl", "W"]],
    macKeyGroups: [["Ctrl", "W"]],
    keywords: ["关闭", "标签页", "工作区", "close", "tab", "workspace"],
  }),
  commandShortcut("view.zoomIn"),
  commandShortcut("view.zoomOut"),
  commandShortcut("view.zoomReset"),
  commandShortcut("view.searchFiles"),
  referenceShortcut({
    id: "dismiss-overlay",
    title: "关闭当前浮层或取消操作",
    description: "关闭弹窗、菜单或查找框；在选择器中逐层返回；在资源管理器中取消内联编辑、清除文件剪贴板或选择",
    category: "general",
    scope: "弹窗 / 当前焦点",
    keyGroups: [["Esc"]],
    keywords: ["关闭", "取消", "返回", "esc", "escape", "back"],
  }),
];

const fileShortcuts: ShortcutEntry[] = [
  commandShortcut("file.save"),
  commandShortcut("file.saveAll"),
  commandShortcut("view.findInFile"),
  referenceShortcut({
    id: "find.match",
    title: "切换查找匹配",
    description: "跳到下一个 / 上一个匹配项；查找框内也可使用 Enter / Shift+Enter",
    category: "files",
    scope: "查找框打开时",
    keyGroups: [
      ["F3"],
      ["Shift", "F3"],
    ],
    keywords: ["查找", "匹配", "下一个", "上一个", "next", "prev", "match"],
  }),
];

const explorerShortcuts: ShortcutEntry[] = [
  commandShortcut("explorer.search"),
  commandShortcut("explorer.rename"),
  commandShortcut("explorer.delete"),
  commandShortcut("explorer.deletePermanent"),
  commandShortcut("explorer.copy"),
  commandShortcut("explorer.cut"),
  commandShortcut("explorer.paste"),
  referenceShortcut({
    id: "explorer.select-all",
    title: "全选",
    description: "选中当前可见的全部文件和文件夹",
    category: "explorer",
    scope: "资源管理器",
    keyGroups: [["Ctrl", "A"]],
    macKeyGroups: [["Ctrl", "A"]],
    keywords: ["全选", "选择全部", "select all"],
  }),
  referenceShortcut({
    id: "explorer.open",
    title: "打开 / 展开 / 折叠",
    description: "打开选中的文件，或展开 / 折叠选中的文件夹",
    category: "explorer",
    scope: "资源管理器",
    keyGroups: [["Enter"]],
    keywords: ["打开", "展开", "折叠", "open", "enter"],
  }),
  referenceShortcut({
    id: "explorer.move",
    title: "上下移动选择",
    description: "在当前可见的文件与文件夹之间移动选中项",
    category: "explorer",
    scope: "资源管理器",
    keyGroups: [["↑"], ["↓"]],
    keywords: ["方向键", "上下", "移动", "arrow", "up", "down"],
  }),
  referenceShortcut({
    id: "explorer.expand-collapse",
    title: "展开 / 折叠目录",
    description: "按 → 展开目录或进入子项；按 ← 折叠目录或回到上一级",
    category: "explorer",
    scope: "资源管理器",
    keyGroups: [["→"], ["←"]],
    keywords: ["方向键", "左右", "展开", "折叠", "上一级", "arrow", "left", "right"],
  }),
  referenceShortcut({
    id: "explorer.home-end",
    title: "跳到首项 / 末项",
    description: "将选中项移动到列表的第一个 / 最后一个可见条目",
    category: "explorer",
    scope: "资源管理器",
    keyGroups: [["Home"], ["End"]],
    keywords: ["首项", "末项", "顶部", "底部", "home", "end"],
  }),
];

const gitShortcuts: ShortcutEntry[] = [
  commandShortcut("git.checkout"),
  commandShortcut("git.revealInSideBar"),
  commandShortcut("git.commit"),
  referenceShortcut({
    id: "changes.navigate",
    title: "上一个 / 下一个变更文件",
    description: "在「变更」视图中切换到相邻文件的差异；可编辑编辑器内保留 CodeMirror 的移动行快捷键",
    category: "git",
    scope: "变更视图（可编辑编辑器内为移动行）",
    keyGroups: [
      ["Alt", "↑"],
      ["Alt", "↓"],
    ],
    keywords: ["变更", "文件", "上一个", "下一个", "diff", "alt", "arrow"],
  }),
  referenceShortcut({
    id: "conflict.navigate",
    title: "下一个 / 上一个冲突块",
    description: "在冲突解决编辑器中逐个定位冲突块",
    category: "git",
    scope: "冲突编辑器",
    keyGroups: [
      ["F7"],
      ["Shift", "F7"],
    ],
    keywords: ["冲突", "合并", "定位", "conflict", "merge"],
  }),
];

const panelShortcuts: ShortcutEntry[] = [
  referenceShortcut({
    id: "picker.move",
    title: "移动选择",
    description: "在命令面板、分支选择器和快速选择器中移动高亮项",
    category: "panels",
    scope: "命令面板 / 选择器输入框",
    keyGroups: [["↑"], ["↓"]],
    keywords: ["选择", "移动", "上下", "arrow", "up", "down"],
  }),
  referenceShortcut({
    id: "palette.page",
    title: "翻页选择",
    description: "在命令面板中向下 / 向上每次移动 10 项",
    category: "panels",
    scope: "命令面板输入框",
    keyGroups: [
      ["PageDown"],
      ["PageUp"],
    ],
    keywords: ["翻页", "分页", "page up", "page down"],
  }),
  referenceShortcut({
    id: "picker.confirm",
    title: "执行或确认",
    description: "执行选中的命令，或在选择器中确认当前项",
    category: "panels",
    scope: "命令面板 / 选择器输入框",
    keyGroups: [["Enter"]],
    keywords: ["执行", "确认", "enter", "confirm"],
  }),
  referenceShortcut({
    id: "palette.category",
    title: "切换命令分类",
    description: "在命令面板中按分类快速过滤操作",
    category: "panels",
    scope: "命令面板（列表层）",
    keyGroups: [
      ["Alt", "↑"],
      ["Alt", "↓"],
    ],
    keywords: ["分类", "过滤", "category", "filter", "alt"],
  }),
  referenceShortcut({
    id: "palette.disabled",
    title: "显示不可用操作",
    description: "在命令面板中显示或隐藏当前不可用的操作",
    category: "panels",
    scope: "命令面板输入框",
    keyGroups: [["Shift", "Enter"]],
    keywords: ["不可用", "隐藏", "disabled", "shift"],
  }),
  referenceShortcut({
    id: "palette.focus",
    title: "切换控件焦点",
    description: "在命令面板的输入框、分类按钮与操作控件之间切换焦点",
    category: "panels",
    scope: "命令面板",
    keyGroups: [["Tab"]],
    keywords: ["焦点", "tab", "focus"],
  }),
];

export const shortcutGroups: readonly ShortcutGroup[] = [
  {
    id: "general",
    label: "全局与导航",
    description: "应用入口、工作区与标签页、界面缩放",
    items: generalShortcuts,
  },
  {
    id: "files",
    label: "文件与编辑",
    description: "保存文件与文件内查找",
    items: fileShortcuts,
    note: "编辑器内常规编辑（撤销、重做、复制、粘贴等）沿用 CodeMirror 默认键位。",
  },
  {
    id: "explorer",
    label: "资源管理器",
    description: "目录/文件名搜索与文件树快捷键（作用域见标注）",
    items: explorerShortcuts,
    note: "直接输入文件或文件夹名称的首字母，可快速定位下一条匹配项。",
  },
  {
    id: "git",
    label: "Git 与冲突",
    description: "分支、提交、变更跳转与冲突定位",
    items: gitShortcuts,
  },
  {
    id: "panels",
    label: "命令面板与选择器",
    description: "列表导航、确认与焦点切换",
    items: panelShortcuts,
    note: "在命令面板输入框中，可用 > 执行命令、: 在当前文件查找、? 查看前缀帮助。",
  },
];

export const shortcutCategories: readonly ShortcutCategory[] = shortcutGroups.map(
  ({ id, label, description }) => ({ id, label, description }),
);
export const shortcutEntries: readonly ShortcutEntry[] = shortcutGroups.flatMap((group) => group.items);
export const totalShortcutCount = shortcutEntries.length;

/** 当前运行平台：macOS 使用 Cmd / Option 标签，其余平台使用 Ctrl / Alt。 */
export function detectShortcutPlatform(): ShortcutPlatform {
  if (typeof navigator === "undefined") return "windows-linux";
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const fingerprint = `${nav.platform ?? ""} ${nav.userAgent ?? ""} ${nav.userAgentData?.platform ?? ""}`;
  return /mac|darwin|iphone|ipad|ipod/i.test(fingerprint) ? "macos" : "windows-linux";
}

export function shortcutPlatformLabel(platform: ShortcutPlatform): string {
  return platform === "macos" ? "macOS 键位" : "Windows / Linux 键位";
}

export function formatShortcutKey(token: string, platform: ShortcutPlatform): string {
  if (platform !== "macos") return token;
  if (token === "Ctrl") return "Cmd";
  if (token === "Alt") return "Option";
  return token;
}

/** 展示用键帽组合（已按平台转换 Ctrl/Alt 标签）。 */
export function formatShortcutKeyGroups(
  keyGroups: readonly (readonly string[])[],
  platform: ShortcutPlatform,
): string[][] {
  return keyGroups.map((keys) => keys.map((token) => formatShortcutKey(token, platform)));
}

/** 条目实际展示的键帽组合：优先使用平台覆盖，否则按平台格式化 Ctrl/Alt。 */
export function getShortcutKeyGroups(
  entry: Pick<ShortcutEntry, "keyGroups" | "macKeyGroups">,
  platform: ShortcutPlatform,
): string[][] {
  if (platform === "macos" && entry.macKeyGroups) return entry.macKeyGroups;
  return formatShortcutKeyGroups(entry.keyGroups, platform);
}

function shortcutHaystack(entry: ShortcutEntry, platform: ShortcutPlatform): string {
  const category = shortcutGroups.find((group) => group.id === entry.category);
  const keyVariants = entry.keyGroups.map((keys) => [
    keys.join(""),
    keys.join("+"),
    keys.join(" "),
  ]);
  const nativeVariants = getShortcutKeyGroups(entry, platform).map((keys) => [
    keys.join(""),
    keys.join("+"),
    keys.join(" "),
  ]);
  return [
    entry.title,
    entry.description,
    entry.scope,
    category?.label ?? "",
    ...entry.keywords,
    ...keyVariants.flat(),
    ...nativeVariants.flat(),
  ]
    .join(" ")
    .toLowerCase();
}

const SEARCH_KEY_ALIASES: Record<string, string> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  plus: "=",
  equals: "=",
  minus: "-",
  hyphen: "-",
  return: "enter",
  escape: "esc",
  del: "delete",
};

const MODIFIER_QUERY_TERMS = new Set(["ctrl", "control", "cmd", "command", "meta", "alt", "option", "shift"]);
const KEY_QUERY_TERMS = new Set([
  ...MODIFIER_QUERY_TERMS,
  "enter",
  "return",
  "esc",
  "escape",
  "tab",
  "space",
  "backspace",
  "delete",
  "del",
  "insert",
  "home",
  "end",
  "pageup",
  "pagedown",
  "up",
  "down",
  "left",
  "right",
  "↑",
  "↓",
  "←",
  "→",
  "=",
  "+",
  "-",
  "plus",
  "equals",
  "minus",
  "hyphen",
  ..."abcdefghijklmnopqrstuvwxyz".split(""),
  ..."0123456789".split(""),
  ...Array.from({ length: 12 }, (_, index) => `f${index + 1}`),
]);

function normalizeSearchKeyToken(token: string): string {
  const lower = token.trim().toLowerCase();
  return SEARCH_KEY_ALIASES[lower] ?? lower;
}

function normalizeQueryTerms(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .replace(/\s*\+\s*/g, "+")
    .split(/\s+/)
    .filter(Boolean);
}

function isComboTerm(term: string): boolean {
  return term.includes("+") && term.split("+").filter(Boolean).length >= 2;
}

function searchKeyTokenGroups(entry: ShortcutEntry, platform: ShortcutPlatform): string[][] {
  const raw = entry.keyGroups;
  const native = getShortcutKeyGroups(entry, platform);
  return [...raw, ...native].map((keys) => keys.map(normalizeSearchKeyToken));
}

function comboTokenMatches(queryToken: string, comboToken: string): boolean {
  const q = normalizeSearchKeyToken(queryToken);
  if (q === comboToken) return true;
  // 「1…9」代表数字范围，允许用户输入 Alt+1 这样的具体组合来查找。
  return comboToken === "1…9" && /^[1-9]$/.test(q);
}

function isSpacedComboQuery(terms: string[]): boolean {
  if (terms.length < 2) return false;
  const lower = terms.map((term) => term.toLowerCase());
  return lower.some((term) => MODIFIER_QUERY_TERMS.has(term)) && lower.every((term) => KEY_QUERY_TERMS.has(term));
}

/**
 * 组合键查询按 token 精确匹配：必须连续命中某一组键帽，避免搜 Ctrl+S 时
 * 被 Ctrl+Shift+S 或 Ctrl+Shift+E 的前缀误命中；允许 Shift+Tab 命中
 * Ctrl+Shift+Tab 这样的连续子序列。中文、英文关键字仍走子串匹配。
 */
function matchesComboTokens(entry: ShortcutEntry, queryTokens: string[], platform: ShortcutPlatform): boolean {
  if (queryTokens.length < 2) return false;
  const groups = searchKeyTokenGroups(entry, platform);
  return groups.some((tokens) => {
    for (let start = 0; start + queryTokens.length <= tokens.length; start++) {
      if (queryTokens.every((token, offset) => comboTokenMatches(token, tokens[start + offset]))) {
        return true;
      }
    }
    return false;
  });
}

function matchesComboTerm(entry: ShortcutEntry, term: string, platform: ShortcutPlatform): boolean {
  return matchesComboTokens(entry, term.split("+").filter(Boolean), platform);
}

/** 查询按空白分词取交集；组合键按 token 序列匹配，其余按功能/键名子串匹配。 */
export function shortcutMatchesQuery(
  entry: ShortcutEntry,
  query: string,
  platform: ShortcutPlatform = "windows-linux",
): boolean {
  const terms = normalizeQueryTerms(query);
  if (!terms.length) return true;
  // 也支持不带加号、用空格分隔的完整组合键写法，例如「Ctrl Shift P」。
  if (isSpacedComboQuery(terms)) return matchesComboTokens(entry, terms, platform);
  const haystack = shortcutHaystack(entry, platform);
  return terms.every((term) =>
    isComboTerm(term) ? matchesComboTerm(entry, term, platform) : haystack.includes(term),
  );
}

export function filterShortcutGroups(
  groups: readonly ShortcutGroup[],
  query: string,
  category: ShortcutCategoryFilter,
  platform: ShortcutPlatform = "windows-linux",
): ShortcutGroup[] {
  const hasQuery = query.trim().length > 0;
  return groups
    .filter((group) => category === "all" || group.id === category)
    .map((group) => ({
      ...group,
      items: hasQuery
        ? group.items.filter((item) => shortcutMatchesQuery(item, query, platform))
        : group.items,
    }))
    .filter((group) => group.items.length > 0);
}

export function countShortcutMatches(
  groups: readonly ShortcutGroup[],
  query: string,
  platform: ShortcutPlatform = "windows-linux",
): Record<ShortcutCategoryFilter, number> {
  const counts: Record<ShortcutCategoryFilter, number> = {
    all: 0,
    general: 0,
    files: 0,
    explorer: 0,
    git: 0,
    panels: 0,
  };
  for (const group of groups) {
    const count = query.trim()
      ? group.items.filter((item) => shortcutMatchesQuery(item, query, platform)).length
      : group.items.length;
    counts[group.id] = count;
    counts.all += count;
  }
  return counts;
}
