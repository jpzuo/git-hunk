# 品牌与命名约定

## 展示品牌

- **完整展示名**：隙光 · Hunklight
- **中文简称**：隙光
- **英文简称**：Hunklight
- **品牌短句**：把每一处改动，看清楚。
- **英文短句**：See every change in a new light.

“隙”对应产品的一等公民 **Hunk**：一处小而具体的改动；“光”让改动从隐藏的背景中显现出来。展示名由 `src/brand.ts` 的前端常量统一提供；Tauri 窗口标题、托盘与应用文档直接使用相同的完整展示名。

## 安装与分发名称

安装层使用英文简称，避免把带空格与间隔号的完整展示名带进文件名和软件包名：

- `src-tauri/tauri.conf.json` 的 `productName` 为 `Hunklight`：它决定安装包文件名、Windows 安装目录、开始菜单快捷方式与「应用和功能」里的名称、macOS 的 `.app`/`.dmg` 名称、Linux 桌面项的 `Name`。
- `mainBinaryName` 为 `hunklight`：`tauri build` 会把 Cargo 输出的 `git-hunk(.exe)` 重命名为 `hunklight(.exe)` 再打包。
- 安装包名示例：`Hunklight_0.2.0_x64-setup.exe`、`Hunklight_0.2.0_amd64.AppImage`。
- 完整展示名 **隙光 · Hunklight** 仍用于窗口标题、启动页、关于与更新弹窗、托盘与发版标题。

`productName` 不能直接使用完整展示名：Linux 的 deb/rpm 包名由 `productName` 派生（Debian 要求包名只包含小写字母、数字与 `-+.`），带 `·` 和空格的名称不符合规则。安装目录与可执行文件名也应保持简单、可输入。

## 保留的技术标识

下列 `git-hunk` 字样不是展示品牌残留，不要随品牌名一起替换：

- `tauri.conf.json` 的 `identifier`（`com.tauri-app.git-hunk`）：决定应用数据目录、WebView 存储与更新器身份。改动会丢失用户设置与仓库列表。
- `localStorage` 键名前缀 `git-hunk.`、拖拽 MIME 类型、缓存键和内部测试前缀。
- `package.json` 的 `name`、Cargo 包名 `git-hunk`、Cargo 库名 `git_hunk_lib`：内部构建标识，不是安装后显示的名称。
- GitHub 仓库地址 `jpzuo/git-hunk`、更新器 `endpoints`、Release 标签规则、签名密钥文件名与 CI artifact 前缀。
- `tauri.conf.json` 的 `bundle.windows.wix.upgradeCode`：保留为改名前的 `productName` 推导值 `152f0883-67d6-5947-ac69-31615297b6a1`。MSI 用它判断新旧版本是同一产品；随 `productName` 重新推导会让旧版 MSI 无法被覆盖升级。

## 改名后的升级兼容

- **应用数据**：`identifier` 未变，设置、仓库列表与 WebView 存储在升级后原地保留，不需要迁移目录。
- **Windows NSIS**：`src-tauri/nsis/installer-hooks.nsh` 在复制新文件前检查旧版卸载键 `Software\Microsoft\Windows\CurrentVersion\Uninstall\git-hunk`（HKCU/HKLM），以 `/S` 静默运行旧版 `uninstall.exe`（由其清理旧快捷方式与文件），再补清旧版本可能留下的注册项。安装过程**不带** `/DELETEAPPDATA`，所以不会删除应用数据；应用内自动更新使用的 `/UPDATE` 静默安装同样会走这个钩子。旧版不存在时钩子直接跳过。
- **Windows MSI**：`upgradeCode` 固定为旧默认值，新版 MSI 能替换旧产品；可用 `pnpm tauri inspect wix-upgrade-code` 核对。
- **Linux**：deb 声明 `conflicts` 与 `replaces: ["git-hunk"]`，rpm 声明 `obsoletes: ["git-hunk"]`，由包管理器替换旧包。deb 包名从 `git-hunk` 变为 `hunklight`；AppImage 自动更新按当前 AppImage 文件路径替换。
- **macOS**：本期不启用应用内更新。旧 `git-hunk.app` 不会被 DMG 自动删除，需要手动退出并删除后再把 `Hunklight.app` 拖入「应用程序」；应用数据仍由同一个 `identifier` 识别。
- **更新源**：GitHub 仓库与 `latest.json` 地址不变；更新包文件名由 `productName` 派生，发布脚本从 Release 的实际资产名生成清单，因此旧版内置的更新器可以下载并安装新版。

这些标识关系到用户数据、安装升级和既有发布产物。以后改动任何一项，都需要同时给出数据迁移、旧配置兼容与更新源过渡方案，不能只做文本替换。
