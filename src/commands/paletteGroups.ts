import { AppWindow, Archive, Blocks, Files, GitBranch, GitCommitHorizontal, List, Search, Tags, Terminal, Upload, Wrench } from "lucide-react";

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

export type PaletteGroupId = (typeof paletteGroups)[number]["id"];
/** 分类不再常驻侧栏；默认全局搜索，分类只作为可选过滤。 */
export type PaletteCategoryId = PaletteGroupId | "all";

export const paletteFilterShortcut = { id: "all", label: "全部命令", icon: List } as const;

export const commonCommandIds = [
  "workspace.open", "workspace.catalog", "git.revealInSideBar", "git.commit",
  "git.sync", "git.pull", "git.push", "git.checkout", "git.viewHistory", "git.stash",
] as const;

export function paletteGroupLabel(group: PaletteGroupId = "other"): string {
  return paletteGroups.find(item => item.id === group)?.label ?? "其他";
}
