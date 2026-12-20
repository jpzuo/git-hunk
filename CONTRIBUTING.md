# 贡献指南

感谢你愿意为「隙光 · Hunklight」（`git-hunk`）贡献代码、文档或反馈。

本仓库是公开仓库，所有人都可以参与贡献。贡献方式是 **Fork 后提 Pull Request**：你不需要、也不能直接往本仓库推送分支，`main` 分支受保护，只能通过 Pull Request 合并，并由维护者审核后合并。

## 提交代码的流程

1. **Fork 本仓库**到你自己的 GitHub 账号下。
2. **克隆你的 Fork**，并添加上游仓库，方便同步最新代码：

   ```bash
   git clone https://github.com/<你的用户名>/git-hunk.git
   cd git-hunk
   git remote add upstream https://github.com/jpzuo/git-hunk.git
   ```

3. **从最新的 `main` 建一个新分支**，不要直接在 `main` 上改。分支名建议带类型前缀，例如 `feat/hunk-preview`、`fix/stash-pop`、`docs/readme`：

   ```bash
   git fetch upstream
   git switch -c feat/your-feature upstream/main
   ```

4. **在你的分支上开发并提交**。提交信息建议使用 Conventional Commits 格式，例如 `feat: 支持 Hunk 预览`、`fix: 修复暂存区刷新`。
5. **推送到你的 Fork**：

   ```bash
   git push origin feat/your-feature
   ```

6. **向本仓库的 `main` 分支发起 Pull Request**。在 PR 描述里写清：
   - 改了什么、为什么改；
   - 怎么验证的（跑了哪些测试，或手动验证的步骤）；
   - 如果有关联的 Issue，写上 `Closes #编号`。
7. **等待维护者审核**。审核中可能会有修改意见，在同一个分支上继续提交即可，PR 会自动更新。审核通过后由维护者合并。

一个 PR 只做一件事，改动越聚焦越容易被合并。较大的功能或改动方向不确定的，建议先开 Issue 讨论再动手，避免白做。

## 本地开发

### 前置依赖

| 依赖 | 说明 |
|---|---|
| **git** | 必需，Hunk 级暂存 / 丢弃依赖系统 `git apply` |
| **Node.js 24+** 与 **pnpm 11+** | 前端构建 |
| **Rust stable** | 后端编译，建议用 [rustup](https://rustup.rs/) 安装 |
| **MSVC Build Tools**（Windows） | 编译 Rust 后端所需；Linux 需 `webkit2gtk-4.1` 等系统库 |

### 安装与运行

```bash
# 安装前端依赖
pnpm install

# 开发模式：自动启动 Vite 并编译 Rust，前端热更新、改 Rust 自动重启
pnpm tauri dev

# 仅跑前端（浏览器调试 UI，不含 Tauri 壳与后端命令）
pnpm dev
```

### 测试

提 PR 前请至少跑与你改动相关的测试：

```bash
# 前端单元测试（vitest）
pnpm test

# 后端单元 / 端到端测试
cargo test --manifest-path src-tauri/Cargo.toml

# 界面工作流与合并编辑回归（首次需先安装浏览器依赖）
pnpm exec playwright install --with-deps chromium
pnpm test:merge-ui
```

## 提 Issue

- 报 Bug 时请写清：操作系统与版本、应用版本、复现步骤、期望结果与实际结果；有截图或录屏更好。
- 提功能建议时请说明使用场景，以及你期望的行为。

## 约定

- 不要在代码、提交或 PR 里包含密钥、令牌等敏感信息。
- 引入新依赖前请先在 Issue 或 PR 里说明理由。
- 贡献的代码默认以本仓库的 [MIT 许可证](./LICENSE) 发布。
