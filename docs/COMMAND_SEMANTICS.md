# 命令行为清单

更新日期：2026-12-19。对应 [命令面板计划 CP-01](./COMMAND_PALETTE_PLAN.md) 与 [命令面板简化方案](./COMMAND_PALETTE_OPTIMIZATION.md)。当前为 67 个主命令、5 个兼容 ID；分支切换、创建、重命名、删除继续按步骤打开（命令面板内嵌；旧 ID 仍可从菜单、快捷键与显式输入执行）；新增当前文件、多选文件和当前 Hunk 的 9 个操作命令。其余兼容 ID 执行时使用主命令的可用性检查与危险操作确认。交互原则：能自动完成的步骤不再让用户点“下一步”或“确认”，只有不可由 Git 恢复的数据丢失动作保留一次确认。

2026-12-18 收敛后：提交、储藏创建、Pull、Push 的平级变体在命令面板中隐藏（`hiddenInPalette`，显式 ID 仍可直达），选项收进主入口的参数层；旧 ID、别名、关键词与快捷键保持可用。

| 主命令 ID | 实际动作与范围 | 兼容 ID / 说明 |
| --- | --- | --- |
| `git.commit` | 面板内打开提交消息层（嵌入 ConventionalCommitForm），可选「仅已暂存 / 全部更改」与 Amend；`Ctrl+Enter` 提交，写前重读状态 | `git.commitStaged`；没有消息时不再只跳侧栏 |
| `git.commitAmend` | 主入口内 Amend 选项的兼容入口；打开同一消息层并预设 Amend；已推送的 HEAD 只显示非阻塞提示，不再追加确认，真正的远端改写由后续强推确认保护 | `git.commitStagedAmend`；已从普通搜索隐藏，显式 ID 仍直达 |
| `git.commitAll` | 兼容入口：面板内打开提交消息层并预设「全部更改」，先暂存全部未暂存及未跟踪文件再提交 | 已从普通搜索隐藏，显式 ID 仍直达 |
| `git.commitAllAmend` | 兼容入口：面板内预设「全部更改 + Amend」 | 已从普通搜索隐藏，显式 ID 仍直达 |
| `git.undoCommit` | 撤销最后一次提交并保留更改；直接执行，不再弹确认，通知提供「查看变更」下一步 | 不等于丢弃文件；内容保留在暂存区 |
| `git.stageAll` | 暂存未暂存及未跟踪文件 | 不执行提交 |
| `git.stageAllTracked` | 仅暂存已跟踪文件的未暂存更改 | 不包含未跟踪文件 |
| `git.stageAllUntracked` | 仅暂存未跟踪文件 | 不包含已跟踪文件的修改 |
| `git.unstageAll` | 取消暂存全部文件 | 不丢弃工作区内容 |
| `git.stageCurrentFile`、`git.unstageCurrentFile`、`git.discardCurrentFile` | 操作当前工作区文件或预览文件对应的变更区域；丢弃在面板内确认并展示真实文件范围 | 丢弃仅处理未暂存修改或未跟踪文件，保留已暂存内容 |
| `git.stageFiles`、`git.unstageFiles`、`git.discardFiles` | 面板内嵌文件选择层，按路径筛选、勾选后执行；丢弃前在面板内列出文件范围确认 | 不默认选中全部 |
| `git.stageCurrentHunk`、`git.unstageCurrentHunk`、`git.discardCurrentHunk` | 操作在工作区 Diff 中点击选定的变更块；丢弃在面板内确认 | 绑定文件、区域和预览版本 |
| `git.cleanAll` | 放弃已暂存、未暂存更改并清理未跟踪文件 | 保留范围确认（面板内一层，列出真实文件） |
| `git.cleanUntracked` | 仅清理未跟踪文件 | 保留范围确认（面板内一层，列出真实文件） |
| `git.fetch` | 从 Git 默认远端提取；显式不修剪 | `all=false, prune=false` |
| `git.fetchPrune` | 从 Git 默认远端提取并修剪该远端失效的跟踪引用 | `all=false, prune=true` |
| `git.fetchAll` | 从全部远端提取；显式不修剪 | `all=true, prune=false` |
| `git.pull` | 面板内嵌远端表单：可选远端、来源分支和普通合并 / Rebase / 仅快进策略；安全路径直接 prepare → apply，不强制预览；同步在目标未变时自动接续 Push | `git.pullRebase`、`git.pullFastForward`、`git.pullAdvanced` 已从普通搜索隐藏，显式 ID 仍打开预设表单 |
| `git.pullRebase` | 兼容入口：打开同一表单并预设 Rebase | 待重放历史含合并提交时在表单内停下改选 |
| `git.pullFastForward` | 兼容入口：打开同一表单并预设仅快进 | 分叉时在表单内停下改选 |
| `git.push` | 面板内嵌远端表单：可选远端、目标分支、设置上游与「更多选项」中的强制推送（force-with-lease）；安全路径直接 prepare → apply | `git.pushForce`、`git.pushAdvanced` 已从普通搜索隐藏，显式 ID 仍打开预设表单 |
| `git.pushForce` | 兼容入口：打开即自动读取远端版本并停在计划页，显示远端与本地 OID 后确认 force-with-lease 覆盖，不再先点“查询并预览” | 不叠加系统确认；拒绝后不自动刷新 lease 重试 |
| `git.publishBranch` | 复用 Push 表单，默认同名目标及设置上游 | 允许不同名目标，仅在远端成功后设置上游 |
| `git.pushTags` | 推送全部本地标签 | 与管理器中推送单个标签区分 |
| `git.stash` | 面板内嵌储藏表单：默认说明可留空直接保存，可勾选包含未跟踪、保留暂存区 | `git.stashIncludeUntracked`、`git.stashKeepIndex` 已从普通搜索隐藏，显式 ID 仍以对应选项打开表单；前者也是源代码管理「储藏工作区」入口，默认包含未跟踪文件并保留暂存区，仅清理未暂存内容 |
| `git.stashPop` | 应用最新 Stash，成功后移除记录 | `git.stashPopLatest`；已从普通搜索隐藏，主入口 `git.stashApply` 内可切换弹出 |
| `git.stashApplyLatest` | 应用最新 Stash，保留记录 | 已从普通搜索隐藏，显式 ID 仍生效 |
| `git.stashApply` | 普通搜索里的主入口：面板内列出储藏记录，默认应用（保留记录），可切换弹出；仓库错误留在层内 | 与 Pop 区分可逆性 |
| `git.stashDrop` | 面板内选择储藏记录并确认删除，展示 `stash@{n}: 说明` 范围 | 删除不可恢复，保留确认 |
| `git.stashDropAll` | 清空全部 Stash | 保留确认（面板内一层，列出全部记录） |
| `git.stashView` | 打开 Stash 列表 | 不直接修改 Stash |
| `git.viewBranches` | 打开通用分支管理器；搜索仅选择已有分支，创建需显式进入表单 | 不再承载分支动作的兼容 ID |
| `git.checkout` | 选择已有本地/远程分支并切换 | `Ctrl+B`；输入简称不再自动创建分支 |
| `git.branch` | 直接打开新分支表单，可选择创建后是否切换 | 默认基于当前 HEAD |
| `git.renameBranch` | 选择本地分支，再输入新名称 | 回车进入重命名步骤 |
| `git.deleteBranch` | 选择非当前的本地分支，再确认删除范围 | 保留强制删除、同时删除远程分支选项 |
| `git.createTag` | 打开创建标签对话框 | 可指定名称、目标和标签选项 |
| `git.viewTags` | 打开标签管理器，用户在其中查看、检出、删除或推送标签 | `git.deleteTag`；原删除入口未直接执行删除，合并展示 |
| `git.cancelOperation` | 请求取消正在执行的 Git 任务 | 与中止 Git 操作状态区分 |
| `git.continueOperation` | 继续当前 merge/rebase/cherry-pick 等操作 | 上下文启用条件在 CP-03/CP-18 完善 |
| `git.abortOperation` | 根据当前 Git 状态中止操作，直接执行并在通知里给出「查看变更」 | 中止为恢复性动作，免确认 |
| `git.mergeAbort`、`git.rebaseAbort`、`git.cherryPickAbort` | 分别调用对应操作的中止实现，直接执行并在通知里给出下一步 | 针对特定状态的动作，免确认 |
| `git.revealInSideBar` | 切换到变更视图 | 不执行 Git 写操作 |
| `git.viewHistory` | 切换到提交历史视图 | 不修改分支或提交 |
| `git.viewFiles` | 切换到文件目录视图 | 不修改文件 |
| `view.searchFiles` | 打开全局内容搜索并聚焦输入框 | 与文件内查找区分 |
| `view.findInFile` | 请求活动文件或 Diff 的查找功能 | 具体作用域在 CP-11 完善 |
| `view.scripts` | 打开脚本视图 | 指定脚本的直接运行命令在 CP-17 接入 |
| `git.refresh` | 刷新仓库状态和提交历史 | 不执行网络同步 |
| `git.openDiff` | 打开当前列表中首个变更的 Diff | 文件及 staged/unstaged 区域选择在 CP-13 完善 |
| `workspace.open` | 打开本地仓库目录选择器 | 不执行初始化或克隆 |
| `workspace.close` | 关闭当前工作区 | 与快捷键按焦点关闭标签页的行为区分，CP-11 统一绑定 |
| `workspace.next`、`workspace.prev` | 切换至下一个或上一个已打开工作区 | 不打开新仓库 |
| `workspace.catalog` | 打开仓库与项目分组管理中心 | 不自动导入仓库 |
| `workspace.closeOthers` | 关闭其他工作区 | 保留当前工作区 |
| `app.showAbout` | 打开关于与更新对话框，用户可在其中手动检查更新 | `app.checkUpdates`；原入口均只打开同一弹窗，合并后标题明确该行为 |
| `view.zoomIn`、`view.zoomOut`、`view.zoomReset` | 放大、缩小或重置界面缩放 | 不影响文件内容 |

