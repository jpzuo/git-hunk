import { afterEach, describe, expect, it, vi } from "vitest";
import {
  countShortcutMatches,
  detectShortcutPlatform,
  filterShortcutGroups,
  formatShortcutKey,
  formatShortcutKeyGroups,
  getShortcutKeyGroups,
  shortcutCategories,
  shortcutEntries,
  shortcutGroups,
  shortcutMatchesQuery,
  shortcutPlatformLabel,
  totalShortcutCount,
  type ShortcutCategoryFilter,
  type ShortcutCategoryId,
  type ShortcutEntry,
  type ShortcutPlatform,
} from "../shortcutCatalog";
import { formatAccelerator, keybindings } from "../keybindings";

const CATEGORY_IDS: ShortcutCategoryId[] = ["general", "files", "explorer", "git", "panels"];

const EMPTY_COUNTS: Record<ShortcutCategoryFilter, number> = {
  all: 0,
  general: 0,
  files: 0,
  explorer: 0,
  git: 0,
  panels: 0,
};

function entryById(id: string): ShortcutEntry {
  const entry = shortcutEntries.find((item) => item.id === id);
  if (!entry) throw new Error(`快捷键目录缺少条目：${id}`);
  return entry;
}

function commandEntry(commandId: string): ShortcutEntry {
  const entry = shortcutEntries.find((item) => item.commandId === commandId);
  if (!entry) throw new Error(`快捷键目录缺少命令条目：${commandId}`);
  return entry;
}

function matchedIds(
  query: string,
  category: ShortcutCategoryFilter = "all",
  platform: ShortcutPlatform = "windows-linux",
): string[] {
  return filterShortcutGroups(shortcutGroups, query, category, platform).flatMap((group) =>
    group.items.map((entry) => entry.id),
  );
}

