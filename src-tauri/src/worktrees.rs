//! Worktree creation uses system Git, with one shared repository lock at the command layer.
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use git2::{BranchType, Repository, RepositoryState};
use serde::{Deserialize, Serialize};

use crate::catalog::normalize_path;
use crate::error::{AppError, AppResult};
use crate::operations::{run_git_cli, run_git_cli_with_timeout};

fn invalid(message: impl Into<String>) -> AppError {
    AppError::State(message.into())
}

/// 去掉 Windows 的 verbatim（`\\?\`）前缀。
///
/// `Path::canonicalize` 在 Windows 上总是返回 verbatim 路径，例如
/// `\\?\C:\Users\me\repo`。这类路径对 Rust 的 fs API 友好，但**外部程序不接受**：
/// `git worktree add \\?\C:\... ` 会直接失败并报
/// `could not create leading directories of '//?/C:/...': Invalid argument`。
///
/// 因此凡是把 canonicalize 的结果交给 git（或回传给前端）之前，都必须先经过这里。
fn strip_verbatim(path: &Path) -> PathBuf {
    // 仅在 Windows 上有意义；其它平台保持原样。
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        // UNC 形式 `\\?\UNC\server\share` 要还原成 `\\server\share`
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(rest.to_string());
        }
    }
    path.to_path_buf()
}

pub fn repository_id(repo: &Repository) -> AppResult<String> {
    Ok(normalize_path(
        &repo.commondir().canonicalize()?.to_string_lossy(),
    ))
}

#[derive(Debug, Default, Serialize)]
pub struct WorktreeRecord {
    pub path: String,
    pub head_oid: String,
    pub branch_ref: Option<String>,
    pub bare: bool,
    pub locked: Option<String>,
    pub prunable: Option<String>,
}

pub fn parse_list(output: &str) -> AppResult<Vec<WorktreeRecord>> {
    let mut records = Vec::new();
    let mut current: Option<WorktreeRecord> = None;
    for field in output.split('\0').filter(|field| !field.is_empty()) {
        if let Some(path) = field.strip_prefix("worktree ") {
            if let Some(record) = current.take() {
                records.push(record);
            }
            current = Some(WorktreeRecord {
                path: path.to_owned(),
                ..Default::default()
            });
        } else {
            let record = current
                .as_mut()
                .ok_or_else(|| invalid("无法解析工作树列表"))?;
            let (key, value) = field.split_once(' ').unwrap_or((field, ""));
            match key {
                "HEAD" => record.head_oid = value.to_owned(),
                "branch" => record.branch_ref = Some(value.to_owned()),
                "bare" => record.bare = true,
                "locked" => record.locked = Some(value.to_owned()),
                "prunable" => record.prunable = Some(value.to_owned()),
                _ => {}
            }
        }
    }
    if let Some(record) = current {
        records.push(record);
    }
    if records.is_empty() {
        return Err(invalid("Git 未返回工作树信息"));
    }
    Ok(records)
}

pub fn list(path: &Path) -> AppResult<Vec<WorktreeRecord>> {
    parse_list(&run_git_cli(path, &["worktree", "list", "--porcelain", "-z"])?.stdout)
}