默认远端由系统 Git 根据当前分支上游等配置选择，不固定写死为 `origin`。Fetch 显式传入 `--no-all` / `--all` 和 `--no-prune` / `--prune`，防止用户的 `fetch.all`、`fetch.prune` 或远端 prune 配置改变面板所声明的选项；`all=true` 与指定单远端互斥。API 同时支持全部远端并修剪的组合，但不会将该行为隐含在普通 Fetch 中。变更面板原有 Fetch All 按钮同步使用全部远端、不修剪。

变更与脚本/终端交互同步简化：在工作区有未保存草稿时，关闭、退出、切分支、暂存等操作先静默保存草稿，只有保存失败才询问；移入回收站的删除不再确认，永久删除保留一次；创建工作树改为单表单一次提交；脚本运行标签按工作区隔离，停止后自动关闭且迟到事件不会复活；标签管理器在打开子弹窗时保持过滤与折叠状态。

兼容 ID 仅是主命令的另一种标识，不保留重复业务实现。分支的基本操作已能直接进入对应流程；更多参数和标签对象选择仍由 CP-04、CP-14、CP-15 后续完善。

验证覆盖：命令与 IPC 单测检查旧 ID、去重、搜索关键词、确认、Fetch/Stash 参数和提交范围；真实 Git 测试覆盖双远端、默认上游选择、失效引用修剪、配置覆盖，以及未跟踪文件与暂存区保留；浏览器回归覆盖面板到 IPC 的选项传递和旧提交 ID。