describe("快捷键目录与 keybindings 单一事实源", () => {
  it("每条 keybinding 在目录中有且仅有一条 commandId 对应的展示项", () => {
    const commandEntries = shortcutEntries.filter((entry) => entry.commandId);
    const bindingIds = new Set(keybindings.map((binding) => binding.id));

    expect(bindingIds.size, "keybindings 自身 id 不应重复").toBe(keybindings.length);
    for (const binding of keybindings) {
      const matches = commandEntries.filter((entry) => entry.commandId === binding.id);
      expect(matches, `keybinding ${binding.id} 的展示项数量`).toHaveLength(1);
    }
    expect(commandEntries, "命令条目总数应与 keybindings 条数一致").toHaveLength(keybindings.length);
    for (const entry of commandEntries) {
      expect(bindingIds.has(entry.commandId!), `目录命令 ${entry.commandId} 不在 keybindings 中`).toBe(true);
    }
  });

  it("命令条目的按键分组与 formatAccelerator 输出一致", () => {
    for (const binding of keybindings) {
      const entry = commandEntry(binding.id);
      expect(entry.commandId, `commandId ${binding.id}`).toBe(binding.id);
      expect(entry.keyGroups, `keybinding ${binding.id}`).toEqual(
        binding.keys.map((accelerator) => formatAccelerator(accelerator).split("+")),
      );
    }

    // 与真实 keybindings 表锚定的代表性键位，避免两端一起改错时仍然自洽通过。
    expect(commandEntry("file.save").keyGroups).toEqual([["Ctrl", "S"]]);
    expect(commandEntry("file.saveAll").keyGroups).toEqual([["Ctrl", "Shift", "S"]]);
    expect(commandEntry("git.checkout").keyGroups).toEqual([["Ctrl", "B"]]);
    expect(commandEntry("git.commit").keyGroups).toEqual([["Ctrl", "Enter"]]);
    expect(commandEntry("view.findInFile").keyGroups).toEqual([["Ctrl", "F"]]);
    expect(commandEntry("view.zoomIn").keyGroups).toEqual([["Ctrl", "="]]);
    expect(commandEntry("view.zoomOut").keyGroups).toEqual([["Ctrl", "-"]]);
    expect(commandEntry("view.zoomReset").keyGroups).toEqual([["Ctrl", "0"]]);
    expect(commandEntry("explorer.search").keyGroups).toEqual([["Ctrl", "Shift", "E"]]);
    expect(commandEntry("explorer.rename").keyGroups).toEqual([["F2"]]);
    expect(commandEntry("explorer.delete").keyGroups).toEqual([["Delete"]]);
    expect(commandEntry("explorer.deletePermanent").keyGroups).toEqual([["Shift", "Delete"]]);
    expect(commandEntry("explorer.copy").keyGroups).toEqual([["Ctrl", "C"]]);
    expect(commandEntry("explorer.cut").keyGroups).toEqual([["Ctrl", "X"]]);
    expect(commandEntry("explorer.paste").keyGroups).toEqual([["Ctrl", "V"]]);
    expect(commandEntry("workspace.open").keyGroups).toEqual([["Ctrl", "O"]]);
    expect(commandEntry("workspace.next").keyGroups).toEqual([["Ctrl", "Tab"]]);
    expect(commandEntry("workspace.prev").keyGroups).toEqual([["Ctrl", "Shift", "Tab"]]);
    expect(commandEntry("view.searchFiles").keyGroups).toEqual([["Ctrl", "Shift", "F"]]);
    expect(commandEntry("git.revealInSideBar").keyGroups).toEqual([["Ctrl", "Shift", "G"]]);
  });

  it("新增 explorer.search：分类、标题、作用域与 macOS 键位映射", () => {
    const search = commandEntry("explorer.search");
    expect(search.category).toBe("explorer");
    expect(search.title).toBe("搜索目录或文件名");
    expect(search.scope).toBe("已打开仓库");
    expect(search.description).toContain("搜索框");
    expect(search.keyGroups).toEqual([["Ctrl", "Shift", "E"]]);
    expect(search.macKeyGroups).toBeUndefined();
    expect(getShortcutKeyGroups(search, "macos")).toEqual([["Cmd", "Shift", "E"]]);
    expect(keybindings.find((binding) => binding.id === "explorer.search")?.keys).toEqual(["ctrl+shift+e"]);
    expect(shortcutGroups.find((group) => group.id === "explorer")!.items[0].id).toBe("explorer.search");
  });

  it("条目 id 唯一，必填文案、键位与关键词完整", () => {
    const ids = shortcutEntries.map((entry) => entry.id);
    expect(new Set(ids).size, "目录 id 不应重复").toBe(ids.length);
    const titles = shortcutEntries.map((entry) => entry.title);
    expect(new Set(titles).size, "目录标题不应重复").toBe(titles.length);

    for (const entry of shortcutEntries) {
      expect(entry.id.trim(), "id").not.toBe("");
      expect(entry.title.trim(), `${entry.id} title`).not.toBe("");
      expect(entry.description.trim(), `${entry.id} description`).not.toBe("");
      expect(entry.scope.trim(), `${entry.id} scope`).not.toBe("");
      expect(CATEGORY_IDS, `${entry.id} category`).toContain(entry.category);

      expect(entry.keyGroups.length, `${entry.id} keyGroups`).toBeGreaterThan(0);
      for (const [groupIndex, keys] of entry.keyGroups.entries()) {
        expect(keys.length, `${entry.id} keyGroups[${groupIndex}]`).toBeGreaterThan(0);
        for (const token of keys) {
          expect(token.trim(), `${entry.id} keyGroups[${groupIndex}] token`).not.toBe("");
        }
      }

      expect(entry.keywords.length, `${entry.id} keywords`).toBeGreaterThan(0);
      for (const keyword of entry.keywords) {
        expect(keyword.trim(), `${entry.id} keyword`).not.toBe("");
      }

      if (entry.macKeyGroups) {
        expect(entry.macKeyGroups.length, `${entry.id} macKeyGroups`).toBe(entry.keyGroups.length);
        for (const [groupIndex, keys] of entry.macKeyGroups.entries()) {
          expect(keys.length, `${entry.id} macKeyGroups[${groupIndex}]`).toBe(
            entry.keyGroups[groupIndex].length,
          );
          for (const token of keys) {
            expect(token.trim(), `${entry.id} macKeyGroups[${groupIndex}] token`).not.toBe("");
          }
        }
      }
    }
  });

  it("分组、分类与条目导出保持一致", () => {
    expect(shortcutGroups.map((group) => group.id)).toEqual(CATEGORY_IDS);
    expect(shortcutCategories).toEqual(
      shortcutGroups.map(({ id, label, description }) => ({ id, label, description })),
    );
    expect(shortcutCategories.map((category) => category.id)).toEqual(CATEGORY_IDS);
    expect(shortcutEntries).toEqual(shortcutGroups.flatMap((group) => group.items));
    expect(totalShortcutCount).toBe(shortcutEntries.length);
    expect(totalShortcutCount).toBeGreaterThanOrEqual(keybindings.length);

    expect(totalShortcutCount).toBe(39);
    expect(shortcutGroups.map((group) => [group.id, group.items.length])).toEqual([
      ["general", 12],
      ["files", 4],
      ["explorer", 12],
      ["git", 5],
      ["panels", 6],
    ]);

    for (const group of shortcutGroups) {
      expect(group.label.trim(), `${group.id} label`).not.toBe("");
      expect(group.description.trim(), `${group.id} description`).not.toBe("");
      expect(group.items.length, `${group.id} items`).toBeGreaterThan(0);
      for (const entry of group.items) {
        expect(entry.category, `${entry.id} category`).toBe(group.id);
      }
    }

    const flattenedIds = shortcutGroups.flatMap((group) => group.items.map((entry) => entry.id));
    expect(new Set(flattenedIds).size, "每条目录条目只能出现在一个分组中").toBe(flattenedIds.length);
    expect(flattenedIds).toEqual(shortcutEntries.map((entry) => entry.id));

    expect(shortcutGroups.find((group) => group.id === "files")!.note).toContain("CodeMirror");
    expect(shortcutGroups.find((group) => group.id === "explorer")!.description).toBe(
      "目录/文件名搜索与文件树快捷键（作用域见标注）",
    );
    expect(shortcutGroups.find((group) => group.id === "explorer")!.note).toContain("首字母");
  });

  it("登记组件自行处理的快捷键，且不占用 keybindings 命令 ID", () => {
    const bindingIds = new Set(keybindings.map((binding) => binding.id));
    const referenceEntries = shortcutEntries.filter((entry) => !entry.commandId);
    expect(referenceEntries.length).toBeGreaterThan(0);

    const expectedReferenceIds = [
      "command-palette",
      "workspace.jump",
      "tabs.cycle",
      "tab.close",
      "dismiss-overlay",
      "find.match",
      "explorer.select-all",
      "explorer.open",
      "explorer.move",
      "explorer.expand-collapse",
      "explorer.home-end",
      "changes.navigate",
      "conflict.navigate",
      "picker.move",
      "palette.page",
      "picker.confirm",
      "palette.category",
      "palette.disabled",
      "palette.focus",
    ];
    expect(referenceEntries.map((entry) => entry.id)).toEqual(expect.arrayContaining(expectedReferenceIds));
    expect(shortcutEntries.some((entry) => entry.id === "command-palette-double-shift")).toBe(false);
    expect(referenceEntries.map((entry) => entry.id)).not.toContain("command-palette-double-shift");
    for (const entry of referenceEntries) {
      expect(bindingIds.has(entry.id), `${entry.id} 不应与 keybindings 命令同名`).toBe(false);
    }

    expect(entryById("command-palette").category).toBe("general");
    expect(entryById("command-palette").title).toBe("打开命令面板");
    expect(entryById("command-palette").description).toBe("连续轻按两次 Shift，快速打开命令面板");
    expect(entryById("command-palette").keyGroups).toEqual([["Shift", "Shift"]]);
    expect(entryById("command-palette").keywords).toEqual(
      expect.arrayContaining(["双击", "双 Shift", "命令面板", "double shift"]),
    );
    expect(entryById("workspace.jump").keyGroups).toEqual([["Alt", "1…9"]]);
    expect(entryById("tabs.cycle").keyGroups).toEqual([["Ctrl", "PageDown"], ["Ctrl", "PageUp"]]);
    expect(entryById("tab.close").keyGroups).toEqual([["Ctrl", "W"]]);
    expect(entryById("dismiss-overlay").keyGroups).toEqual([["Esc"]]);

    expect(entryById("find.match").category).toBe("files");
    expect(entryById("find.match").keyGroups).toEqual([["F3"], ["Shift", "F3"]]);

    expect(entryById("explorer.select-all").keyGroups).toEqual([["Ctrl", "A"]]);
    expect(entryById("explorer.open").keyGroups).toEqual([["Enter"]]);
    expect(entryById("explorer.move").category).toBe("explorer");
    expect(entryById("explorer.move").keyGroups).toEqual([["↑"], ["↓"]]);
    expect(entryById("explorer.expand-collapse").keyGroups).toEqual([["→"], ["←"]]);
    expect(entryById("explorer.home-end").keyGroups).toEqual([["Home"], ["End"]]);

    expect(entryById("changes.navigate").category).toBe("git");
    expect(entryById("changes.navigate").keyGroups).toEqual([["Alt", "↑"], ["Alt", "↓"]]);
    expect(entryById("conflict.navigate").keyGroups).toEqual([["F7"], ["Shift", "F7"]]);

    expect(entryById("picker.move").category).toBe("panels");
    expect(entryById("picker.move").keyGroups).toEqual([["↑"], ["↓"]]);
    expect(entryById("palette.page").keyGroups).toEqual([["PageDown"], ["PageUp"]]);
    expect(entryById("picker.confirm").keyGroups).toEqual([["Enter"]]);
    expect(entryById("palette.category").keyGroups).toEqual([["Alt", "↑"], ["Alt", "↓"]]);
    expect(entryById("palette.disabled").keyGroups).toEqual([["Shift", "Enter"]]);
    expect(entryById("palette.focus").keyGroups).toEqual([["Tab"]]);
  });
});