#[derive(Debug, Serialize)]
pub struct WorktreeBranch {
    pub name: String,
    pub reference: String,
    pub oid: String,
    pub occupied_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct WorktreeOptions {
    pub repository_id: String,
    pub main_path: String,
    pub head_oid: String,
    pub branches: Vec<WorktreeBranch>,
    pub groups: Vec<String>,
    pub default_group: String,
}

fn check_source(repo: &Repository) -> AppResult<&Path> {
    if repo.is_bare() {
        return Err(invalid("首版暂不支持从 bare 仓库创建工作树"));
    }
    if repo.state() != RepositoryState::Clean || repo.index()?.has_conflicts() {
        return Err(invalid("请先解决冲突并完成或中止当前 Git 操作"));
    }
    repo.head()
        .and_then(|head| head.peel_to_commit())
        .map_err(|_| invalid("仓库尚无提交，请先创建第一个提交"))?;
    let root = repo.workdir().ok_or(AppError::NoRepo)?;
    if root.join(".gitmodules").exists()
        || repo
            .head()?
            .peel_to_tree()?
            .get_path(Path::new(".gitmodules"))
            .is_ok()
    {
        return Err(invalid("首版暂不支持含子模块配置的仓库"));
    }
    Ok(root)
}

pub fn options(repo: &Repository) -> AppResult<WorktreeOptions> {
    let root = check_source(repo)?;
    let worktrees = list(root)?;
    let branches = repo
        .branches(Some(BranchType::Local))?
        .map(|entry| {
            let (branch, _) = entry?;
            let reference = branch
                .get()
                .name()
                .ok_or_else(|| invalid("分支名称不是有效 UTF-8"))?
                .to_owned();
            Ok(WorktreeBranch {
                name: branch
                    .name()?
                    .ok_or_else(|| invalid("分支名称不是有效 UTF-8"))?
                    .to_owned(),
                oid: branch.get().peel_to_commit()?.id().to_string(),
                occupied_path: worktrees
                    .iter()
                    .find(|wt| wt.branch_ref.as_ref() == Some(&reference))
                    .map(|wt| wt.path.clone()),
                reference,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    Ok(WorktreeOptions {
        repository_id: repository_id(repo)?,
        main_path: worktrees[0].path.clone(),
        head_oid: repo.head()?.peel_to_commit()?.id().to_string(),
        branches,
        groups: Vec::new(),
        default_group: String::new(),
    })
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorktreeMode {
    NewBranch,
    ExistingBranch,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct WorktreeInput {
    pub mode: WorktreeMode,
    pub branch: String,
    pub start_ref: String,
    pub path: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct WorktreePlan {
    pub input: WorktreeInput,
    pub repository_id: String,
    pub reference: String,
    pub oid: String,
}

fn target_path(path: &str) -> AppResult<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(invalid("请选择绝对路径"));
    }
    let name = path
        .file_name()
        .ok_or_else(|| invalid("请输入工作树目录名称"))?;
    let parent = strip_verbatim(
        &path
            .parent()
            .ok_or_else(|| invalid("请选择父目录"))?
            .canonicalize()?,
    );
    if !parent.is_dir() {
        return Err(invalid("父路径不是目录"));
    }
    Ok(parent.join(name))
}

pub fn prepare(repo: &Repository, input: WorktreeInput) -> AppResult<WorktreePlan> {
    let root = check_source(repo)?;
    let worktrees = list(root)?;
    // Ask Git to validate branch-specific rules (including a leading dash and HEAD).
    let validated = run_git_cli(root, &["check-ref-format", "--branch", &input.branch])?;
    if validated.stdout.trim() != input.branch {
        return Err(invalid("请使用完整的分支名称"));
    }
    let reference = format!("refs/heads/{}", input.branch);
    let start = match input.mode {
        WorktreeMode::NewBranch => {
            if repo.find_reference(&reference).is_ok() {
                return Err(invalid("分支已存在，请改名或选择「已有分支」"));
            }
            if input.start_ref != "HEAD" && !input.start_ref.starts_with("refs/heads/") {
                return Err(invalid("请选择本地分支或当前 HEAD 作为起点"));
            }
            input.start_ref.as_str()
        }
        WorktreeMode::ExistingBranch => {
            repo.find_reference(&reference)?;
            if let Some(wt) = worktrees
                .iter()
                .find(|wt| wt.branch_ref.as_ref() == Some(&reference))
            {
                return Err(invalid(format!("分支已被工作树占用：{}", wt.path)));
            }
            reference.as_str()
        }
    };
    let oid = repo
        .revparse_single(start)?
        .peel_to_commit()?
        .id()
        .to_string();
    let path = target_path(&input.path)?;
    match fs::symlink_metadata(&path) {
        Ok(_) => return Err(invalid("目标路径已存在，请选择新的目录名称")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    // 比较用路径也要去 verbatim，否则 `\\?\C:\...` 与 `C:\...` 永远不相等，
    // 重叠检测会静默失效。
    let common = strip_verbatim(&repo.commondir().canonicalize()?);
    if path.starts_with(&common) {
        return Err(invalid("目标目录不能位于 Git 元数据目录内"));
    }
    for wt in worktrees {
        let registered = PathBuf::from(&wt.path);
        // Missing registered worktrees still reserve their path and branch.
        let registered = if registered.exists() {
            strip_verbatim(&registered.canonicalize()?)
        } else {
            registered
        };
        if path.starts_with(&registered) || registered.starts_with(&path) {
            return Err(invalid(format!("目标目录与已有工作树重叠：{}", wt.path)));
        }
    }
    Ok(WorktreePlan {
        input: WorktreeInput {
            path: path.to_string_lossy().into_owned(),
            ..input
        },
        repository_id: repository_id(repo)?,
        reference,
        oid,
    })
}

pub fn add(repo: &Repository, expected: &WorktreePlan) -> AppResult<()> {
    let current = prepare(repo, expected.input.clone())?;
    if &current != expected {
        return Err(invalid("仓库、分支或路径已变化，请返回并重新核对"));
    }
    let input = &expected.input;
    let args = match input.mode {
        WorktreeMode::NewBranch => vec![
            "worktree",
            "add",
            "--no-track",
            "-b",
            &input.branch,
            "--",
            &input.path,
            &expected.oid,
        ],
        WorktreeMode::ExistingBranch => vec!["worktree", "add", "--", &input.path, &input.branch],
    };
    run_git_cli_with_timeout(
        repo.workdir().ok_or(AppError::NoRepo)?,
        &args,
        Duration::from_secs(120),
    )?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CreationState {
    Created,
    Failed,
    Uncertain,
}

#[derive(Debug, Serialize)]
pub struct WorktreeResult {
    pub state: CreationState,
    pub path: String,
    pub branch: String,
    pub error: Option<String>,
    pub catalog_error: Option<String>,
}

/// Called after leaving the cancellable operation, so cancellation cannot skip reconciliation.
pub fn reconcile(
    repo: &Repository,
    plan: &WorktreePlan,
    execution: AppResult<()>,
) -> WorktreeResult {
    let checked = (|| -> AppResult<CreationState> {
        let records = list(repo.workdir().ok_or(AppError::NoRepo)?)?;
        if let Some(record) = records
            .iter()
            .find(|wt| normalize_path(&wt.path) == normalize_path(&plan.input.path))
        {
            let created = Repository::open(&plan.input.path)?;
            let head = created.head()?;
            if record.branch_ref.as_deref() == Some(&plan.reference)
                && record.head_oid == plan.oid
                && head.name() == Some(&plan.reference)
                && head.peel_to_commit()?.id().to_string() == plan.oid
                && repository_id(&created)? == plan.repository_id
            {
                return Ok(CreationState::Created);
            }
            return Ok(CreationState::Uncertain);
        }
        let path_missing = match fs::symlink_metadata(&plan.input.path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
            _ => false,
        };
        let branch_remaining = plan.input.mode == WorktreeMode::NewBranch
            && repo.find_reference(&plan.reference).is_ok();
        Ok(if path_missing && !branch_remaining {
            CreationState::Failed
        } else {
            CreationState::Uncertain
        })
    })();
    let execution_error = execution.err().map(|error| error.to_string());
    let (state, error) = match checked {
        Ok(state) => (state, execution_error),
        Err(error) => (
            CreationState::Uncertain,
            Some(format!(
                "{}结果核对失败：{error}",
                execution_error
                    .map(|s| format!("{s}\n"))
                    .unwrap_or_default()
            )),
        ),
    };
    WorktreeResult {
        state,
        path: plan.input.path.clone(),
        branch: plan.input.branch.clone(),
        error,
        catalog_error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn commit(repo: &Repository, text: &str) -> git2::Oid {
        fs::write(repo.workdir().unwrap().join("file.txt"), text).unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("file.txt")).unwrap();
        index.write().unwrap();
        let oid = index.write_tree().unwrap();
        let tree = repo.find_tree(oid).unwrap();
        let signature = git2::Signature::now("Worktree test", "test@example.com").unwrap();
        let parent = repo.head().ok().map(|head| head.peel_to_commit().unwrap());
        repo.commit(
            Some("HEAD"),
            &signature,
            &signature,
            text,
            &tree,
            &parent.iter().collect::<Vec<_>>(),
        )
        .unwrap()
    }

    #[test]
    fn creates_from_dirty_and_linked_worktrees_with_a_shared_lock() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("主 仓库");
        let repo = Repository::init(&root).unwrap();
        let oid = commit(&repo, "initial");
        fs::write(root.join("file.txt"), "staged").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("file.txt")).unwrap();
        index.write().unwrap();
        fs::write(root.join("file.txt"), "unstaged").unwrap();
        fs::write(root.join("untracked"), "local only").unwrap();
        let before = run_git_cli(&root, &["status", "--porcelain"])
            .unwrap()
            .stdout;
        let target = temp.path().join(if cfg!(windows) {
            "工作 树 feature"
        } else {
            "工作 树\nfeature"
        });
        let plan = prepare(
            &repo,
            WorktreeInput {
                mode: WorktreeMode::NewBranch,
                branch: "feature/login".into(),
                start_ref: "HEAD".into(),
                path: target.to_string_lossy().into_owned(),
            },
        )
        .unwrap();
        let result = reconcile(&repo, &plan, add(&repo, &plan));
        assert!(matches!(result.state, CreationState::Created), "{result:?}");
        assert_eq!(
            before,
            run_git_cli(&root, &["status", "--porcelain"])
                .unwrap()
                .stdout
        );
        let linked = Repository::open(&target).unwrap();
        assert_eq!(linked.head().unwrap().peel_to_commit().unwrap().id(), oid);
        assert_eq!(
            fs::read_to_string(target.join("file.txt")).unwrap(),
            "initial"
        );
        assert!(!target.join("untracked").exists());
        assert!(
            linked
                .find_branch("feature/login", BranchType::Local)
                .unwrap()
                .upstream()
                .is_err()
        );
        let state = crate::state::AppState::new_with_catalog(Default::default(), None);
        assert!(Arc::ptr_eq(
            &state.workspace_gate(root.to_str().unwrap()).unwrap(),
            &state.workspace_gate(target.to_str().unwrap()).unwrap()
        ));
        let next = prepare(
            &linked,
            WorktreeInput {
                mode: WorktreeMode::NewBranch,
                branch: "another".into(),
                start_ref: "HEAD".into(),
                path: temp.path().join("another").to_string_lossy().into_owned(),
            },
        )
        .unwrap();
        add(&linked, &next).unwrap();
        assert_eq!(list(&target).unwrap().len(), 3);
        assert!(
            prepare(
                &repo,
                WorktreeInput {
                    mode: WorktreeMode::ExistingBranch,
                    ..plan.input
                }
            )
            .is_err()
        );
    }

    #[test]
    fn existing_branch_attaches_and_changed_start_requires_confirmation() {
        let temp = tempfile::tempdir().unwrap();
        let repo = Repository::init(temp.path().join("main")).unwrap();
        let oid = commit(&repo, "first");
        let object = repo.find_object(oid, None).unwrap();
        repo.branch("available", &object.peel_to_commit().unwrap(), false)
            .unwrap();
        repo.tag_lightweight("available", &object, false).unwrap();
        let plan = prepare(
            &repo,
            WorktreeInput {
                mode: WorktreeMode::ExistingBranch,
                branch: "available".into(),
                start_ref: "HEAD".into(),
                path: temp.path().join("existing").to_string_lossy().into_owned(),
            },
        )
        .unwrap();
        add(&repo, &plan).unwrap();
        let linked = Repository::open(&plan.input.path).unwrap();
        assert_eq!(linked.head().unwrap().name(), Some("refs/heads/available"));
        let stale = prepare(
            &repo,
            WorktreeInput {
                mode: WorktreeMode::NewBranch,
                branch: "new".into(),
                start_ref: "HEAD".into(),
                path: temp.path().join("new").to_string_lossy().into_owned(),
            },
        )
        .unwrap();
        commit(&repo, "second");
        assert!(
            add(&repo, &stale)
                .unwrap_err()
                .to_string()
                .contains("重新核对")
        );
        assert!(!Path::new(&stale.input.path).exists());
    }
}
