# 隙光 · Hunklight

> 以 **Git 为主要工作入口**的桌面开发工具 —— Hunk 是一等公民。
> Tauri 2 + React 19 + TypeScript + Rust（libgit2）。

[![Build & Package](https://github.com/jpzuo/git-hunk/actions/workflows/build.yml/badge.svg)](https://github.com/jpzuo/git-hunk/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows-lightgrey)

**隙光 · Hunklight**（原 `git-hunk`）是一款面向“日常 Git 操作即主界面”的桌面工具：变更、暂存、提交、分支、远程、Stash、标签、历史与文件浏览都在同一个窗口里完成，不必再切换到终端敲命令。“隙”取意于 **Hunk**——所有变更都以 Hunk 为单位可视化、暂存、撤销与对比；“光”则代表让每一处改动被看清。

> **把每一处改动，看清楚。**

> 界面展示名为 **隙光 · Hunklight**；安装包、开始菜单与安装目录使用英文简称 **Hunklight**（可执行文件 `hunklight`）。仓库目录、存储键、应用标识符与更新地址仍沿用历史标识 `git-hunk`，并从旧版安装平滑升级，详见 [品牌与命名约定](./docs/BRANDING.md)。

> 当前实现及验收边界见 [功能状态矩阵](./docs/FUNCTIONAL_STATUS.md)，版本更新内容见 [更新日志](./CHANGELOG.md)，长期规划见 [docs/FEATURE_PLAN.md](./docs/FEATURE_PLAN.md)。

---

## ✨ 功能特性

### 工作区与多仓库

- **多工作区标签页**：同时打开多个仓库，`Ctrl+Tab` 切换，标签页缓存各自视图状态。
- **启动懒恢复**：先显示全部历史标签，只恢复上次活跃仓库；其他标签点击后加载，目录与 Git 状态分开读取，避免所有仓库扫描后才显示工作区。
- **仓库管理中心**：仓库别名、项目分组、最近打开、Git Worktree 自动发现与批量导入。
- **创建 Git Worktree**：命令面板搜索「创建工作树」，选择新建或已有本地分支、目录和分组，创建后可打开为新工作区；未提交更改保留在原工作区。
- **工作区文件目录**：树形浏览 + 只读预览（代码 / Markdown / 图片），基于 Shiki 的语法高亮。

### 变更与提交（核心）

- **Source Control 面板**：Staged / Unstaged / Untracked 分组，文件级与 **Hunk 级** 的 stage / unstage / discard。
- **批量操作**：暂存全部 / 取消暂存全部（含仅已跟踪、仅未跟踪）/ 放弃全部更改 / 清理未跟踪文件。
- **快速提交**：提交框、`Ctrl+Enter`、**Amend** 修改上次提交、**Undo** 撤回上次提交、Conventional Commits 表单；遵循系统 Git 的 hooks 和签名配置，失败保留提交草稿。
- **发布分支**：选择远端及目标名称，确认后推送，可设置不同名上游；未提交更改留在本地。
- **对比视图**：文件改动打开为独立的对比标签页（工作区 diff / 提交 diff / Stash diff 统一入口）。

### 历史与审查

- **提交关系图**：DAG 泳道渲染 + 虚拟滚动，分支 / 远程分支 / 标签引用徽章，ahead/behind 指示。
- **过滤与分页**：按分支范围、关键词过滤历史，滚动增量加载。
- **提交审查页**：左侧可折叠文件树，右侧 **全文双栏对比**（修改前 / 修改后，全量展开）。

### 分支、远程、Stash、标签

- **分支**：创建 / 切换 / 重命名 / 删除（本地 + 远端）；`Ctrl+B` 快速切换。命令面板搜索「合并分支」或从分支管理进入，支持普通合并、生成合并提交及仅快进，冲突接入现有解决流程。
- **远程**：Fetch（含 prune / 全部远端）；Pull 先获取并预览，再按普通合并 / Rebase / 仅快进整合；Push 明确目标并支持发布及绑定远端版本的强推。同步分阶段确认，冲突后可继续或中止。
- **Stash**：保存（可含未跟踪文件 / 保留暂存区）、pop / apply / drop / clear、从 Stash 建分支。
- **标签**：创建（annotated / lightweight）、删除、推送、检出，一键推送全部标签。
- **冲突闭环**：单编辑器内联解决，采用 VS Code 风格冲突操作（接受当前更改 / 接受传入更改 / 接受双方更改 / 比较更改），支持直接逐行编辑、原生撤销、按需对照、本机草稿恢复和二进制整文件选择；解决并暂存后继续或中止 merge / rebase / cherry-pick 等操作。

### 搜索与脚本

- **全局内容搜索**：完整扫描当前筛选范围，不按结果数量或耗时截断；支持正则、大小写、整词及包含/排除过滤。结果分批落盘、分页显示和虚拟滚动，可随时停止并保留部分结果；默认遵循 `.gitignore`。
- **文件名搜索**：快速按名称跳转文件。
- **项目脚本运行器**：自动解析多生态脚本（`package.json`、`Cargo.toml` 等），并发运行、实时输出控制台、停止 / 重启。

### 体验

- **命令面板**：连续轻按两次 `Shift` 唤起，统一触达 Git / 视图 / 工作区命令，模糊匹配。
- **多标签页**：VS Code 风格标签系统（预览、diff、提交 diff、Stash diff）。
- **原生集成**：无边框自绘窗口、系统托盘、单实例运行、外部编辑器 / 资源管理器 / 终端联动。
- **双主题外观**：深色石墨与暖纸柔光亮色；支持跟随系统，切换即时生效并保存在本机。入口在「系统设置 → 外观」。
- **快捷键速查**：入口在「系统设置 → 快捷键」，按作用域分组展示当前版本可用快捷键，支持按功能或按键搜索、分类筛选与 macOS 键位适配。

---

## 🧱 技术栈

| 层 | 选型 |
|---|---|
| 桌面框架 | [Tauri 2](https://tauri.app/)（`tauri-plugin-dialog` / `opener` / `single-instance` / `tray-icon`） |
| 前端 | React 19、TypeScript、Vite 8、Tailwind CSS v4、`lucide-react` 图标 |
| 渲染 | `marked` + `dompurify` + CSP（Markdown 安全渲染）、Worker 中的 `shiki`（代码高亮） |
| Git 后端 | Rust + [`git2`](https://github.com/rust-lang/git2-rs)（libgit2）；提交、同步和 Hunk 补丁使用系统 Git |
| 测试 | `vitest` + `jsdom`（前端）、`cargo test`（Rust）、Playwright（界面） |

数据流：`git2 / git CLI → Rust 命令层 → Tauri invoke & event → 前端状态 → UI`。请求显式绑定工作区，同仓库写操作协调执行；危险操作先确认，Hunk 操作校验预览版本，执行后刷新状态。

---

## 🚀 快速开始

### 前置依赖

| 依赖 | 说明 |
|---|---|
| **git** | **必需**。Hunk 级暂存 / 丢弃依赖系统 `git apply`，`git --version` 需可用 |
| **Node.js 24+** & **pnpm 11+** | 前端构建 |
| **Rust stable** | 后端编译（建议用 [rustup](https://rustup.rs/)） |
| **MSVC Build Tools**（Windows） | 编译 Rust 后端所需；Linux 需 `webkit2gtk-4.1` 等系统库（见 CI 脚本） |

### 安装与运行

```bash
# 1. 安装前端依赖
pnpm install

# 2. 开发模式（自动启动 Vite 并编译 Rust，改前端热更新、改 Rust 自动重启）
pnpm tauri dev

# 3. 仅跑前端（浏览器调试 UI，不含 Tauri 壳与后端命令）
pnpm dev
```

> ⚠️ **debug 模式不会内嵌前端资源**：它连接 `tauri.conf.json` 中的 `devUrl`（`http://localhost:1420`）。因此不要直接双击 `target/debug/git-hunk.exe`，除非同时运行着 `pnpm dev`。详见 [docs/RUNNING.md](./docs/RUNNING.md)。

### 构建与打包

```bash
# 只生成可执行文件（不打包安装程序，速度快）
pnpm tauri build --no-bundle   # 产物：src-tauri/target/release/hunklight(.exe)

# 生成安装包（Windows: msi / nsis；macOS: dmg；Linux: deb / appimage）
pnpm tauri build
```

### 测试

```bash
# 前端单元测试（vitest）
pnpm test

# 后端单元 / 端到端测试
cargo test --manifest-path src-tauri/Cargo.toml

# 首次安装界面测试所需的浏览器及系统依赖
pnpm exec playwright install --with-deps chromium

# 界面工作流与合并编辑回归
pnpm test:merge-ui
```

### 打开仓库

启动后点击左上角 **📂**，或 `Ctrl+O` 选择目录。可以选择仓库根目录或其子目录，应用会向上发现 Git 仓库；符号链接入口会归一到同一工作区。未找到仓库时显示错误。

### 发版与自动更新

隙光 · Hunklight 内置自动更新：启动后静默检查新版本，发现后可在标题栏提示条或状态栏版本号处下载安装；命令面板亦可手动触发「检查更新」。

- **仅推 `main` 自动发版**：CI 自动选取版本（已有版本自动递增补丁号）、创建 tag，Windows x64 安装包和签名齐全后公开 Release；重复运行复用同一源提交的版本。CI 不再构建 macOS 与 Linux 安装包。功能分支不触发、不打包。也可手动推送版本匹配的 `v*` 标签。更新源为 GitHub `releases/latest/download/latest.json`。
- **更新说明自动生成**：每个版本按上一个标签到本次源提交的 Git 历史生成更新说明，写入 GitHub Release 正文和 `latest.json` 的 `notes`，应用内更新提示即显示这份内容；历史汇总见 [CHANGELOG.md](./CHANGELOG.md)。提交请使用 `feat:` / `fix:` / `perf:` 等前缀，说明生成规则与历史版本修正见 [docs/UPDATER.md](./docs/UPDATER.md)。
- 首次发版前需生成签名密钥并配置 `TAURI_SIGNING_PRIVATE_KEY` 等 Secrets，详见 **[docs/UPDATER.md](./docs/UPDATER.md)**。
- 本地校验版本与更新器配置：`node scripts/verify-updater-config.mjs vX.Y.Z`。

---

## ⌨️ 常用快捷键

| 操作 | 快捷键 |
|---|---|
| 命令面板 | 连续轻按两次 `Shift` |
| 全局搜索（内容） | `Ctrl+Shift+F` |
| 资源管理器搜索（切换到文件目录并聚焦搜索目录或文件名输入框） | `Ctrl+Shift+E`（macOS 为 `Cmd+Shift+E`） |
| 打开仓库 / 文件夹 | `Ctrl+O` |
| 保存当前文件 / 保存全部 | `Ctrl+S` / `Ctrl+Shift+S` |
| 在当前文件或对比中查找 | `Ctrl+F`（`F3` / `Shift+F3` 切换匹配） |
| 资源管理器重命名 / 删除 | `F2` / `Delete`（`Shift+Delete` 永久删除） |
| 关闭当前标签页 / 工作区 | `Ctrl+W` |
| 切换工作区 | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| 切换标签页 | `Ctrl+PageUp` / `Ctrl+PageDown` |
| 直接跳转第 N 个工作区 | `Alt+1` … `Alt+9` |
| 上一个 / 下一个变更文件（变更视图；可编辑编辑器内为移动行） | `Alt+↑` / `Alt+↓` |
| 提交 | 提交框内 `Ctrl+Enter` |
| 分支切换面板 | `Ctrl+B` |
| 放大界面 | `Ctrl+=` |
| 缩小界面 | `Ctrl+-` |
| 重置缩放（100%） | `Ctrl+0` |
| 查看全部快捷键 | 左下角「系统设置 → 快捷键」 |

完整键位（含资源管理器导航、命令面板内操作、冲突块跳转及各作用域说明）可在「系统设置 → 快捷键」中按分类查看或搜索。Windows / Linux 与 macOS 的按键标签会自动适配；macOS 上系统默认菜单占用的 `Cmd+W` / `Cmd+C` / `Cmd+X` / `Cmd+V` / `Cmd+A` 以及系统切换占用的 `Cmd+Tab` 保留 `Ctrl` 键位。

---

## 📁 项目结构

```
git-hunk/
├─ src/                     # 前端（React + TS）
│  ├─ App.tsx               # 应用壳、状态管理、快捷键
│  ├─ api.ts                # 类型化封装所有 Tauri invoke
│  ├─ types.ts              # 与 Rust model.rs 对应的 TS 类型
│  ├─ historyTypes.ts       # 提交历史相关类型
│  ├─ highlighter.ts        # Shiki 高亮
│  ├─ commands/             # 命令注册框架与内置命令
│  ├─ components/           # 各功能面板与视图组件
│  └─ utils/                # 工具函数（含 __tests__）
├─ src-tauri/               # 后端（Rust + Tauri）
│  ├─ src/
│  │  ├─ lib.rs             # 应用入口、命令注册、托盘、窗口事件
│  │  ├─ git.rs             # git2 接入：status / diff / hunk / 提交
│  │  ├─ history.rs         # 提交历史、DAG 泳道算法、提交文件对
│  │  ├─ operations.rs      # 分支 / 远端 / Stash / Tag 等写操作
│  │  ├─ catalog.rs         # 仓库管理中心与项目分组
│  │  ├─ content_search.rs  # 全局内容搜索
│  │  ├─ project_scripts.rs # 项目脚本解析
│  │  ├─ script_runner.rs   # 脚本并发执行与事件流
│  │  ├─ state.rs           # 多工作区状态容器
│  │  ├─ watcher.rs         # 状态变化监听
│  │  └─ *_tests.rs         # 后端测试
│  └─ tauri.conf.json
├─ public/                  # 运行时静态素材（自有图标）
├─ docs/                    # 规划与阶段报告
├─ scripts/                 # 验证 / 冒烟脚本
├─ THIRD-PARTY-NOTICES.md   # 素材来源、依赖许可与历史署名
└─ .github/workflows/       # CI：测试 + Windows 打包 + Release
```

---

## 🗺️ 路线图与已知限制

当前已覆盖规划中的 **M0 / P1 / P2** 主体能力（工作区、变更、历史图、审查页、分支、远程、Stash、标签、搜索、脚本）。

当前能力与限制：

- **AI 辅助**（commit message / 冲突建议 / 自然语言命令 / diff 总结）——规划中，尚未接入。
- **内联冲突解决工作区已实现**：在一个真实编辑器中解决冲突，保留并着色 Git 标记，提供 VS Code 风格的内联动作；支持原生编辑/撤销、与正常预览一致的语法高亮、按需对照原始版本、草稿恢复及二进制整文件选择；完成后可自动暂存并继续 Git 操作。
- **内嵌终端**：目前通过系统默认终端打开目录，内置 PTY 终端（xterm.js）在规划中。
- **大仓库性能**：历史使用可续读游标和有界缓存；搜索与大文件预览有保护上限，十万级提交仓库的跨平台耗时仍需实测。
- **跨平台**：Windows 优先并提供 CI 安装包；macOS / Linux 不再由 CI 打包，也未做完整功能验收。
- **发版可靠性**：UI 回归（Playwright）独立在 `ui-regression.yml` 运行，不阻断发版；`publish` 只要求 Windows x64 安装包。详见 [docs/UPDATER.md](./docs/UPDATER.md)。

> 历史阶段报告：[M0](./docs/M0-REPORT.md) · [P1 提交图](./docs/P1-GRAPH-REPORT.md) · [P2 审查页](./docs/P2-REVIEW-PAGE-REPORT.md)

---

## 🤝 参与贡献

欢迎提交 Issue 与 PR。提交前请确保：

```bash
pnpm test                                               # 前端测试通过
pnpm build                                              # 类型检查 + 构建通过
cargo test --manifest-path src-tauri/Cargo.toml         # 后端测试通过
pnpm test:merge-ui                                      # 界面回归通过
pnpm verify:licensing                                   # 素材与许可声明校验通过
```

素材规则：`public/` 只允许放置自有或与 MIT 兼容许可的素材，新增图标、字体、截图须在 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) 登记来源，否则 `pnpm verify:licensing` 会失败并提示登记位置。

## 📄 许可证

本项目原创代码与文档以 [MIT](./LICENSE) 发布 © 2026 jpzuo。当前应用图标使用用户提供的带代码符号彩色光环图片，来源说明见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。

仓库不分发第三方标识或图标：模板残留的 `tauri.svg`（CC-BY-NC-ND，非本项目资产）已在 v0.2.3 移除，历史版本的署名说明与依赖许可记录见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。本项目与 Tauri 官方无隶属或背书关系。