describe("快捷键搜索、分类与计数", () => {
  it("中文功能词命中对应条目，多词按交集匹配且忽略大小写", () => {
    expect(matchedIds("保存")).toEqual(["file.save", "file.saveAll"]);
    expect(matchedIds("保存 全部")).toEqual(["file.saveAll"]);
    expect(matchedIds("文件 保存")).toEqual(["file.save", "file.saveAll"]);
    expect(matchedIds("提交")).toEqual(["git.commit"]);
    expect(matchedIds("切换分支")).toEqual(["git.checkout"]);
    expect(matchedIds("重命名")).toEqual(["explorer.rename"]);
    expect(matchedIds("搜索目录或文件名")).toEqual(["explorer.search"]);
    expect(matchedIds("目录 文件名")).toEqual(["explorer.search"]);
    expect(matchedIds("永久删除")).toEqual(["explorer.deletePermanent"]);
    expect(matchedIds("放大")).toEqual(["view.zoomIn"]);
    expect(matchedIds("查找 正则")).toEqual(["view.searchFiles", "view.findInFile"]);
    expect(matchedIds("查找 对比")).toEqual(["view.findInFile"]);
    expect(matchedIds("SAVE")).toEqual(["file.save", "file.saveAll"]);
    expect(matchedIds("  save   文件 ")).toEqual(["file.save", "file.saveAll"]);

    // 分类名称同样参与搜索。
    const gitGroup = shortcutGroups.find((group) => group.id === "git")!;
    expect(matchedIds("Git 与冲突")).toEqual(gitGroup.items.map((entry) => entry.id));
  });

  it("按键组合可搜索，并支持大小写与前后空白", () => {
    // 命令面板唯一快捷键是 Shift+Shift；旧 Ctrl+Shift+P 不再命中任何条目。
    expect(matchedIds("Ctrl+Shift+P")).toEqual([]);
    expect(matchedIds("ctrl+shift+p")).toEqual([]);
    expect(matchedIds("  CTRL+SHIFT+P  ")).toEqual([]);
    expect(matchedIds("Ctrl + Shift + P")).toEqual([]);
    expect(matchedIds("Shift+Shift")).toEqual(["command-palette"]);
    expect(matchedIds("shift+shift")).toEqual(["command-palette"]);
    expect(matchedIds("  Shift + Shift  ")).toEqual(["command-palette"]);
    // 新增 explorer.search：Ctrl+Shift+E 支持大小写、空白与带空格写法。
    expect(matchedIds("Ctrl+Shift+E")).toEqual(["explorer.search"]);
    expect(matchedIds("ctrl+shift+e")).toEqual(["explorer.search"]);
    expect(matchedIds("  CTRL+SHIFT+E  ")).toEqual(["explorer.search"]);
    expect(matchedIds("Ctrl + Shift + E")).toEqual(["explorer.search"]);
    expect(matchedIds("Ctrl+S")).toEqual(["file.save"]);
    expect(matchedIds("Ctrl + S")).toEqual(["file.save"]);
    expect(matchedIds("Ctrl+S 保存")).toEqual(["file.save"]);
    expect(matchedIds("Ctrl+Shift+S")).toEqual(["file.saveAll"]);
    expect(matchedIds("Ctrl S")).toEqual(["file.save"]);
    expect(matchedIds("Ctrl Shift P")).toEqual([]);
    expect(matchedIds("Ctrl Shift E")).toEqual(["explorer.search"]);
    expect(matchedIds("Shift Shift")).toEqual(["command-palette"]);
    expect(matchedIds("Shift Tab")).toEqual(["workspace.prev"]);
    expect(matchedIds("Alt Up")).toEqual(["changes.navigate", "palette.category"]);
    expect(matchedIds("Ctrl Shift P", "all", "macos")).toEqual([]);
    expect(matchedIds("Cmd Shift P", "all", "macos")).toEqual([]);
    expect(matchedIds("Cmd Shift E", "all", "macos")).toEqual(["explorer.search"]);
    expect(matchedIds("Shift Shift", "all", "macos")).toEqual(["command-palette"]);
    expect(matchedIds("Cmd S", "all", "macos")).toEqual(["file.save"]);
    expect(matchedIds("Ctrl+B")).toEqual(["git.checkout"]);
    expect(matchedIds("Ctrl+Enter")).toEqual(["git.commit"]);
    expect(matchedIds("F2")).toEqual(["explorer.rename"]);
    expect(matchedIds("Shift+F3")).toEqual(["find.match"]);
    expect(matchedIds("Esc")).toEqual(["dismiss-overlay"]);
    expect(matchedIds("Ctrl+PageDown")).toEqual(["tabs.cycle"]);
    expect(matchedIds("Alt+↑")).toEqual(["changes.navigate", "palette.category"]);
    expect(matchedIds("↑")).toEqual([
      "explorer.move",
      "changes.navigate",
      "picker.move",
      "palette.category",
    ]);

    // 键名别名与连续子序列：Ctrl+Return、Alt+Up、Shift+Del、Ctrl+Plus/Minus、Shift+Tab。
    expect(matchedIds("Ctrl+Return")).toEqual(["git.commit"]);
    expect(matchedIds("Alt+Up")).toEqual(["changes.navigate", "palette.category"]);
    expect(matchedIds("Shift+Del")).toEqual(["explorer.deletePermanent"]);
    expect(matchedIds("Ctrl+Plus")).toEqual(["view.zoomIn"]);
    expect(matchedIds("Ctrl+=")).toEqual(["view.zoomIn"]);
    expect(matchedIds("Ctrl+Minus")).toEqual(["view.zoomOut"]);
    expect(matchedIds("Shift+Tab")).toEqual(["workspace.prev"]);
    // 工作区跳转的 1…9 支持具体数字。
    expect(matchedIds("Alt+1")).toEqual(["workspace.jump"]);

    expect(shortcutMatchesQuery(entryById("command-palette"), "命令 面板")).toBe(true);
    expect(shortcutMatchesQuery(entryById("command-palette"), "Shift+Shift")).toBe(true);
    expect(shortcutMatchesQuery(entryById("command-palette"), "Ctrl+Shift+P")).toBe(false);
    expect(shortcutMatchesQuery(entryById("explorer.search"), "Ctrl+Shift+E")).toBe(true);
    expect(shortcutMatchesQuery(entryById("command-palette"), "命令 zzz")).toBe(false);
  });

  it("分类筛选返回对应分组，查询与分类取交集，空白查询不过滤", () => {
    const all = filterShortcutGroups(shortcutGroups, "", "all");
    expect(all.map((group) => group.id)).toEqual(CATEGORY_IDS);
    expect(all.flatMap((group) => group.items)).toHaveLength(totalShortcutCount);

    for (const category of CATEGORY_IDS) {
      const filtered = filterShortcutGroups(shortcutGroups, "", category);
      const source = shortcutGroups.find((group) => group.id === category)!;
      expect(filtered.map((group) => group.id), category).toEqual([category]);
      expect(filtered[0].items.map((entry) => entry.id), category).toEqual(
        source.items.map((entry) => entry.id),
      );
      expect(filtered[0].label, category).toBe(source.label);
      expect(filtered[0].note, category).toBe(source.note);
    }

    expect(matchedIds("分支", "git")).toEqual(["git.checkout"]);
    expect(matchedIds("Ctrl+Shift+E", "explorer")).toEqual(["explorer.search"]);
    expect(matchedIds("搜索目录或文件名", "explorer")).toEqual(["explorer.search"]);
    expect(matchedIds("Ctrl+Shift+E", "general")).toEqual([]);
    expect(matchedIds("Shift+Shift", "general")).toEqual(["command-palette"]);
    expect(matchedIds("Shift+Shift", "explorer")).toEqual([]);
    expect(matchedIds("保存", "files")).toEqual(["file.save", "file.saveAll"]);
    expect(matchedIds("查找 正则", "files")).toEqual(["view.findInFile"]);
    expect(matchedIds("保存", "git")).toEqual([]);
    expect(matchedIds("分支", "files")).toEqual([]);

    const whitespace = filterShortcutGroups(shortcutGroups, "   \t ", "all");
    expect(whitespace.map((group) => group.id)).toEqual(CATEGORY_IDS);
    expect(whitespace.flatMap((group) => group.items)).toHaveLength(totalShortcutCount);
    expect(filterShortcutGroups(shortcutGroups, "   ", "git")[0].id).toBe("git");
  });

  it("无结果时返回空列表与全零计数", () => {
    expect(matchedIds("完全不存在的内容")).toEqual([]);
    expect(filterShortcutGroups(shortcutGroups, "完全不存在的内容", "all")).toEqual([]);
    expect(filterShortcutGroups(shortcutGroups, "保存", "explorer")).toEqual([]);
    expect(countShortcutMatches(shortcutGroups, "完全不存在的内容")).toEqual(EMPTY_COUNTS);

    // 旧命令面板快捷键在 Windows 与 macOS 下都不再命中任何条目。
    expect(matchedIds("Ctrl+Shift+P")).toEqual([]);
    expect(matchedIds("Ctrl+Shift+P", "all", "macos")).toEqual([]);
    expect(matchedIds("Cmd+Shift+P", "all", "macos")).toEqual([]);
    expect(countShortcutMatches(shortcutGroups, "Ctrl+Shift+P")).toEqual(EMPTY_COUNTS);
    expect(countShortcutMatches(shortcutGroups, "Cmd+Shift+P", "macos")).toEqual(EMPTY_COUNTS);
  });

  it("countShortcutMatches 返回各分类与全部匹配数", () => {
    const expected: Record<ShortcutCategoryFilter, number> = { ...EMPTY_COUNTS };
    expected.all = totalShortcutCount;
    for (const group of shortcutGroups) expected[group.id] = group.items.length;

    expect(expected, "目录固定为 39 条：12/4/12/5/6").toEqual({
      all: 39,
      general: 12,
      files: 4,
      explorer: 12,
      git: 5,
      panels: 6,
    });
    expect(countShortcutMatches(shortcutGroups, "")).toEqual(expected);
    expect(countShortcutMatches(shortcutGroups, "   ")).toEqual(expected);

    expect(countShortcutMatches(shortcutGroups, "保存")).toEqual({
      all: 2,
      general: 0,
      files: 2,
      explorer: 0,
      git: 0,
      panels: 0,
    });
    expect(countShortcutMatches(shortcutGroups, "提交")).toEqual({
      all: 1,
      general: 0,
      files: 0,
      explorer: 0,
      git: 1,
      panels: 0,
    });
    expect(countShortcutMatches(shortcutGroups, "Ctrl+S")).toEqual({
      all: 1,
      general: 0,
      files: 1,
      explorer: 0,
      git: 0,
      panels: 0,
    });
    expect(countShortcutMatches(shortcutGroups, "Alt+Up")).toEqual({
      all: 2,
      general: 0,
      files: 0,
      explorer: 0,
      git: 1,
      panels: 1,
    });
    expect(countShortcutMatches(shortcutGroups, "↑")).toEqual({
      all: 4,
      general: 0,
      files: 0,
      explorer: 1,
      git: 1,
      panels: 2,
    });
    expect(countShortcutMatches(shortcutGroups, "Ctrl+Shift+E")).toEqual({
      all: 1,
      general: 0,
      files: 0,
      explorer: 1,
      git: 0,
      panels: 0,
    });
    expect(countShortcutMatches(shortcutGroups, "Shift+Shift")).toEqual({
      all: 1,
      general: 1,
      files: 0,
      explorer: 0,
      git: 0,
      panels: 0,
    });
    expect(countShortcutMatches(shortcutGroups, "Ctrl+Shift+P")).toEqual(EMPTY_COUNTS);
  });
});

