# 发版与自动更新

隙光 · Hunklight 使用 [Tauri v2 Updater](https://v2.tauri.app/plugin/updater/) 实现应用内自动更新：启动后静默检查、发现新版本时提示、由用户确认后下载并安装，安装包经过签名校验。

## 发布策略

- **仅推 `main` 自动正式发版**：功能分支推送和 PR 不触发流水线，也不生成安装包；原有测试在 main 发版前执行。
- **自动递增版本**：配置中的 `X.Y.Z` 尚未使用且高于已有正式标签时直接采用；否则在最高正式版本上递增补丁号。例如已有 `v0.2.0`，main 再提交新代码即发布 `v0.2.1`，无需手动改版本号。
- **应用版本与标签一致**：CI 同步 `package.json`、`tauri.conf.json`、`Cargo.toml` 和 `Cargo.lock`，创建以源提交为父节点的版本提交并只推送 tag，不回写 main，也不移动已有 tag。下载 tag 对应源码时版本号即为实际发布版本。
- **重复运行可恢复**：相同源提交复用原 tag；已完整发布则明确跳过，未完成的草稿或缺包 Release 会继续构建补齐，不再仅凭 `latest.json` 存在就判定成功。
- 也可直接推送 `v*` 标签（该标签提交中的应用版本必须匹配），或在 Actions 中选择 `main` 手动运行；功能分支手动运行也不执行任务。
- 更新源为 GitHub 的「latest」Release：
  `https://github.com/jpzuo/git-hunk/releases/latest/download/latest.json`
- 应用内部版本号必须是**纯 SemVer**（如 `0.2.0`，不能带 `v`）；`v` 只出现在标签与 Release 名上。
- 标签版本**必须**与 `src-tauri/tauri.conf.json` 的 `version` 完全一致，否则 `latest.json` 会指向错误版本，导致更新失效或死循环。CI 的 `guard` 和发版脚本会在发布前强制校验。

## 一次性配置（仓库维护者）

### 1. 生成签名密钥

```bash
pnpm tauri signer generate -w ~/.tauri/git-hunk.key
```

- 输出中包含**公钥**与**私钥**。
- 私钥**绝不能**提交到仓库；一旦丢失，已安装用户将**永久无法自动升级**，请离线妥善备份。

### 2. 填入公钥

把公钥内容（不是文件路径）填入 `src-tauri/tauri.conf.json`：

```jsonc
"plugins": {
  "updater": {
    "pubkey": "<你的公钥内容>",
    "endpoints": ["https://github.com/jpzuo/git-hunk/releases/latest/download/latest.json"]
  }
}
```

> 仓库已配置更新公钥；GitHub Secret 中的私钥必须与该公钥匹配。更换密钥时需同步调整配置，校验脚本会拒绝空值或占位符。

### 3. 配置 GitHub Secrets

在仓库 Settings → Secrets and variables → Actions 添加：

| Secret | 值 |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | 私钥文件内容（或路径） |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成时设置的密码（无密码则为空字符串） |

### 4. 清理历史遗留的滚动 Release

旧流程会在每次 `main` 推送时删除重建名为 `latest` 的 Release/标签，会抢占 GitHub 的 "latest"。改用标签发版后，执行一次：

```bash
git push origin :refs/tags/latest     # 删除远端 latest 标签
gh release delete latest --cleanup-tag
```

## 发版流程

**推荐（自动打标）**：将改动合并并推送 main 即可。

```bash
git push origin main
```

需要指定更高的主版本或次版本时，先同步 `package.json` / `src-tauri/Cargo.toml` / `src-tauri/Cargo.lock` / `src-tauri/tauri.conf.json` 的版本再提交。

CI 会自动：`test-frontend` + `test-backend` 并行跑测试 → `guard` 校验配置、签名密钥、发版脚本容错与平台门禁 → `prepare` 选取版本、创建不可变 tag 和草稿 Release → `package` 构建 Windows / Linux（必需）与 macOS（可选）安装包并上传 `.sig`，同时保存 Actions Artifacts → `publish` 检查安装包、统一生成并重新读取对应 tag 的 `latest.json`、核对版本和签名 → 公开 Release。

各平台不再并发修改 `latest.json`；整个发版流程不会被下一次推送中途取消。Windows / Linux 任一必需平台构建失败，新 Release 保持草稿，已有正式版本继续作为更新源；macOS 构建失败或缺失只影响 macOS 的 dmg，不阻断其余平台发布。重新运行失败的工作流即可补齐；为旧版本补包或发布预发行标签时不会抢占更高正式版本的 latest。

### 发版说明（更新内容）如何生成

以前 Release 正文交给 GitHub 按 PR 自动生成（`generate_release_notes: true`）。本仓库的改动几乎都是直接合并进 `main` 的提交，不经过 Pull Request，所以每个版本的 “What's Changed” 一直只有 v0.2.0 时的两条旧 PR（#1、#2），所有新版本更新了什么都不显示。

现在 `scripts/release-notes.mjs` 直接从 Git 提交历史生成发版说明：

- **范围**：上一个版本标签 → 本次版本的源提交（标签说明里的 `Release-Source`，不是 GitHub 的 PR 列表）。
- **过滤**：跳过 `chore: release vX.Y.Z` 版本提交，以及 `Merge branch …` / `Merge pull request …` 这类自动合并提交；有手写说明的 `merge: …` 提交会保留。
- **分组**：`feat` → 新功能，`fix` → 问题修复，`perf` / `refactor` / `style` → 优化改进，`docs` / `test` / `ci` / `build` / `chore` → 文档与维护，未知前缀 → 其他更新。描述以「修复」开头的提交优先归入问题修复；没有约定前缀的中文提交，以「新增」「优化」开头时也会归到对应分组。
- **正文**：第一行是纯文本摘要（标题栏的更新提示条直接显示这一行），下面按分组列条目和短哈希，末尾附上一版本到本版本的完整差异链接。

`prepare` 创建草稿 Release 时把生成结果写入 Release 正文（复用草稿或补齐失败版本时也会刷新）；`publish` 生成 `latest.json` 时原样写入 `notes`。应用内「关于与检查更新」弹窗和更新提示条读的就是它，因此说明与当前发布的版本一致。GitHub 按 PR 自动生成正文的开关已关闭，不会再出现固定的旧 PR 列表。

本地预览与重建：

```bash
node scripts/release-notes.mjs                    # 预览下一版（最新标签 → HEAD）
node scripts/release-notes.mjs --released v0.2.28 # 查看某个已发布版本
node scripts/release-notes.mjs --write            # 重新生成仓库根目录的 CHANGELOG.md
pnpm verify:release-notes                         # 生成器与真实标签历史自检
```

[CHANGELOG.md](../CHANGELOG.md) 是同一套数据的归档快照，每个版本独立成节。提交主题就是用户看到的更新说明，请使用 `feat:` / `fix:` / `perf:` 等 Conventional Commit 前缀，并把描述写清楚面向用户的结果，例如 `fix(scm): 修正储藏工作区范围并支持选择放弃范围`。

### 修正已发布版本的更新说明

更新说明的生成逻辑上线前发布的版本（例如 v0.2.28）仍挂着旧的 PR 列表。不需要重新打包，用 `refresh-notes` 按标签对应的提交历史重算 Release 正文，并同步重写该版本 `latest.json` 的 `notes`：

```bash
# Actions → Build & Package → Run workflow，把 refresh_notes 填成 v0.2.28
# 或本地（需要 GITHUB_TOKEN，且仓库要有完整的 Git 历史与标签）：
node scripts/github-release.mjs refresh-notes v0.2.28
```

它只更新 Release 正文、`latest.json.notes` 与 `pub_date`，**不重新打包，也不动安装包、签名、标签和平台下载地址**。对当前最新版执行一次，即可修正已安装用户检查更新时看到的「更新内容」。工作流里的 `repair_feed` 只修下载地址，不改说明；`refresh_notes` 只改说明，不修下载地址。通过 workflow_dispatch 填写 `repair_feed` 或 `refresh_notes` 时，常规测试 / 发版作业会跳过，不会顺带打包新版本。

### UI 回归为什么不参与发版

UI 回归（Playwright，`pnpm test:merge-ui`）运行在独立的 `ui-regression.yml` 中，**不在发版的 `needs` 链上**。

理由是一次真实事故：UI 用例依赖浏览器、字体与滚动几何，天然容易抖动。当它被放在 `Test Frontend & Backend` 这个 job 里、而 `package` 又 `needs: [test, ...]` 时，**一个用例抖动就等于整个版本发不出去**——失败表现为 `Run UI regression tests` 退出码 1，而 `Guard`/`Prepare`/`Package`/`Publish` 全部被 skip。

拆分后：

| 想知道的 | 看哪个 workflow |
|---|---|
| 代码能不能发 | Build & Package |
| 界面有没有坏 | UI Regression（红了下有 `playwright-report` artifact） |

UI 回归仍会在每次 main 推送与 PR 上运行，失败照样红色告警，只是**不再连坐发版**。

### 平台缺失时的降级

`publish` 把平台分成两类：

- **必须**：`windows-x86_64`（NSIS `setup.exe`）、`linux-x86_64`（AppImage）。缺任一个 → 明确报错，因为那意味着该 OS 的用户永远收不到更新。
- **可选**：`darwin-aarch64`（dmg）。缺失或签名不全 → **跳过该平台**，其余照常发布。

macOS 的「可选」不只写在发布脚本里，工作流本身也按可选平台门禁：

- `package` 的 macOS matrix 项带 `optional: true`，作业级设置 `continue-on-error: ${{ matrix.optional == true }}`，真实构建失败不会阻塞 Windows / Linux 发布；
- `publish` 的 `if` 用 `!cancelled()` 显式放行可选平台失败/取消，Windows / Linux 是否齐全仍由发布脚本校验（缺了会带明确报错失败）。

**macOS 打包使用 `macos-15-intel`，不要改回 `macos-latest`。** GitHub 的 Apple Silicon hosted runner（`macos-latest`）容量不足时，会把排队超过 15 分钟仍未被领取的作业直接取消（`The job was not acquired by Runner of type hosted even after multiple attempts`）；而且 `continue-on-error` 不覆盖 `cancelled`，整条运行会因此变红、`publish` 被跳过。Intel runner 仍可用 `--target aarch64-apple-darwin` 交叉编译，产出的仍是 Apple Silicon 的 dmg。`scripts/verify-updater-config.mjs` 会拦住把 runner 改回 `macos-latest` 的回归。

另外，`tauri-action` 默认把 `TAURI_BUNDLER_DMG_IGNORE_CI` 设成 `true`，会在 CI 中强制 `bundle_dmg.sh` 驱动 Finder AppleScript 排版 DMG 窗口；macOS 15 Intel runner 上 Finder 自动化权限/AppleEvent 响应不稳定，构建可能走到最后一步却因 `bundle_dmg.sh` 失败。工作流显式设置 `TAURI_BUNDLER_DMG_IGNORE_CI: "false"`，让 bundler 在 CI 中加 `--skip-jenkins` 跳过 Finder 排版（Applications 链接仍会创建），生成默认图标布局的 dmg。macOS 本期只做手动安装包、不参与自动更新，不需要 Apple 签名/公证；只用已有的 Tauri 更新签名密钥服务 Windows / Linux 的自动更新。

旧实现里 `installers()` 对 `.dmg` 无条件抛错，导致 macOS 产物缺失时 `publish` 在「已通过校验」之后才崩溃，Release 永久停在草稿。现在这一行为由 `scripts/verify-release-publish.mjs` 的故障注入测试守护（本地即可运行，无需网络与凭据）：

```bash
pnpm verify:release
```

它用一个最小 GitHub API 模拟器完整跑一遍 `publish`，断言：
1. macOS 缺失 → 成功，`latest.json` 只含 windows + linux；
2. 三平台齐全 → 成功，`latest.json` 含三个平台；
3. Windows 缺失 → 明确失败并指出缺少哪个平台；
4. 清单里的下载地址一律是**正式标签**下的稳定地址（不得出现 `untagged-…`）；
5. 草稿阶段**不做**可达性探测，转正式后探测通过；
6. 发布后地址不可达时作业明确失败，并提示用 `repair-feed` 修复；
7. `repair-feed` 能就地重写已发布版本的 `latest.json`。
8. `refresh-notes` 只更新 Release 正文与 `latest.json.notes`，平台地址与签名保持不变。

### 更新清单里的地址为什么必须用标签拼

产物是先上传到**草稿** Release 的，此时 GitHub 返回的 `browser_download_url` 形如
`releases/download/untagged-xxxx/<name>`。草稿转正式后这些地址**全部失效（HTTP 404）**，
而 GitHub 不会回头重写。因此 `publish()` 一律用「正式标签 + 资产名」现算地址。

> 历史问题：0.2.1–0.2.3 的 `latest.json` 都写了草稿临时地址，用户点「安装更新」必然报
> `Download request failed with status: 404 Not Found`。

### 可达性探测只能放在发布之后

正式标签地址 `releases/download/<tag>/<name>` **只有在 Release 转为正式后才存在**；
草稿期间访问同样是 404。所以探测必须排在 `PATCH { draft: false }` 之后，
并在发布前阶段跳过——否则每次发版都会被自己的探测拦死。

发布后探测带了重试（默认 4 次、每次间隔 3 秒），用来吸收刚发布时 CDN 尚未就绪的瞬时 404。
探测失败**不回滚**已发布的 Release（回滚会让用户拿到更旧的版本），但会让作业失败，
此时用 `repair-feed` 修复清单即可。

### 修复已发布版本的更新清单（历史数据）

重新发版只能修好之后的新版本，修不了用户当前装着的旧版本。用 `repair-feed` 就地重写：

```bash
# 在 Actions → Build & Package → Run workflow，把 repair_feed 填成 v0.2.3
# 或本地（需要 GITHUB_TOKEN）：
node scripts/github-release.mjs repair-feed v0.2.3
```

它只重算地址、重新上传 `latest.json`，**不重新打包、不重建 Release、不动标签**，跑完会再次校验清单自洽与地址可达。

### 发布后如何只补某个平台

1. 在 Actions 中重新运行同一次 `Build & Package`（`prepare` 会复用同一个 tag）。
2. `package` 只补失败平台的产物，`publish` 重新生成并校验 `latest.json`。
3. 若某 Release 已完整发布，重复运行会直接跳过（`should_publish=false`），不会重复发版。


**备选（手动打标签）**：

```bash
git tag v0.3.0 && git push origin v0.3.0
```

> 注意：`GITHUB_TOKEN` 推送的标签不会再次触发工作流（GitHub 防递归），所以发版必须在**同一次运行**内完成——工作流已用 `prepare` 产出标签、`package` 直接用该标签构建发布来满足这一点。

## 安装名迁移（git-hunk → Hunklight）

安装包名与安装后的名称来自 `src-tauri/tauri.conf.json` 的 `productName`、`mainBinaryName`，与更新地址、`identifier` 无关。本次只改安装名，以下标识保持不变：

- 更新源仍是 `https://github.com/jpzuo/git-hunk/releases/latest/download/latest.json`（旧版内置的地址继续有效）。
- `identifier` 仍是 `com.tauri-app.git-hunk`，应用的设置、仓库列表与 WebView 存储原样保留。
- `latest.json` 由发布脚本按 Release 中实际的资产名生成，不写死 `git-hunk_…`；新资产名 `Hunklight_<version>_<arch>…` 可以正常下载与校验签名。

从尚未包含安装名修复的旧版（0.2.x）升级时，旧客户端检查到新版本后会下载新版 NSIS 安装器并以 `/UPDATE` 静默运行。新版安装器的 `NSIS_HOOK_PREINSTALL` 钩子会读取旧卸载键 `…\Uninstall\git-hunk`，静默卸载旧版（保留应用数据），再安装 `Hunklight`。MSI 升级由固定的 `bundle.windows.wix.upgradeCode` 保证；Linux 的 deb/rpm 包通过 `conflicts`/`replaces`/`obsoletes` 替换旧 `git-hunk` 包。细节与限制见 [品牌与命名约定](./BRANDING.md)。

## 平台支持现状

| 平台 | 更新包 | 说明 |
|---|---|---|
| Windows | NSIS `setup.exe`（`.sig` 同目录） | `installMode` 默认 `passive`（带进度、无需交互）。安装时应用会被强制结束并重启 |
| Linux | AppImage | **仅 AppImage 可自动更新**；`deb` 用户需手动升级 |
| macOS | 暂不支持 | 本期通过 `src-tauri/tauri.macos.conf.json` 关闭了 updater 产物（无 Apple 签名/公证，Gatekeeper 会阻止安装）。仍可照常下载 dmg 手动安装 |

> `latest.json` 中的平台键为 `OS-ARCH`（如 `windows-x86_64`、`linux-x86_64`、`darwin-aarch64`）。macOS 因未产出 `.sig`，不会出现在该文件中，macOS 端检查时视为「无更新」。

## 代码结构

- 后端：`src-tauri/src/update.rs` —— `update_check` / `update_install` 两个命令，进度通过 `ipc::Channel` 推送；安装前置位 `AppState::allow_exit` 放行「关闭即隐藏到托盘」的退出拦截。
- 前端：`src/updater/useUpdater.ts`（状态机）、`src/updater/updateUtils.ts`（纯函数）、`src/components/UpdateBanner.tsx`（标题栏下方提示条）、`src/components/UpdateDialog.tsx`（关于/检查更新弹窗）。状态栏右下角显示当前版本，可按需点击检查。
- 命令面板：`App: About & Updates... (关于与检查更新…)` 打开统一对话框；可用「隙光」「Hunklight」查找，旧命令 ID `app.checkUpdates` 与旧关键词 `Check for Updates` / `About git-hunk` 仍可使用。

## 回滚

Updater 默认只安装「更高版本」，不自动降级。若需回滚，让用户手动下载并安装旧版本安装包即可。

## 常见问题

- **本地 `tauri build` 失败（缺签名密钥）**：`createUpdaterArtifacts: true` 时打包需要私钥。可设置环境变量，或临时关闭：`pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'`。`--no-bundle` 不受影响。
- **检查或安装更新报 `404 Not Found`**：几乎都是 `latest.json` 里的 `url` 指到了草稿临时地址
  （`untagged-…`）。确认方法：直接访问 `latest.json`，看 `platforms.*.url` 里的标签段是不是
  `vX.Y.Z`；再用 `curl -r 0-0` 请求该地址，404 即为该问题。修复用 `repair-feed`（见上文），
  不要靠重新发版——那只修新版本，修不了用户已装的版本。
- **检查更新返回空**：确认已发布过 `v*` Release 且其中含 `latest.json`；私有仓库的
  `releases/latest/download/*` 需鉴权，当前方案假设仓库为公开仓库。
- **Windows 更新后没有重启**：属正常，安装器会自行重启；若未重启手动打开即可。
