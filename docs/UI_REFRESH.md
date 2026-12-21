# 隙光 UI 柔光主题规范

目标：让界面**简单、圆润**。选中 / 激活态**不再使用蓝色高亮**，而是用中性色的明度差体现。

## 色彩

全局 token 在 `src/index.css` 的 `@theme` 中：

| 用途 | Token | 色值 |
| --- | --- | --- |
| 窗口画布 | `vsc-canvas` | `#131518` |
| 标题栏 / 侧栏底 | `vsc-titlebar` / `vsc-sidebar` | `#15171b` / `#1a1d22` |
| 编辑区 | `vsc-editor` | `#1e2226` |
| 浮层 / 菜单 | `vsc-elevated` | `#272b31` |
| 输入框 | `vsc-input` | `#2b3037` |
| 悬停 | `vsc-hover` | `#2d3239` |
| **选中** | `vsc-selection` | `#3a424c` |
| **选中（更强）** | `vsc-selection-strong` | `#414a55` |
| 边框 | `vsc-border` / `vsc-border-strong` / `vsc-border-menu` | `#2a3037` / `#39414b` / `#49525d` |
| 正文 | `vsc-fg` | `#d4d9df` |
| 次要文字 | `vsc-fg-muted` | `#99a2ad` |
| 最弱文字 | `vsc-fg-dim` | `#7f8995` |
| 强调色（仅主操作、链接、焦点） | `vsc-accent` | `#3f8f68` |
| 强调色悬停 | `vsc-accent-hover` | `#357a59` |
| 强调淡底 | `vsc-accent-soft` | `#243d31` |
| 强调前景文字 | `vsc-accent-fg` | `#93d2ae` |

Git 语义色保持：新增 `#73c991`、修改 `#e2c08d`、删除 `#c74e39`、冲突 `#e46767`、危险 `#f14c4c`。

### 选中态规则（重点）

- 列表行 / 树节点 / 菜单项 / 标签 / 分段筛选的选中态：`bg-[#3a424c] text-[#f4f6f8]`（必要时 `ring-1 ring-inset ring-white/5`），**不要**用 `bg-[#3f8f68]`、`bg-[#3f8f68]/25`、`border-[#3f8f68]` 充当选中高亮。
- 悬停：`hover:bg-[#2d3239]`（不要用旧的 `#3a424c` 大色块做 hover）。
- 强调绿 `#3f8f68` 只用于：主按钮底色、焦点环、链接文字、运行状态小点。
- 选中态即使保留细边，也应为中性色（`border-white/10` 等）。

## 圆角尺度

`@theme` 已定义：`--radius-control: 8px`、`--radius-card: 12px`、`--radius-panel: 14px`、`--radius-dialog: 16px`。
Tailwind v4：`rounded-lg = 8px`、`rounded-xl = 12px`、`rounded-2xl = 16px`（全局 codemod 已把旧的 2/3/4px 圆角上调）。
新写的样式请沿用：控件 8px、卡片 / 菜单 12px、对话框 16px、小徽标可 `rounded-full`。

## 简洁化

- 能靠一层底色差区分的层级，就不再加第二条分割线 / 第二层边框。
- 重复的硬边框按钮优先去掉边框，改为 hover 底色；主操作保留实底强调色。
- 不要改变任何文案、`aria-label`、`role`、`data-*`、键盘行为与 DOM 语义（回归测试依赖它们）。
- 不要改动无关的 diff / 语法高亮语义色。
- 不要修改 `src/index.css`、`src/App.tsx`（由主智能体负责）。

## 落地结果（2026-12-20）

- 全局主题：`src/index.css` 改为「柔光」石墨底色 + 鼠尾草绿强调；选中态统一用 `#3a424c` 中性抬升块 + 亮文字，不再使用蓝色高亮；焦点、链接、主操作保留强调绿。
- 圆角尺度：覆盖 Tailwind 半径 token 为绝对像素（8 / 12 / 16），并在 63 个源文件中执行了配色与圆角 codemod；主壳改为圆角「岛状」布局（标题栏、导航、侧栏、编辑区各自成块）。
- 模块打磨：源代码管理 / Stash、文件浏览 / 仓库、提交历史 / 统计、diff / 编辑器、命令面板 / QuickPick、各类对话框 / 更新弹层、搜索 / 脚本 / 终端全部覆盖。
- 验证：`tsc --noEmit`、`vite build` 通过；Vitest 40 文件 / 325 项通过（1 skipped）；Playwright 全量 130 passed / 1 skipped，另有 5 项为 macOS 下 `Control+Z` 既有的环境失败（与本轮无关）。
- 回归测试 `tests/terminal-workspace.pw.ts` 中工作区激活态的 class 断言随新选中色同步更新。
