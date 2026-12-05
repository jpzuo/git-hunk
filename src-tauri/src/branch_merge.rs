use git2::{ErrorCode, Repository};
use serde::{Deserialize, Serialize};
use std::time::Duration;

use super::{repository_operation, run_git_cli_with_timeout};
use crate::error::{AppError, AppResult};
use crate::model::SyncResult;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MergeMode {
    Normal,
    NoFf,
    FfOnly,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct MergePlan {
    pub repository_id: String,
    pub target_ref: String,
    pub target_oid: String,
    pub source_ref: String,
    pub source_oid: String,
    pub mode: MergeMode,
    pub relation: String,
    pub incoming_count: usize,
}

pub fn prepare_merge(repo: &Repository, source_ref: &str, mode: MergeMode) -> AppResult<MergePlan> {
    let status = crate::git::read_status(repo)?;
    let invalid = |message: &str| AppError::State(message.into());
    if !status.has_head {
        return Err(invalid("仓库尚无提交"));
    }
    if status.detached {
        return Err(invalid("请先切换到本地分支"));
    }
    if status.operation.is_some() || repo.index()?.has_conflicts() {
        return Err(invalid("请先解决冲突并完成或中止当前 Git 操作"));
    }
    if !status.staged.is_empty() || !status.unstaged.is_empty() {
        return Err(invalid("请先提交或自行 Stash 已跟踪文件的更改"));
    }
    if !source_ref.starts_with("refs/heads/") && !source_ref.starts_with("refs/remotes/") {
        return Err(invalid("请选择本地分支或远程跟踪分支"));
    }
    let head = repo.head()?;
    let target_ref = head
        .name()
        .ok_or_else(|| invalid("目标分支名不是有效 UTF-8"))?
        .to_owned();
    if source_ref == target_ref {
        return Err(invalid("不能将当前分支合入自身"));
    }
    let target = head.peel_to_commit()?.id();
    let source = repo.find_reference(source_ref)?.peel_to_commit()?.id();
    let relation = if source == target || repo.graph_descendant_of(target, source)? {
        "up_to_date"
    } else if repo.graph_descendant_of(source, target)? {
        "fast_forward"
    } else {
        match repo.merge_base(target, source) {
            Ok(_) => "diverged",
            Err(error) if error.code() == ErrorCode::NotFound => "unrelated",
            Err(error) => return Err(error.into()),
        }
    };
    let mut walk = repo.revwalk()?;
    walk.push(source)?;
    walk.hide(target)?;
    let incoming_count = walk.try_fold(0usize, |count, oid| oid.map(|_| count + 1))?;
    Ok(MergePlan {
        repository_id: status.repository_id,
        target_ref,
        target_oid: target.to_string(),
        source_ref: source_ref.to_owned(),
        source_oid: source.to_string(),
        mode,
        relation: relation.into(),
        incoming_count,
    })
}

pub fn execute_merge(repo: &Repository, plan: &MergePlan, message: &str) -> AppResult<SyncResult> {
    if plan.relation == "up_to_date" {
        return Ok(SyncResult {
            success: true,
            stdout: "无需合并".into(),
            stderr: String::new(),
        });
    }
    if plan.relation == "unrelated" {
        return Err(AppError::State("首版不支持合并无共同历史的分支".into()));
    }
    let flag = match plan.mode {
        MergeMode::Normal => "--ff",
        MergeMode::NoFf => "--no-ff",
        MergeMode::FfOnly => "--ff-only",
    };
    let default_message = format!(
        "Merge branch '{}' into '{}'",
        plan.source_ref, plan.target_ref
    );
    let message = if message.trim().is_empty() {
        &default_message
    } else {
        message
    };
    run_git_cli_with_timeout(
        repo.workdir().ok_or(AppError::NoRepo)?,
        &[
            "merge",
            flag,
            "--commit",
            "--no-edit",
            "--no-autostash",
            "--no-squash",
            "-m",
            message,
            "--",
            &plan.source_oid,
        ],
        Duration::from_secs(120),
    )
}

#[derive(Debug, Serialize)]
pub struct MergeResult {
    pub outcome: String,
    pub before_oid: String,
    pub after_oid: String,
    pub conflict_count: usize,
    pub stdout: String,
    pub error: Option<String>,
}

// Read after the cancellable subprocess context has ended, including on conflict.
pub fn read_merge_result(
    repo: &Repository,
    plan: &MergePlan,
    execution: AppResult<SyncResult>,
) -> AppResult<MergeResult> {
    let after_oid = repo.head()?.peel_to_commit()?.id().to_string();
    // Git CLI updates the index outside libgit2; refresh its cached handle first.
    let mut index = repo.index()?;
    index.read(true)?;
    let conflict_count = index.conflicts()?.collect::<Result<Vec<_>, _>>()?.len();
    let outcome = if conflict_count > 0 {
        "conflicted"
    } else if repository_operation(repo).as_deref() == Some("merge") {
        "needs_commit"
    } else if after_oid != plan.target_oid {
        if after_oid == plan.source_oid {
            "fast_forwarded"
        } else {
            "merged"
        }
    } else if plan.relation == "up_to_date" && execution.is_ok() {
        "up_to_date"
    } else {
        "failed"
    };
    let (stdout, error) = match execution {
        Ok(output) => (format!("{}{}", output.stdout, output.stderr), None),
        Err(error) => (String::new(), Some(error.to_string())),
    };
    Ok(MergeResult {
        outcome: outcome.into(),
        before_oid: plan.target_oid.clone(),
        after_oid,
        conflict_count,
        stdout,
        error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::operations::{abort_operation, continue_operation, run_git_cli};
    use std::{fs, path::Path};

    fn git(root: &Path, args: &[&str]) -> String {
        run_git_cli(root, args).unwrap().stdout
    }
    fn setup() -> (tempfile::TempDir, Repository) {
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-b", "main"]);
        git(dir.path(), &["config", "user.name", "Merge test"]);
        git(dir.path(), &["config", "user.email", "test@example.com"]);
        git(dir.path(), &["config", "commit.gpgsign", "false"]);
        // 与开发者全局配置解耦：Windows 的 core.autocrlf 会把检出内容转成 CRLF，
        // 让针对工作区文本的断言在本地失败、在 Linux CI 通过。
        git(dir.path(), &["config", "core.autocrlf", "false"]);
        let repo = Repository::open(dir.path()).unwrap();
        commit(dir.path(), "file.txt", "base\n");
        (dir, repo)
    }
    fn commit(root: &Path, path: &str, text: &str) {
        fs::write(root.join(path), text).unwrap();
        git(root, &["add", "--", path]);
        git(root, &["commit", "-m", text]);
    }
    fn merge(repo: &Repository, source: &str, mode: MergeMode) -> MergeResult {
        let plan = prepare_merge(repo, source, mode).unwrap();
        read_merge_result(
            repo,
            &plan,
            execute_merge(repo, &plan, "Integration message"),
        )
        .unwrap()
    }

    #[test]
    fn normal_fast_forward_and_explicit_merge_modes() {
        let (dir, repo) = setup();
        let root = dir.path();
        let base = repo.head().unwrap().target().unwrap().to_string();
        git(root, &["checkout", "-b", "topic"]);
        commit(root, "topic.txt", "topic\n");
        let source = repo.head().unwrap().target().unwrap();
        repo.reference("refs/remotes/origin/topic", source, true, "fixture")
            .unwrap();
        git(root, &["checkout", "main"]);
        assert_eq!(
            merge(&repo, "refs/remotes/origin/topic", MergeMode::Normal).outcome,
            "fast_forwarded"
        );
        assert_eq!(
            merge(&repo, "refs/heads/topic", MergeMode::Normal).outcome,
            "up_to_date"
        );
        git(root, &["reset", "--hard", &base]);
        assert_eq!(
            merge(&repo, "refs/heads/topic", MergeMode::NoFf).outcome,
            "merged"
        );
        assert_eq!(
            repo.head()
                .unwrap()
                .peel_to_commit()
                .unwrap()
                .parent_count(),
            2
        );
        git(root, &["reset", "--hard", &base]);
        commit(root, "main.txt", "main\n");
        let before = repo.head().unwrap().target();
        let refused = merge(&repo, "refs/heads/topic", MergeMode::FfOnly);
        assert_eq!(refused.outcome, "failed");
        assert!(refused.error.is_some());
        assert_eq!(repo.head().unwrap().target(), before);
        assert_eq!(
            merge(&repo, "refs/heads/topic", MergeMode::Normal).outcome,
            "merged"
        );
        assert_eq!(
            repo.head()
                .unwrap()
                .peel_to_commit()
                .unwrap()
                .parent_count(),
            2
        );
    }

    #[test]
    fn conflicts_can_be_aborted_or_resolved_with_the_confirmed_message() {
        let (dir, repo) = setup();
        let root = dir.path();
        git(root, &["checkout", "-b", "topic"]);
        commit(root, "file.txt", "topic\n");
        git(root, &["checkout", "main"]);
        commit(root, "file.txt", "main\n");
        let before = repo.head().unwrap().target();
        let result = merge(&repo, "refs/heads/topic", MergeMode::Normal);
        assert_eq!(result.outcome, "conflicted");
        assert_eq!(result.conflict_count, 1);
        abort_operation(&repo).unwrap();
        assert_eq!(repo.head().unwrap().target(), before);
        assert_eq!(fs::read_to_string(root.join("file.txt")).unwrap(), "main\n");
        assert_eq!(
            merge(&repo, "refs/heads/topic", MergeMode::Normal).outcome,
            "conflicted"
        );
        fs::write(root.join("file.txt"), "resolved\n").unwrap();
        git(root, &["add", "file.txt"]);
        continue_operation(&Repository::open(root).unwrap()).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.parent_count(), 2);
        assert!(head.message().unwrap().contains("Integration message"));
        assert_eq!(repository_operation(&repo), None);
    }
}
