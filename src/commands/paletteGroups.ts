import { AppWindow, Archive, Blocks, Clock, Files, GitBranch, GitCommitHorizontal, List, Search, Tags, Terminal, Upload, Wrench } from "lucide-react";

/** 展示分类独立于旧 category；命令 ID 与菜单调用不受影响。 */
export const paletteGroups = [
  { id: "workspace", label: "仓库与工作区", icon: Blocks },
  { id: "files", label: "文件与搜索", icon: Search },
  { id: "changes", label: "变更与暂存", icon: Files },
  { id: "commits", label: "提交与历史", icon: GitCommitHorizontal },
  { id: "branches", label: "分支与合并", icon: GitBranch },
  { id: "remote", label: "远程同步", icon: Upload },
  { id: "stash", label: "储藏", icon: Archive },
  { id: "tags", label: "标签", icon: Tags },
  { id: "scripts", label: "项目脚本", icon: Terminal },
  { id: "app", label: "应用", icon: AppWindow },
  { id: "other", label: "其他", icon: Wrench },
] as const;

/** 精简左侧入口；其余分组的命令仍可从全部命令和搜索访问。 */
export const paletteSidebarGroups = paletteGroups.filter(group =>
  !["files", "changes", "stash", "tags", "scripts", "app"].includes(group.id));

export type PaletteGroupId = (typeof paletteGroups)[number]["id"];
export type PaletteCategoryId = PaletteGroupId | "recent" | "all";

export const paletteShortcuts = [
  { id: "recent", label: "最近使用", icon: Clock },
  { id: "all", label: "全部命令", icon: List },
] as const;

export const commonCommandIds = [
  "workspace.open", "workspace.catalog", "git.revealInSideBar", "git.commit",
  "git.sync", "git.pull", "git.push", "git.checkout", "git.viewHistory", "git.stash",
] as const;

export function paletteGroupLabel(group: PaletteGroupId = "other"): string {
  return paletteGroups.find(item => item.id === group)?.label ?? "其他";
}