describe("平台键位", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("formatShortcutKey 仅将 Ctrl / Alt 映射为 Cmd / Option", () => {
    expect(formatShortcutKey("Ctrl", "macos")).toBe("Cmd");
    expect(formatShortcutKey("Alt", "macos")).toBe("Option");
    expect(formatShortcutKey("Shift", "macos")).toBe("Shift");
    expect(formatShortcutKey("Enter", "macos")).toBe("Enter");
    expect(formatShortcutKey("F2", "macos")).toBe("F2");
    expect(formatShortcutKey("Ctrl", "windows-linux")).toBe("Ctrl");
    expect(formatShortcutKey("Alt", "windows-linux")).toBe("Alt");
    expect(formatShortcutKey("Delete", "windows-linux")).toBe("Delete");
  });

  it("formatShortcutKeyGroups 保留分组结构并转换键帽", () => {
    expect(formatShortcutKeyGroups([["Ctrl", "Shift", "E"]], "macos")).toEqual([["Cmd", "Shift", "E"]]);
    expect(formatShortcutKeyGroups([["Shift", "Shift"]], "macos")).toEqual([["Shift", "Shift"]]);
    expect(formatShortcutKeyGroups([["Alt", "↑"], ["Alt", "↓"]], "macos")).toEqual([
      ["Option", "↑"],
      ["Option", "↓"],
    ]);
    expect(formatShortcutKeyGroups([["Ctrl", "PageDown"], ["Ctrl", "PageUp"]], "windows-linux")).toEqual([
      ["Ctrl", "PageDown"],
      ["Ctrl", "PageUp"],
    ]);
    expect(formatShortcutKeyGroups([], "macos")).toEqual([]);
  });

  it("shortcutPlatformLabel 返回平台标签", () => {
    expect(shortcutPlatformLabel("macos")).toBe("macOS 键位");
    expect(shortcutPlatformLabel("windows-linux")).toBe("Windows / Linux 键位");
  });

  it("getShortcutKeyGroups 在 macOS 下优先采用 macKeyGroups 覆盖，其余键位自动转换", () => {
    expect(getShortcutKeyGroups(commandEntry("workspace.next"), "windows-linux")).toEqual([["Ctrl", "Tab"]]);
    expect(getShortcutKeyGroups(commandEntry("workspace.next"), "macos")).toEqual([["Ctrl", "Tab"]]);
    expect(getShortcutKeyGroups(commandEntry("workspace.prev"), "macos")).toEqual([["Ctrl", "Shift", "Tab"]]);
    expect(getShortcutKeyGroups(commandEntry("explorer.copy"), "macos")).toEqual([["Ctrl", "C"]]);
    expect(getShortcutKeyGroups(commandEntry("explorer.cut"), "macos")).toEqual([["Ctrl", "X"]]);
    expect(getShortcutKeyGroups(commandEntry("explorer.paste"), "macos")).toEqual([["Ctrl", "V"]]);
    expect(getShortcutKeyGroups(entryById("tab.close"), "macos")).toEqual([["Ctrl", "W"]]);
    expect(getShortcutKeyGroups(entryById("explorer.select-all"), "macos")).toEqual([["Ctrl", "A"]]);
    expect(getShortcutKeyGroups(entryById("command-palette"), "windows-linux")).toEqual([["Shift", "Shift"]]);
    expect(getShortcutKeyGroups(entryById("command-palette"), "macos")).toEqual([["Shift", "Shift"]]);
    expect(getShortcutKeyGroups(commandEntry("explorer.search"), "windows-linux")).toEqual([["Ctrl", "Shift", "E"]]);
    expect(getShortcutKeyGroups(commandEntry("explorer.search"), "macos")).toEqual([["Cmd", "Shift", "E"]]);
    expect(getShortcutKeyGroups(commandEntry("file.save"), "macos")).toEqual([["Cmd", "S"]]);
    expect(getShortcutKeyGroups(entryById("workspace.jump"), "macos")).toEqual([["Option", "1…9"]]);
    expect(getShortcutKeyGroups(entryById("changes.navigate"), "macos")).toEqual([
      ["Option", "↑"],
      ["Option", "↓"],
    ]);

    const overridden = shortcutEntries.filter((entry) => entry.macKeyGroups);
    expect(overridden.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([
        "workspace.next",
        "workspace.prev",
        "explorer.copy",
        "explorer.cut",
        "explorer.paste",
        "tab.close",
        "explorer.select-all",
      ]),
    );
    for (const entry of overridden) {
      expect(entry.macKeyGroups!.length, entry.id).toBe(entry.keyGroups.length);
    }
  });

  it("detectShortcutPlatform 根据 navigator 指纹识别 macOS", () => {
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      platform: "MacIntel",
    });
    expect(detectShortcutPlatform()).toBe("macos");

    vi.stubGlobal("navigator", { userAgent: "", platform: "MacIntel" });
    expect(detectShortcutPlatform()).toBe("macos");

    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" });
    expect(detectShortcutPlatform()).toBe("macos");

    vi.stubGlobal("navigator", { userAgent: "", userAgentData: { platform: "macOS" } });
    expect(detectShortcutPlatform()).toBe("macos");
  });

  it("detectShortcutPlatform 对 Windows / Linux 与缺失 navigator 回退到 Windows / Linux", () => {
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      platform: "Win32",
    });
    expect(detectShortcutPlatform()).toBe("windows-linux");

    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" });
    expect(detectShortcutPlatform()).toBe("windows-linux");

    vi.stubGlobal("navigator", undefined);
    expect(detectShortcutPlatform()).toBe("windows-linux");
  });

  it("macOS 平台下 Cmd / Option 组合可搜索，并保留 Ctrl 原始写法", () => {
    const palette = entryById("command-palette");
    const explorerSearch = commandEntry("explorer.search");

    // 命令面板改为 Shift+Shift：macOS 与 Windows / Linux 都可搜索；旧 Cmd+Shift+P / Ctrl+Shift+P 均无结果。
    expect(shortcutMatchesQuery(palette, "Shift+Shift", "macos")).toBe(true);
    expect(shortcutMatchesQuery(palette, "Cmd+Shift+P", "macos")).toBe(false);
    expect(shortcutMatchesQuery(palette, "Ctrl+Shift+P", "macos")).toBe(false);
    expect(shortcutMatchesQuery(palette, "Cmd+Shift+P", "windows-linux")).toBe(false);
    expect(shortcutMatchesQuery(explorerSearch, "Cmd+Shift+E", "macos")).toBe(true);
    expect(shortcutMatchesQuery(explorerSearch, "Ctrl+Shift+E", "macos")).toBe(true);
    expect(shortcutMatchesQuery(explorerSearch, "Cmd+Shift+E", "windows-linux")).toBe(false);

    expect(matchedIds("Shift+Shift", "all", "macos")).toEqual(["command-palette"]);
    expect(matchedIds("Shift+Shift", "all", "windows-linux")).toEqual(["command-palette"]);
    expect(matchedIds("Cmd+Shift+E", "all", "macos")).toEqual(["explorer.search"]);
    expect(matchedIds("Ctrl+Shift+E", "all", "macos")).toEqual(["explorer.search"]);
    expect(matchedIds("Cmd+Shift+E", "all", "windows-linux")).toEqual([]);
    expect(matchedIds("Cmd+Shift+P", "all", "macos")).toEqual([]);
    expect(matchedIds("Ctrl+Shift+P", "all", "macos")).toEqual([]);
    expect(matchedIds("Cmd+B", "all", "macos")).toEqual(["git.checkout"]);
    expect(matchedIds("Cmd+S", "all", "macos")).toEqual(["file.save"]);
    expect(matchedIds("Ctrl+S", "all", "macos")).toEqual(["file.save"]);
    expect(matchedIds("Cmd+Shift+S", "all", "macos")).toEqual(["file.saveAll"]);
    expect(matchedIds("Option+9", "all", "macos")).toEqual(["workspace.jump"]);
    expect(matchedIds("Ctrl+Tab", "all", "macos")).toEqual(["workspace.next"]);
    expect(matchedIds("Ctrl+Shift+Tab", "all", "macos")).toEqual(["workspace.prev"]);
    // macOS 上工作区切换仍使用 Ctrl+Tab，不能按 Cmd+Tab 命中。
    expect(matchedIds("Cmd+Tab", "all", "macos")).toEqual([]);
    expect(shortcutMatchesQuery(commandEntry("workspace.next"), "Cmd+Tab", "macos")).toBe(false);
    expect(shortcutMatchesQuery(commandEntry("workspace.next"), "Ctrl+Tab", "macos")).toBe(true);
    // 资源管理器复制/剪切/粘贴、全选与关闭标签页保留 Ctrl 组合。
    expect(matchedIds("Cmd+C", "all", "macos")).toEqual([]);
    expect(matchedIds("Ctrl+C", "all", "macos")).toEqual(["explorer.copy"]);
    expect(matchedIds("Ctrl+X", "all", "macos")).toEqual(["explorer.cut"]);
    expect(matchedIds("Ctrl+V", "all", "macos")).toEqual(["explorer.paste"]);
    expect(matchedIds("Ctrl+A", "all", "macos")).toEqual(["explorer.select-all"]);
    expect(matchedIds("Ctrl+W", "all", "macos")).toEqual(["tab.close"]);
    expect(matchedIds("Option+↑", "all", "macos")).toEqual(["changes.navigate", "palette.category"]);
    expect(matchedIds("Option+↑", "all", "windows-linux")).toEqual([]);
    expect(matchedIds("Cmd+Shift+P", "all", "windows-linux")).toEqual([]);
    expect(matchedIds("Ctrl+Shift+P", "all", "windows-linux")).toEqual([]);
  });
});
