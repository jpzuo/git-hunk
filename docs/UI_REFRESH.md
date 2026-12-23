# 隙光 UI 柔光主题规范

目标：让界面**简单、圆润、耐看**。选中 / 激活态不用蓝色高亮，而是用中性色的明度差体现。

## 双主题

- **深色（默认）**：中性石墨基底 + 鼠尾草绿强调色。
- **亮色（暖纸柔光）**：燕麦纸底 `#faf5ec` / `#f4eee3` + 深暖墨正文 `#39322a` / `#241f19` + 低饱和鼠尾草绿 `#3f7353`，参考主流 Agent 应用的暖纸低眩光配色；不使用纯白背景、纯黑正文或纯白/纯黑半透明叠加。
- **跟随系统**：`system` 模式订阅 `prefers-color-scheme` 实时解析。

外观偏好保存在 `localStorage["git-hunk.theme"]`（`dark` / `light` / `system`，缺失或非法值回退 `dark`），由“系统设置 → 外观”修改，立即生效，无需保存按钮。启动脚本先于应用渲染设置 `data-theme`，避免亮色偏好下启动闪黑。

## 色彩 token

全局 token 在 `src/index.css` 的 `@theme` 中定义深色默认值，亮色在 `:root[data-theme="light"]` 中覆盖。组件只使用带语义的 token 工具类（如 `bg-vsc-elevated`、`text-vsc-fg-muted`、`border-vsc-border`、`shadow-vsc-dialog`），不要在组件里写裸 hex、rgb、`text-white`、`bg-black/50` 等。

| 用途 | Token | 深色 | 亮色（暖纸） |
| --- | --- | --- | --- |
| 窗口外底 | `vsc-canvas` | `#131518` | `#e9e1d2` |
| 标题栏 / 侧栏 / 面板 | `vsc-titlebar` / `vsc-sidebar` / `vsc-panel` | `#15171b` / `#1a1d22` / `#1d2024` | `#f4eee3` |
| 编辑区 | `vsc-editor` | `#1e2226` | `#faf5ec` |
| 浮层 / 菜单 / 输入框 | `vsc-elevated` / `vsc-input` | `#272b31` / `#2b3037` | `#fcf8f1` / `#fdf9f2` |
| 内凹底 | `vsc-inset` | `#17191d` | `#ede5d7` |
| 悬停 / 中性选中 | `vsc-hover` / `vsc-selection` | `#2d3239` / `#3a424c` | `#ece4d6` / `#e1d9c8` |
| 边框 | `vsc-border` / `strong` / `menu` | `#2a3037` / `#39414b` / `#49525d` | `#d9cebb` / `#c5b8a3` / `#ad9e87` |
| 正文 / 亮字 / 次要 / 最弱 | `vsc-fg` / `bright` / `muted` / `dim` | `#d4d9df` / `#ffffff` / `#99a2ad` / `#7f8995` | `#39322a` / `#241f19` / `#665c50` / `#6d6153` |
| 强调 / 悬停 / 淡底 / 强调字 | `vsc-accent` / `hover` / `soft` / `fg` | `#3f8f68` / `#357a59` / `#243d31` / `#93d2ae` | `#3f7353` / `#326046` / `#dfe8d8` / `#2b5b3d` |
| Git 新增 / 修改 / 删除 / 冲突 | `vsc-git-added` / `modified` / `deleted` / `conflict` | `#73c991` / `#e2c08d` / `#c74e39` / `#e46767` | `#3f784d` / `#8a6321` / `#a54d3d` / `#a43b30` |
| 危险 / 错误字 | `vsc-danger` / `danger-fg` | `#f14c4c` / `#f48771` | `#a63f32` / `#862d23` |

另有成组的专用 token：diff/merge 背景（`vsc-diff-add`、`diff-del`、`diff-mod`、`diff-conflict` 及 word/gutter）、搜索命中（`vsc-find-*`）、遮罩与阴影（`vsc-backdrop`、`shadow-vsc-*`）、16 色 ANSI（`vsc-ansi-*`）、图表序列（`vsc-chart-1..7`）、语言图标（`vsc-lang-*`）。亮色关键正文与控件配对至少满足 WCAG AA。

## 选中态规则（重点）

- 列表行 / 树节点 / 菜单项 / 标签 / 分段筛选的选中态：`bg-vsc-selection text-vsc-fg-bright`（必要时 `ring-1 ring-inset ring-vsc-fg-bright/5`），**不要**用 `bg-vsc-accent` 充当选中高亮。
- 悬停：`hover:bg-vsc-hover`（不要用选中色大块做 hover）。
- 强调绿只用于：主按钮底色、焦点环、链接文字、运行状态小点。主按钮上的文字用 `text-vsc-fg-on-accent`，危险实色按钮用 `text-vsc-fg-on-danger`，状态实色徽标用 `text-vsc-fg-on-status`。
- 半透明叠层用 `vsc-fg-bright/<透明度>`（如 `border-vsc-fg-bright/10`、`bg-vsc-fg-bright/5`），它会随主题反转；不要写回 `white/10`、`black/20`。大遮罩用 `bg-vsc-backdrop`。

## 非 CSS 渲染面

- **Shiki 语法高亮**：深色 `dark-plus`；亮色使用经暖纸色板校正的柔和语法主题。worker 返回同时带有浅/深两套颜色的 token，通过 `--shiki-light` / `--shiki-dark` 和内联 `.shiki-token` 类切换，不重新分词。
- **CodeMirror**：编辑器主题颜色引用 CSS 变量，`EditorView.darkTheme` 通过 Compartment 随主题重配，不重建编辑器、不丢选区与撤销历史。
- **xterm**：完整主题从当前 token 读取具体色（包括 16 个 ANSI），切换主题只更新 `term.options.theme`。脚本控制台的 ANSI 颜色通过 CSS 变量随主题变化；真彩色输出保持原样。
- **Canvas/SVG/图表**：优先使用 CSS 变量；Canvas 等只收具体颜色的 API 用 `src/theme/cssVars.ts` 读取当前 token，并订阅 `useResolvedTheme()` 在切换时重绘。

## 圆角尺度

`@theme` 已定义：`--radius-control: 8px`、`--radius-card: 12px`、`--radius-panel: 14px`、`--radius-dialog: 16px`。
Tailwind v4：`rounded-lg = 8px`、`rounded-xl = 12px`、`rounded-2xl = 16px`。新写的样式请沿用：控件 8px、卡片 / 菜单 12px、对话框 16px、小徽标可 `rounded-full`。

## 简洁化

- 能靠一层底色差区分的层级，就不再加第二条分割线 / 第二层边框。
- 重复的硬边框按钮优先去掉边框，改为 hover 底色；主操作保留实底强调色。
- 不要改变文案、`aria-label`、`role`、`data-*`、键盘行为与 DOM 语义（回归测试依赖它们）。
- 新组件禁止写裸色；需要新角色时先在 `src/index.css` 里补双主题 token，再在组件中使用。

## 落地结果（2026-12-23）

- 外观设置新增“深色 / 亮色 / 跟随系统”，本机即时切换并持久化；启动前应用主题，避免闪色。
- 64 个 UI 文件中的裸色与白色/黑色透明叠层迁移为语义 token；亮色色板为暖纸柔光，不使用纯白/纯黑。
- Shiki、CodeMirror、xterm、diff 连接色、Canvas 小地图、ANSI 脚本控制台与提交统计图表均随主题切换。
