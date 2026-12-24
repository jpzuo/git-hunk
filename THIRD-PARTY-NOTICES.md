# 第三方声明与素材权利说明

本文件记录隙光 · Hunklight（仓库与技术标识仍沿用 `git-hunk`）的授权范围、随仓库分发的素材来源、第三方依赖许可，以及历史版本中曾出现的第三方标识的署名说明。改动素材或新增依赖时请同步更新本文件，`pnpm verify:licensing` 会校验相关条目。

## 1. 授权范围

- 本项目的原创源代码与文档以 **MIT** 协议发布，全文见 [LICENSE](./LICENSE)，版权人：左金谱（jpzuo），2026。
- 当前应用图标由用户提供并指定用于本应用，来源及派生文件见第 2 节；不将该图片标记为本项目自行绘制的素材。
- 本项目与 Tauri 官方及其维护组织无隶属关系，Tauri 官方亦未对本项目背书。文档中对 Tauri、React、Vite、libgit2 等名称的提及仅用于说明技术栈，属于指名性使用，不构成商标使用或授权。

## 2. 随仓库分发的素材

| 文件 | 来源 | 许可 | 说明 |
| --- | --- | --- | --- |
| `public/app-icon.png` | 用户于 2026-12-12 提供的带代码符号彩色光环图片 | 用户指定用于本应用；未另附独立许可声明 | 按用户要求裁去四周背景：从 1024×1024 原图的 (96, 96) 位置裁取 832×832 正方形，作为图标生成源文件。 |
| `public/app-logo.png`、`public/favicon.png` | 由 `public/app-icon.png` 缩放生成 | 同源图片 | 分别用于界面品牌 Logo 和浏览器图标。 |
| `public/theme-boot.js` | 本项目原创的前端启动脚本 | MIT（同 `LICENSE`） | 在页面渲染前读取主题偏好并写入 `data-theme`，避免首屏主题闪烁；不含任何第三方代码或素材。 |
| `src-tauri/icons/*`（`32x32.png`、`64x64.png`、`128x128.png`、`128x128@2x.png`、`icon.icns`、`icon.ico`、`icon.png`、`Square*Logo.png`、`StoreLogo.png`） | 由 `public/app-icon.png` 生成 | 同源图片 | 重新生成：`pnpm tauri icon public/app-icon.png`；桌面图标包含 Windows、macOS 及 Linux 所需尺寸，`bundle.icon` 保持指向这些文件。 |

素材准入规则：新增图片、图标、字体、截图或 `public/` 下的前端静态脚本前，必须确认其为原创或采用与 MIT 兼容的许可，并在本文件第 2 节登记；未登记的文件会导致 `scripts/verify-licensing.mjs` 校验失败。

## 3. 第三方依赖许可

项目通过包管理器与 Rust 依赖树使用下列开源组件，具体版本以 `package.json`、`src-tauri/Cargo.toml` 及锁文件为准：

| 依赖 | 用途 | 许可证 |
| --- | --- | --- |
| libgit2（经 `git2` crate） | Git 仓库读取、索引与差异计算 | GPL-2.0 with linking exception |
| Tauri 2 | 桌面壳、IPC、托盘、自动更新 | MIT / Apache-2.0 |
| React 19 + TypeScript | 前端界面与类型系统 | MIT / Apache-2.0 |
| CodeMirror 6（`@codemirror/merge`） | 三方合并与差异编辑 | MIT |
| Shiki | 代码语法高亮（Worker 内运行） | MIT |
| marked + DOMPurify | Markdown 渲染与安全净化 | MIT / Apache-2.0 或 MPL-2.0 |
| Tailwind CSS v4、`lucide-react` | 样式与界面图标组件 | MIT / ISC |

libgit2 采用 GPL-2.0 并附带链接例外条款，允许以动态或静态方式链接而不要求调用方同样以 GPL 发布，因此本项目以 MIT 发布不与之冲突。`lucide-react` 以组件形式引入图标，不额外分发图标文件。

## 4. 历史版本中的第三方标识（已移除）

> 本节为对已分发产物的补充署名，回应复审提出的“已分发第三方标识缺作者归属与许可说明”。该标识自当前版本起不再随仓库或安装包分发。

- **涉及文件**：`public/tauri.svg`，与 Tauri 官方模板标识相同，由初始提交 `2f49147`（`create-tauri-app` 模板残留）引入。
- **在项目中的实际用途**：从未被界面代码、文档或配置引用，未出现在产品界面、营销材料或品牌标识中，亦未对原图做任何修改。
- **历史分发范围**：v0.2.0、v0.2.1、v0.2.2 的源码包与安装包（Vite 构建会把 `public/` 整体拷贝进 `dist/`，Tauri 再将其打入安装包）。
- **署名（依原许可要求）**：Original Tauri Logo Designs by **Alve Larsson** (https://alve.io/)、**Daniel Thompson-Yvetot** (https://github.com/nothingismagick)、**Guillaume Chau** (https://github.com/akryum)。
- **原许可**：Tauri 官方仓库 README 的 "Licenses" 一节单列 `Logo: CC-BY-NC-ND`，来源 https://github.com/tauri-apps/tauri 。本项目此前未就该文件提供署名与许可说明，属分发材料缺项。
- **移除版本**：v0.2.3 起删除该文件；旧标签与旧 Release 不做改写，以免破坏已签名产物的可验证性与更新链路。
- 同一批次清理的 `public/vite.svg` 与 `src/assets/react.svg` 为 Vite / React 模板图标（CC0，无需署名），同样从未被引用，一并删除以消除模板残留。

若你是上述标识的权利人并认为本说明仍有不足之处，请通过仓库 Issue 联系，我们会在下一个版本中调整。

## 5. 名称与标识符说明

应用的展示品牌为 **隙光 · Hunklight**。安装包、安装目录、开始菜单名称与可执行文件名已启用新品牌 `Hunklight` / `hunklight`；`src-tauri/tauri.conf.json` 中的 `identifier` 为 `com.tauri-app.git-hunk`，是模板初始化时生成的命名残留，仅作为应用数据目录与更新器身份的字符串使用，不构成对 Tauri 名称或标识的分发。因其变更会影响用户本地数据目录与自动更新链路，本期保留不改；仓库目录、存储键和更新地址同样沿用历史名称，清单见 [docs/BRANDING.md](./docs/BRANDING.md)。
