//! Single-branch remote workflows. Network operations use system Git.
use crate::error::{AppError, AppResult};
use crate::operations::{
    self, MergeMode, MergePlan, MergeResult, run_git_cli, run_git_cli_network,
    run_git_cli_with_timeout,
};
use git2::{Direction, ErrorCode, Oid, Repository};
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// 只读的 ls-remote 探测不应拖住整个发布/推送流程。
const REMOTE_PROBE_TIMEOUT: Duration = Duration::from_secs(30);

fn invalid(message: impl Into<String>) -> AppError {
    AppError::State(message.into())
}
fn root(repo: &Repository) -> AppResult<&std::path::Path> {
    repo.workdir().ok_or(AppError::NoRepo)
}
fn config(repo: &Repository, key: &str) -> AppResult<Option<String>> {
    match repo.config()?.get_string(key) {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.code() == ErrorCode::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalBranch {
    pub repository_id: String,
    pub reference: String,
    pub oid: String,
}
fn local(repo: &Repository, clean: bool) -> AppResult<LocalBranch> {
    let status = crate::git::read_status(repo)?;
    if !status.has_head || status.detached {
        return Err(invalid("请先创建提交并切换到本地分支"));
    }
    if status.operation.is_some() || repo.index()?.has_conflicts() {
        return Err(invalid("请先完成或中止当前 Git 操作并解决冲突"));
    }
    if clean && (!status.staged.is_empty() || !status.unstaged.is_empty()) {
        return Err(invalid("请先提交或自行 Stash 已跟踪文件的更改"));
    }
    let head = repo.head()?;
    Ok(LocalBranch {
        repository_id: status.repository_id,
        reference: head
            .name()
            .ok_or_else(|| invalid("分支名不是 UTF-8"))?
            .into(),
        oid: head.peel_to_commit()?.id().to_string(),
    })
}
fn validate_branch(repo: &Repository, branch: &str) -> AppResult<String> {
    let checked = run_git_cli(root(repo)?, &["check-ref-format", "--branch", branch])?;
    if checked.stdout.trim() != branch {
        return Err(invalid("请输入完整分支名称"));
    }
    Ok(format!("refs/heads/{branch}"))
}
fn urls(repo: &Repository, remote: &str, push: bool) -> AppResult<Vec<String>> {
    repo.find_remote(remote)?;
    let mut args = vec!["remote", "get-url", "--all"];
    if push {
        args.push("--push");
    }
    args.extend(["--", remote]);
    Ok(run_git_cli(root(repo)?, &args)?
        .stdout
        .lines()
        .map(str::to_owned)
        .collect())
}
fn endpoint(repo: &Repository, remote: &str, push: bool) -> AppResult<String> {
    let values = urls(repo, remote, push)?;
    if push && values.len() != 1 {
        return Err(invalid("首版不支持多个 push URL，请选择单目标远端"));
    }
    values
        .into_iter()
        .next()
        .ok_or_else(|| invalid("远端没有可用地址"))
}
fn tracking_ref(repo: &Repository, remote: &str, source: &str) -> AppResult<String> {
    for spec in repo.find_remote(remote)?.refspecs() {
        if spec.direction() == Direction::Fetch && spec.src_matches(source) {
            let mapped = spec.transform(source)?;
            let mapped = mapped
                .as_str()
                .ok_or_else(|| invalid("跟踪引用不是 UTF-8"))?;
            if mapped.starts_with("refs/remotes/") {
                return Ok(mapped.into());
            }
        }
    }
    Ok(format!(
        "refs/remotes/{remote}/{}",
        source.trim_start_matches("refs/heads/")
    ))
}

#[derive(Serialize)]
pub struct RemoteChoice {
    pub name: String,
    pub fetch_url: String,
    pub push_urls: Vec<String>,
}
#[derive(Serialize)]
pub struct RemoteOptions {
    pub local: LocalBranch,
    pub remotes: Vec<RemoteChoice>,
    pub pull_remote: Option<String>,
    pub pull_branch: Option<String>,
    pub push_remote: Option<String>,
    pub push_branch: Option<String>,
    pub has_upstream: bool,
}
pub fn options(repo: &Repository) -> AppResult<RemoteOptions> {
    let local = local(repo, false)?;
    let branch = local.reference.trim_start_matches("refs/heads/");
    let pull_remote = config(repo, &format!("branch.{branch}.remote"))?;
    let pull_branch = config(repo, &format!("branch.{branch}.merge"))?
        .map(|v| v.trim_start_matches("refs/heads/").to_owned());
    let remotes = repo
        .remotes()?
        .iter()
        .flatten()
        .map(|name| {
            Ok(RemoteChoice {
                name: name.into(),
                fetch_url: endpoint(repo, name, false)?,
                push_urls: urls(repo, name, true)?,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let push_remote = config(repo, &format!("branch.{branch}.pushRemote"))?
        .or(config(repo, "remote.pushDefault")?)
        .or(pull_remote.clone())
        .or_else(|| {
            if remotes.len() == 1 {
                Some(remotes[0].name.clone())
            } else {
                None
            }
        })
        .filter(|name| remotes.iter().any(|remote| &remote.name == name));
    let mut push_branch = None;
    if let Some(remote_name) = push_remote.as_deref() {
        let resolved = run_git_cli(
            root(repo)?,
            &[
                "rev-parse",
                "--symbolic-full-name",
                &format!("{branch}@{{push}}"),
            ],
        );
        if let Ok(resolved) = resolved {
            let remote = repo.find_remote(remote_name)?;
            for spec in remote.refspecs() {
                if spec.direction() == Direction::Fetch && spec.dst_matches(resolved.stdout.trim())
                {
                    push_branch = spec
                        .rtransform(resolved.stdout.trim())?
                        .as_str()
                        .map(|v| v.trim_start_matches("refs/heads/").to_owned());
                    break;
                }
            }
        }
        // No upstream yet: publishing defaults to a same-name remote branch.
        if pull_branch.is_none() {
            push_branch = Some(branch.into());
        }
    }
    let has_upstream = pull_remote.is_some() && pull_branch.is_some();
    Ok(RemoteOptions {
        local,
        remotes,
        pull_remote,
        pull_branch,
        push_remote,
        push_branch,
        has_upstream,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PullStrategy {
    Merge,
    Rebase,
    FfOnly,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct PullPlan {
    pub remote: String,
    pub branch: String,
    pub endpoint: String,
    pub strategy: PullStrategy,
    pub merge: MergePlan,
    pub outgoing_count: usize,
    pub rebase_has_merges: bool,
}
pub fn prepare_pull(
    repo: &Repository,
    remote: &str,
    branch: &str,
    strategy: PullStrategy,
) -> AppResult<PullPlan> {
    let before = local(repo, true)?;
    let source = validate_branch(repo, branch)?;
    let endpoint = endpoint(repo, remote, false)?;
    let tracking = tracking_ref(repo, remote, &source)?;
    let spec = format!("+{source}:{tracking}");
    run_git_cli_network(
        root(repo)?,
        &[
            "fetch",
            "--no-tags",
            "--no-prune",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            "--",
            &endpoint,
            &spec,
        ],
    )?;
    if local(repo, true)? != before {
        return Err(invalid("远端已获取，但本地分支已变化，请重新预览"));
    }
    let mode = if strategy == PullStrategy::FfOnly {
        MergeMode::FfOnly
    } else {
        MergeMode::Normal
    };
    let merge = operations::prepare_merge(repo, &tracking, mode)
        .map_err(|error| invalid(format!("远端已获取，预览失败：{error}")))?;
    let mut walk = repo.revwalk()?;
    walk.push(Oid::from_str(&merge.target_oid)?)?;
    walk.hide(Oid::from_str(&merge.source_oid)?)?;
    let mut outgoing_count = 0;
    let mut rebase_has_merges = false;
    for oid in walk {
        outgoing_count += 1;
        rebase_has_merges |= repo.find_commit(oid?)?.parent_count() > 1;
    }
    Ok(PullPlan {
        remote: remote.into(),
        branch: branch.into(),
        endpoint,
        strategy,
        merge,
        outgoing_count,
        rebase_has_merges,
    })
}
pub fn apply_pull(repo: &Repository, plan: &PullPlan) -> AppResult<MergeResult> {
    if endpoint(repo, &plan.remote, false)? != plan.endpoint {
        return Err(invalid("Fetch 已完成，但远端地址已变化，请重新预览"));
    }
    let mut expected = operations::prepare_merge(repo, &plan.merge.source_ref, plan.merge.mode)?;
    if expected != plan.merge {
        return Err(invalid("Fetch 已完成，但本地或跟踪分支已变化，请重新预览"));
    }
    // Strategy can change on the confirmation page without fetching again.
    expected.mode = if plan.strategy == PullStrategy::FfOnly {
        MergeMode::FfOnly
    } else {
        MergeMode::Normal
    };
    let execution = if plan.strategy == PullStrategy::Rebase && expected.relation == "diverged" {
        let mut walk = repo.revwalk()?;
        walk.push(Oid::from_str(&expected.target_oid)?)?;
        walk.hide(Oid::from_str(&expected.source_oid)?)?;
        for oid in walk {
            if repo.find_commit(oid?)?.parent_count() > 1 {
                return Err(invalid("待重放历史包含合并提交，请改选普通合并"));
            }
        }
        run_git_cli_network(
            root(repo)?,
            &[
                "rebase",
                "--no-autostash",
                "--no-rebase-merges",
                "--no-fork-point",
                "--no-update-refs",
                "--no-autosquash",
                &expected.source_oid,
            ],
        )
    } else {
        operations::execute_merge(
            repo,
            &expected,
            &format!(
                "Merge {}/{} into {}",
                plan.remote,
                plan.branch,
                expected.target_ref.trim_start_matches("refs/heads/")
            ),
        )
    };
    let mut result = operations::read_merge_result(repo, &expected, execution)?;
    if operations::repository_operation(repo).as_deref() == Some("rebase")
        && result.conflict_count == 0
    {
        result.outcome = "rebase_paused".into();
    } else if plan.strategy == PullStrategy::Rebase && result.outcome == "merged" {
        result.outcome = "rebased".into();
    }
    Ok(result)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PushMode {
    Normal,
    Force,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct PushPlan {
    pub local: LocalBranch,
    pub remote: String,
    pub branch: String,
    pub endpoint: String,
    pub mode: PushMode,
    pub set_upstream: bool,
    pub remote_oid: Option<String>,
    pub ahead: Option<usize>,
    pub behind: Option<usize>,
}
fn remote_oid(repo: &Repository, endpoint: &str, reference: &str) -> AppResult<Option<String>> {
    let result = run_git_cli_with_timeout(
        root(repo)?,
        &["ls-remote", "--refs", "--", endpoint, reference],
        REMOTE_PROBE_TIMEOUT,
    )?;
    for line in result.stdout.lines() {
        if let Some((oid, name)) = line.split_once('\t') {
            if name == reference {
                Oid::from_str(oid)?;
                return Ok(Some(oid.into()));
            }
        }
    }
    Ok(None)
}
pub fn prepare_push(
    repo: &Repository,
    remote: &str,
    branch: &str,
    mode: PushMode,
    set_upstream: bool,
) -> AppResult<PushPlan> {
    let local = local(repo, false)?;
    let reference = validate_branch(repo, branch)?;
    let endpoint = endpoint(repo, remote, true)?;
    let remote_oid = remote_oid(repo, &endpoint, &reference)?;
    let counts = match remote_oid.as_deref() {
        Some(oid) if repo.find_commit(Oid::from_str(oid)?).is_ok() => {
            Some(repo.graph_ahead_behind(Oid::from_str(&local.oid)?, Oid::from_str(oid)?)?)
        }
        _ => None,
    };
    Ok(PushPlan {
        local,
        remote: remote.into(),
        branch: branch.into(),
        endpoint,
        mode,
        set_upstream,
        remote_oid,
        ahead: counts.map(|v| v.0),
        behind: counts.map(|v| v.1),
    })
}

#[derive(Debug, Serialize)]
pub struct PushResult {
    pub outcome: String,
    pub stdout: String,
    pub error: Option<String>,
    pub local_error: Option<String>,
}
pub fn apply_push(repo: &Repository, plan: &PushPlan) -> AppResult<PushResult> {
    if local(repo, false)? != plan.local || endpoint(repo, &plan.remote, true)? != plan.endpoint {
        return Err(invalid("本地分支或推送地址已变化，请重新确认"));
    }
    let target = validate_branch(repo, &plan.branch)?;
    let spec = format!("{}:{target}", plan.local.reference);
    let lease = format!(
        "--force-with-lease={target}:{}",
        plan.remote_oid.as_deref().unwrap_or("")
    );
    let mut args = vec![
        "push",
        "--porcelain",
        "--no-follow-tags",
        "--recurse-submodules=no",
    ];
    if plan.mode == PushMode::Force || plan.remote_oid.is_none() {
        args.push(&lease);
    }
    args.extend(["--", &plan.endpoint, &spec]);
    let execution =
        crate::process::run_git_allow_failure(root(repo)?, &args, Duration::from_secs(120));
    let mut result = match execution {
        Ok(output) => {
            let rejected = output.stdout.lines().any(|line| line.starts_with("!\t"));
            PushResult {
                outcome: if output.success {
                    "pushed"
                } else if rejected {
                    "rejected"
                } else {
                    "unknown"
                }
                .into(),
                stdout: format!("{}{}", output.stdout, output.stderr),
                error: None,
                local_error: None,
            }
        }
        Err(error) => PushResult {
            outcome: "unknown".into(),
            stdout: String::new(),
            error: Some(error.to_string()),
            local_error: None,
        },
    };
    if result.outcome == "pushed" {
        result.local_error = finish_push(repo, plan).err().map(|e| e.to_string());
    }
    Ok(result)
}
fn finish_push(repo: &Repository, plan: &PushPlan) -> AppResult<()> {
    if endpoint(repo, &plan.remote, false)? == plan.endpoint {
        let tracking = tracking_ref(repo, &plan.remote, &format!("refs/heads/{}", plan.branch))?;
        repo.reference(
            &tracking,
            Oid::from_str(&plan.local.oid)?,
            true,
            "push confirmed",
        )?;
    }
    if plan.set_upstream {
        let branch = plan.local.reference.trim_start_matches("refs/heads/");
        let mut cfg = repo.config()?;
        cfg.set_str(&format!("branch.{branch}.remote"), &plan.remote)?;
        cfg.set_str(
            &format!("branch.{branch}.merge"),
            &format!("refs/heads/{}", plan.branch),
        )?;
    }
    Ok(())
}
pub fn check_push(repo: &Repository, plan: &PushPlan, repair_local: bool) -> AppResult<PushResult> {
    if endpoint(repo, &plan.remote, true)? != plan.endpoint {
        return Err(invalid("推送地址已变化，无法核对原目标"));
    }
    let oid = remote_oid(repo, &plan.endpoint, &format!("refs/heads/{}", plan.branch))?;
    let updated = oid.as_deref() == Some(&plan.local.oid);
    let local_error = if updated && repair_local {
        finish_push(repo, plan).err().map(|e| e.to_string())
    } else {
        None
    };
    Ok(PushResult {
        outcome: if updated {
            "pushed"
        } else if oid == plan.remote_oid {
            "unchanged"
        } else {
            "changed"
        }
        .into(),
        stdout: format!("当前远端版本：{}", oid.as_deref().unwrap_or("分支不存在")),
        error: None,
        local_error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path};
    fn git(root: &Path, args: &[&str]) -> String {
        run_git_cli(root, args).unwrap().stdout
    }
    fn identity(path: &Path) {
        git(path, &["config", "user.name", "Remote test"]);
        git(path, &["config", "user.email", "test@example.com"]);
        git(path, &["config", "commit.gpgsign", "false"]);
    }
    fn commit(path: &Path, file: &str, text: &str) {
        fs::write(path.join(file), text).unwrap();
        git(path, &["add", "--", file]);
        git(path, &["commit", "-m", text]);
    }
    fn setup() -> (tempfile::TempDir, Repository, Repository) {
        let dir = tempfile::tempdir().unwrap();
        let seed_path = dir.path().join("seed");
        fs::create_dir(&seed_path).unwrap();
        git(&seed_path, &["init", "-b", "main"]);
        identity(&seed_path);
        commit(&seed_path, "file.txt", "base\n");
        let bare = dir.path().join("remote.git");
        Repository::init_bare(&bare).unwrap();
        git(
            &seed_path,
            &["remote", "add", "origin", bare.to_str().unwrap()],
        );
        git(&seed_path, &["push", "-u", "origin", "main"]);
        git(&bare, &["symbolic-ref", "HEAD", "refs/heads/main"]);
        let local_path = dir.path().join("local");
        git(
            dir.path(),
            &[
                "clone",
                bare.to_str().unwrap(),
                local_path.to_str().unwrap(),
            ],
        );
        identity(&local_path);
        let local = Repository::open(&local_path).unwrap();
        let seed = Repository::open(seed_path).unwrap();
        (dir, local, seed)
    }
    #[test]
    fn pull_fetch_preview_strategies_and_conflict_recovery() {
        let (_dir, repo, seed) = setup();
        let path = root(&repo).unwrap();
        let producer = root(&seed).unwrap();
        repo.config()
            .unwrap()
            .set_bool("pull.rebase", true)
            .unwrap();
        commit(producer, "remote.txt", "remote\n");
        git(producer, &["push"]);
        let before = repo.head().unwrap().target();
        let plan = prepare_pull(&repo, "origin", "main", PullStrategy::FfOnly).unwrap();
        assert_eq!(repo.head().unwrap().target(), before);
        assert_eq!(apply_pull(&repo, &plan).unwrap().outcome, "fast_forwarded");
        commit(path, "file.txt", "local\n");
        commit(producer, "file.txt", "remote conflict\n");
        git(producer, &["push"]);
        let mut plan = prepare_pull(&repo, "origin", "main", PullStrategy::FfOnly).unwrap();
        assert_eq!(apply_pull(&repo, &plan).unwrap().outcome, "failed");
        plan.strategy = PullStrategy::Rebase;
        assert_eq!(apply_pull(&repo, &plan).unwrap().outcome, "conflicted");
        operations::abort_operation(&Repository::open(path).unwrap()).unwrap();
        plan.strategy = PullStrategy::Merge;
        let result = apply_pull(&Repository::open(path).unwrap(), &plan).unwrap();
        assert_eq!(result.outcome, "conflicted");
        fs::write(path.join("file.txt"), "resolved\n").unwrap();
        git(path, &["add", "file.txt"]);
        operations::continue_operation(&Repository::open(path).unwrap()).unwrap();
        assert_eq!(
            repo.head()
                .unwrap()
                .peel_to_commit()
                .unwrap()
                .parent_count(),
            2
        );
        let source = seed.head().unwrap().target().unwrap().to_string();
        git(path, &["reset", "--hard", &source]);
        commit(path, "local.txt", "linear local\n");
        commit(producer, "next.txt", "next remote\n");
        git(producer, &["push"]);
        let plan = prepare_pull(
            &Repository::open(path).unwrap(),
            "origin",
            "main",
            PullStrategy::Rebase,
        )
        .unwrap();
        assert_eq!(
            apply_pull(&Repository::open(path).unwrap(), &plan)
                .unwrap()
                .outcome,
            "rebased"
        );
        assert!(
            repo.graph_descendant_of(
                repo.head().unwrap().target().unwrap(),
                seed.head().unwrap().target().unwrap()
            )
            .unwrap()
        );
    }
    #[test]
    fn push_publish_different_upstream_and_explicit_lease() {
        let (dir, repo, seed) = setup();
        let path = root(&repo).unwrap();
        let producer = root(&seed).unwrap();
        let other_path = dir.path().join("other.git");
        let other = Repository::init_bare(&other_path).unwrap();
        git(
            path,
            &["remote", "add", "other", other_path.to_str().unwrap()],
        );
        git(path, &["checkout", "-b", "feature/local"]);
        fs::write(path.join("untracked"), "keep local").unwrap();
        let plan = prepare_push(&repo, "other", "review/target", PushMode::Normal, true).unwrap();
        assert!(plan.remote_oid.is_none());
        assert_eq!(apply_push(&repo, &plan).unwrap().outcome, "pushed");
        assert_eq!(
            options(&repo).unwrap().pull_branch.as_deref(),
            Some("review/target")
        );
        assert!(!crate::git::read_status(&repo).unwrap().needs_publish);
        assert_eq!(
            other
                .find_reference("refs/heads/review/target")
                .unwrap()
                .target()
                .unwrap()
                .to_string(),
            plan.local.oid
        );
        commit(path, "local.txt", "local update\n");
        let stale = prepare_push(&repo, "other", "review/target", PushMode::Force, false).unwrap();
        commit(producer, "remote.txt", "other writer\n");
        git(
            producer,
            &[
                "push",
                other_path.to_str().unwrap(),
                "HEAD:refs/heads/review/target",
            ],
        );
        assert_eq!(apply_push(&repo, &stale).unwrap().outcome, "rejected");
        let refreshed =
            prepare_push(&repo, "other", "review/target", PushMode::Force, false).unwrap();
        assert_eq!(apply_push(&repo, &refreshed).unwrap().outcome, "pushed");
        assert_eq!(
            check_push(&repo, &refreshed, true).unwrap().outcome,
            "pushed"
        );
        commit(path, "local.txt", "normal next\n");
        let next = prepare_push(&repo, "other", "review/target", PushMode::Normal, false).unwrap();
        assert_eq!(apply_push(&repo, &next).unwrap().outcome, "pushed");
        assert!(other.find_reference("refs/heads/main").is_err());
    }
}
