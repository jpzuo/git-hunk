# git-hunk 项目申报书

## 基本信息

- 项目名称：git-hunk
- 参赛者：左金谱
- 联系方式：13315199942
- GitHub 仓库链接：https://github.com/jpzuo/git-hunk
- 项目方向：桌面开发工具 / 版本控制与 Diff-Merge 交互基础设施
- 是否为移植项目：否

## 项目简介

git-hunk 是一款以 Git 为主要工作入口的跨平台桌面开发工具，把变更、暂存、提交、分支、远端同步、Stash、标签、历史浏览与提交审查都收在同一个窗口里完成，日常 Git 操作不必再切回终端敲命令。与把版本控制折叠进侧边栏的通用 IDE 不同，它把 hunk（差异块）当作一等公民：所有变更都以 hunk 为单位被可视化、暂存、撤销和对比。项目采用 Tauri 2 + React 19 + TypeScript + Rust（libgit2）实现，面向需要在桌面环境中高频使用 Git 的开发者、需要向非 Git 专家交付可操作版本控制界面的团队，以及需要在教学与培训中直观演示 hunk 拆分、分支拓扑与冲突解决过程的场景。

## 核心功能范围

- 提供多工作区与仓库管理能力，支持同时打开多个仓库、标签页切换与启动懒恢复，并提供仓库别名、项目分组、Worktree 自动发现与一键创建；
- 提供 Hunk 级变更管线，按 Staged / Unstaged / Untracked 分组，支持文件级与 hunk 级的 stage / unstage / discard，以及暂存全部、放弃全部、清理未跟踪文件等批量操作；
- 提供版本化补丁校验，hunk 操作必须携带展示时的内容版本，内容变更后拒绝执行并要求刷新，避免按过期序号改错块；
- 提供提交与发布能力，支持 Ctrl+Enter 快速提交、Amend、Undo 撤回上次提交与 Conventional Commits 表单，提交经系统 Git 执行以遵循用户的 hooks 与签名配置；
- 提供提交关系图与提交审查页，DAG 泳道渲染配合虚拟滚动，支持按分支范围与关键词过滤、后台游标续读与增量分页，审查页提供修改前后的双栏全文对比；
- 提供分支、远端、Stash 与标签的完整操作，合并支持普通合并、生成合并提交与仅快进，Pull 先固定版本再选择合并 / Rebase / 仅快进整合，Push 以固定 OID lease 保护目标；
- 提供三方冲突解决闭环，支持逐块接受、手工编辑、二进制版本选择与本机草稿恢复，解决并暂存后可继续或中止 merge / rebase / cherry-pick / revert；
- 提供全局内容全量搜索，支持正则、大小写、整词及包含 / 排除过滤，结果分批落盘、分页显示与虚拟滚动，可随时停止并保留已得结果，默认遵循 .gitignore；
- 提供项目脚本运行器，自动解析 package.json、Cargo.toml 等多生态脚本，并发运行、实时输出日志并支持停止与重启；
- 提供命令面板与原生集成，统一触达 Git / 视图 / 工作区命令并给出禁用原因，支持系统托盘、单实例运行与外部编辑器、终端联动；
- 提供三平台交付链路，GitHub Actions 完成测试、Windows / macOS / Linux 打包与自动更新发版；
- 提供完整自动化测试，包含 103 项 Rust 单元与集成用例（含真实临时仓库及本地 bare remote 的端到端用例）、17 个前端测试文件与 Playwright 界面工作流回归。

## 原创性与参考说明

- 本项目为本人原创，独立完成需求定义、架构设计、前后端实现、测试与发布流程，未基于任何既有 Git 客户端的代码库做二次开发或翻译式移植；底层通过 git2 crate 调用 libgit2 作为 Git 对象库，属于对通用底层能力的链接使用。
- 原创代码、文档与自绘应用图标（public/app-icon.svg，桌面端图标由其生成）均以 MIT 协议开源；LICENSE 保持 MIT 全文不变。

## 开源许可与第三方素材权利说明

- 仓库当前不分发任何第三方标识、图标或字体。create-tauri-app 模板残留的 tauri.svg、vite.svg 与 react.svg 均未被代码引用，已全部删除，不再进入构建产物（Vite 会把 public/ 整体拷贝进 dist 并打入安装包）。
- 需补充说明：v0.2.0 至 v0.2.2 的源码包与安装包曾因模板残留包含 public/tauri.svg（Tauri 官方标识）。该文件从未被界面代码引用，也未做修改；Tauri 官方仓库将其 Logo 单列为 CC-BY-NC-ND，原设计者为 Alve Larsson、Daniel Thompson-Yvetot 与 Guillaume Chau。本项目已在 v0.2.3 删除该文件，并在仓库根目录 THIRD-PARTY-NOTICES.md 补充上述署名与许可说明，覆盖已分发版本；旧标签与已签名产物不做改写，以保持更新链路可验证。
- 本项目与 Tauri 官方无隶属关系，亦不声称获得其背书；文档中对 Tauri、React、Vite、libgit2 等名称的提及仅用于说明技术栈。
- 主要第三方依赖：libgit2（GPL-2.0 with linking exception）、Tauri 2（MIT / Apache-2.0）、React 19 与 TypeScript（MIT / Apache-2.0）、CodeMirror 6（MIT）、Shiki（MIT）、marked + DOMPurify（MIT / Apache-2.0 或 MPL-2.0）、Tailwind CSS v4 与 lucide-react（MIT / ISC）。
- 复核机制：scripts/verify-licensing.mjs 对 public/ 做素材白名单校验、扫描 SVG 中的已知第三方标识特征、检查图标与 favicon 引用完整性；守卫已接入 CI 前端测试阶段，本地可执行 `pnpm verify:licensing`。
