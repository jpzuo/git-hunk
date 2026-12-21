//! Multi-commit execution for the AI commit planner.
//!
//! The command in this module is deliberately narrow: it turns an already
//! confirmed, fingerprinted plan into one or more ordinary commits. All tree
//! construction happens in a temporary index; the only Git command that sees
//! those indexes is a real `git commit`, so hooks, signing and reflog handling
//! stay identical to a normal commit. The working tree is never checked out or
//! rewritten.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use git2::{DiffOptions, Index, IndexEntry, Oid, Repository, RepositoryState};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use crate::ai::context::collect_change_snapshot;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

const JOURNAL_DIR: &str = "git-hunk-commit-plan";
const JOURNAL_FILE: &str = "journal.json";
const INDEX_BACKUP: &str = "index.backup";
const INDEX_TARGET: &str = "index.target";
const JOURNAL_VERSION: u32 = 1;
const MAX_GIT_OUTPUT: usize = 16 * 1024;

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// One commit in the user-confirmed plan. `type` is a Rust keyword, hence the
/// raw identifier plus an explicit serde name for the wire format.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitPlanCommit {
    pub unit_ids: Vec<u32>,
    #[serde(rename = "type")]
    pub r#type: String,
    #[serde(default)]
    pub scope: String,
    pub subject: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub breaking: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitPlanRequest {
    pub fingerprint: String,
    pub scope: String,
    pub commits: Vec<CommitPlanCommit>,
    pub no_verify: Option<bool>,
}

/// The frontend contract intentionally exposes only the created commit OIDs,
/// in plan order. `oids.last()` is the new HEAD.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitPlanResult {
    pub oids: Vec<String>,
}

/// Progress sent through Tauri's ordered IPC channel. Wire shape:
/// `{ "name": "phase", "phase": "committing", "message": "...", "completed": 1, "total": 3 }`,
/// `{ "name": "commit_started", "index": 0, "total": 3, "message": "..." }`, and
/// `{ "name": "commit_done", "index": 0, "total": 3, "oid": "...", "summary": "..." }`.
/// `index` is zero-based. Omitted optional fields are absent, not `null`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "name")]
pub enum CommitPlanProgress {
    #[serde(rename = "phase")]
    Phase {
        phase: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        completed: Option<usize>,
        #[serde(skip_serializing_if = "Option::is_none")]
        total: Option<usize>,
    },
    #[serde(rename = "commit_started")]
    CommitStarted {
        index: usize,
        total: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    #[serde(rename = "commit_done")]
    CommitDone {
        index: usize,
        total: usize,
        oid: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
    },
}

fn phase(
    phase: &str,
    message: Option<String>,
    completed: Option<usize>,
    total: Option<usize>,
) -> CommitPlanProgress {
    CommitPlanProgress::Phase {
        phase: phase.to_string(),
        message,
        completed,
        total,
    }
}

/// Tauri command. Keep `workspace` in the signature not only for workspace
/// resolution but also because api.ts gates `repo_*` calls by workspace identity.
#[tauri::command]
pub async fn repo_commit_plan(
    app: AppHandle,
    workspace: String,
    request: CommitPlanRequest,
    on_event: Channel<CommitPlanProgress>,
) -> AppResult<CommitPlanResult> {
    // Mirror commands.rs::run_with_repo_write: resolve the registered workspace,
    // acquire the shared repository gate, then take the operation guard inside
    // the blocking worker for the entire transaction.
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    let gate = app.state::<AppState>().workspace_gate(&workspace)?;
    let generation = app
        .state::<AppState>()
        .search_generation(&workspace, "operation")?;
    let expected = generation.load(Ordering::SeqCst);

    tauri::async_runtime::spawn_blocking(move || {
        let _write = gate
            .lock()
            .map_err(|_| AppError::State("repository lock poisoned".into()))?;
        let _operation = crate::process::begin_operation(generation, expected)?;
        // The workspace may have been closed while this task waited for the gate.
        app.state::<AppState>().workspace_path(&workspace)?;
        let repo = Repository::open(path)?;
        let mut emit = |event: CommitPlanProgress| {
            let _ = on_event.send(event);
        };
        execute_commit_plan(&repo, &request, &mut emit)
    })
    .await
    .map_err(|error| AppError::State(format!("后台任务执行异常: {error}")))?
}

fn validate_request_shape(request: &CommitPlanRequest) -> AppResult<()> {
    if request.scope != "staged" && request.scope != "all" {
        return Err(AppError::State(format!(
            "不支持的提交计划范围：{}",
            request.scope
        )));
    }
    if request.fingerprint.trim().is_empty() {
        return Err(AppError::State("提交计划缺少改动指纹，请重新生成".into()));
    }
    if request.commits.is_empty() {
        return Err(AppError::State("提交计划至少需要一个提交".into()));
    }

    let mut all_ids = HashSet::new();
    for (index, commit) in request.commits.iter().enumerate() {
        let number = index + 1;
        if commit.unit_ids.is_empty() {
            return Err(AppError::State(format!(
                "第 {number} 个提交没有分配任何改动"
            )));
        }
        validate_type(&commit.r#type).map_err(|reason| {
            AppError::State(format!("第 {number} 个提交的类型无效：{reason}"))
        })?;
        validate_single_line(&commit.scope, "模块", true).map_err(|reason| {
            AppError::State(format!("第 {number} 个提交的模块无效：{reason}"))
        })?;
        validate_single_line(&commit.subject, "提交消息", false).map_err(|reason| {
            AppError::State(format!("第 {number} 个提交的消息无效：{reason}"))
        })?;
        validate_multiline(&commit.body, "详细说明").map_err(|reason| {
            AppError::State(format!("第 {number} 个提交的详细说明无效：{reason}"))
        })?;
        validate_multiline(&commit.breaking, "破坏性更新").map_err(|reason| {
            AppError::State(format!("第 {number} 个提交的破坏性更新无效：{reason}"))
        })?;
        for id in &commit.unit_ids {
            if !all_ids.insert(*id) {
                return Err(AppError::State(format!(
                    "提交计划重复分配了改动单元 {id}"
                )));
            }
        }
    }
    Ok(())
}

fn validate_type(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() {
        return Err("类型不能为空".into());
    }
    if value.chars().any(|ch| {
        ch.is_control() || ch.is_whitespace() || matches!(ch, '(' | ')' | ':')
    }) {
        return Err("类型只能是一段不含空白、括号或冒号的文本".into());
    }
    Ok(value.to_string())
}

fn validate_single_line(value: &str, label: &str, allow_empty: bool) -> Result<String, String> {
    let value = value.trim();
    if !allow_empty && value.is_empty() {
        return Err(format!("{label}不能为空"));
    }
    if value
        .chars()
        .any(|ch| ch == '\r' || ch == '\n' || ch == '\0' || ch.is_control())
    {
        return Err(format!("{label}不能包含换行或控制字符"));
    }
    if value.contains('\0') {
        return Err(format!("{label}不能包含 NUL 字符"));
    }
    Ok(value.to_string())
}

fn validate_multiline(value: &str, label: &str) -> Result<(), String> {
    if value.contains('\0') {
        return Err(format!("{label}不能包含 NUL 字符"));
    }
    Ok(())
}

/// Same layout as ConventionalCommitForm.buildCommitMessage, minus ISSUE.
fn build_commit_message(commit: &CommitPlanCommit) -> AppResult<String> {
    let commit_type = validate_type(&commit.r#type)
        .map_err(|reason| AppError::State(format!("提交类型无效：{reason}")))?;
    let scope = validate_single_line(&commit.scope, "模块", true)
        .map_err(|reason| AppError::State(format!("提交模块无效：{reason}")))?;
    let subject = validate_single_line(&commit.subject, "提交消息", false)
        .map_err(|reason| AppError::State(format!("提交消息无效：{reason}")))?;
    validate_multiline(&commit.body, "详细说明")
        .map_err(|reason| AppError::State(format!("详细说明无效：{reason}")))?;
    validate_multiline(&commit.breaking, "破坏性更新")
        .map_err(|reason| AppError::State(format!("破坏性更新无效：{reason}")))?;

    let header = if scope.is_empty() {
        format!("{commit_type}: {subject}")
    } else {
        format!("{commit_type}({scope}): {subject}")
    };
    let mut parts = vec![header];
    let body = commit.body.trim();
    if !body.is_empty() {
        parts.push(String::new());
        parts.push(body.to_string());
    }
    let breaking = commit.breaking.trim();
    if !breaking.is_empty() {
        parts.push(String::new());
        parts.push(format!("BREAKING CHANGE: {breaking}"));
    }
    Ok(parts.join("\n"))
}

/// Blocking execution body. Kept free of Tauri handles/channels so local tests
/// can drive it directly with a plain callback.
fn execute_commit_plan<F>(
    repo: &Repository,
    request: &CommitPlanRequest,
    emit: &mut F,
) -> AppResult<CommitPlanResult>
where
    F: FnMut(CommitPlanProgress),
{
    validate_request_shape(request)?;
    if repo.workdir().is_none() {
        return Err(AppError::NoRepo);
    }
    if repo.state() != RepositoryState::Clean {
        return Err(AppError::State(
            "当前存在进行中的 Git 操作，不能执行多提交计划；请先完成或中止该操作".into(),
        ));
    }

    // A residual journal must be dealt with before collecting a fresh snapshot.
    if let Some(recovery_message) = recover_residual_journal(repo)? {
        emit(phase(
            "preparing",
            Some(recovery_message),
            Some(0),
            None,
        ));
        if repo.state() != RepositoryState::Clean {
            return Err(AppError::State(
                "恢复上次事务后仓库仍处于未完成的 Git 操作中".into(),
            ));
        }
    }

    let target_total = request.commits.len();
    emit(phase(
        "preparing",
        Some("正在重新读取暂存区并核对改动".into()),
        Some(0),
        Some(target_total),
    ));

    // collect_change_snapshot reads Git under the same write lock. The command
    // never accepts amend, so both scopes are ordinary (non-amend) commits.
    let snapshot = collect_change_snapshot(repo, &request.scope, false)?;
    if snapshot.fingerprint != request.fingerprint {
        return Err(AppError::State(
            "仓库改动已发生变化，请重新生成并确认提交计划".into(),
        ));
    }
    validate_coverage(&snapshot.units, request)?;

    let messages = request
        .commits
        .iter()
        .map(build_commit_message)
        .collect::<AppResult<Vec<_>>>()?;
    let mut unit_by_id: HashMap<u32, &crate::ai::context::ChangeUnit> = HashMap::new();
    for unit in &snapshot.units {
        unit_by_id.insert(unit.id, unit);
    }

    let journal_dir = journal_dir(repo);
    if journal_dir.exists() {
        return Err(AppError::State(format!(
            "存在尚未清理的提交事务记录：{}",
            journal_dir.display()
        )));
    }
    fs::create_dir(&journal_dir).map_err(|error| {
        AppError::State(format!("无法创建提交事务日志目录：{error}"))
    })?;

    let mut journal = match begin_journal(repo, &journal_dir) {
        Ok(journal) => journal,
        Err(error) => {
            let _ = fs::remove_dir_all(&journal_dir);
            return Err(error);
        }
    };

    let mut created_summaries: Vec<String> = Vec::new();
    let result = run_transaction_in_journal(
        repo,
        request,
        &messages,
        &snapshot.units,
        &unit_by_id,
        &journal_dir,
        &mut journal,
        &mut created_summaries,
        emit,
    );

    match result {
        Ok(oids) => {
            // Mark committed only after HEAD and the real index are both final.
            // If this write fails, recovery rolls the transaction back, which is
            // the safe behaviour for an unacknowledged operation.
            journal.state = JournalState::Committed;
            journal.pending = None;
            if let Err(error) = write_journal(&journal_dir, &journal) {
                emit(phase(
                    "rolling_back",
                    Some("提交已完成但事务收尾失败，正在回滚本次提交".into()),
                    Some(journal.created_oids.len()),
                    Some(target_total),
                ));
                return Err(handle_transaction_failure(
                    repo,
                    &journal_dir,
                    &mut journal,
                    format!("提交已完成但事务收尾失败：{error}"),
                ));
            }
            let cleanup_warning = fs::remove_dir_all(&journal_dir).err().map(|error| {
                format!("已提交，但临时事务日志未能清理：{error}")
            });
            emit(phase(
                "done",
                cleanup_warning,
                Some(target_total),
                Some(target_total),
            ));
            Ok(CommitPlanResult { oids })
        }
        Err(error) => {
            emit(phase(
                "rolling_back",
                Some("提交计划未完成，正在回滚本次创建的提交并恢复暂存区".into()),
                Some(journal.created_oids.len()),
                Some(target_total),
            ));
            Err(handle_transaction_failure(
                repo,
                &journal_dir,
                &mut journal,
                error.to_string(),
            ))
        }
    }
}

fn validate_coverage(
    units: &[crate::ai::context::ChangeUnit],
    request: &CommitPlanRequest,
) -> AppResult<()> {
    let snapshot_ids: HashSet<u32> = units.iter().map(|unit| unit.id).collect();
    if snapshot_ids.len() != units.len() {
        return Err(AppError::State(
            "改动快照包含重复的单元编号，无法安全执行提交计划".into(),
        ));
    }

    let mut planned = HashSet::new();
    for (index, commit) in request.commits.iter().enumerate() {
        for id in &commit.unit_ids {
            if !snapshot_ids.contains(id) {
                return Err(AppError::State(format!(
                    "第 {} 个提交引用了当前改动中不存在的单元 {id}",
                    index + 1
                )));
            }
            if !planned.insert(*id) {
                // Shape validation already rejects duplicates; keep this check
                // local so coverage remains correct if validation is refactored.
                return Err(AppError::State(format!(
                    "改动单元 {id} 被重复分配到多个提交"
                )));
            }
        }
    }
    if planned != snapshot_ids {
        return Err(AppError::State(format!(
            "提交计划未覆盖全部改动：当前有 {} 个改动单元，计划覆盖 {} 个",
            snapshot_ids.len(),
            planned.len()
        )));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn run_transaction_in_journal<F>(
    repo: &Repository,
    request: &CommitPlanRequest,
    messages: &[String],
    units: &[crate::ai::context::ChangeUnit],
    unit_by_id: &HashMap<u32, &crate::ai::context::ChangeUnit>,
    journal_dir: &Path,
    journal: &mut CommitPlanJournal,
    created_summaries: &mut Vec<String>,
    emit: &mut F,
) -> AppResult<Vec<String>>
where
    F: FnMut(CommitPlanProgress),
{
    let _ = units;
    let real_index_path = repo.path().join("index");
    let original_index = fs::read(&real_index_path).ok();

    // Keep an exact byte copy for rollback. For "staged" this is also the
    // immutable target index; for "all" the target is captured after staging.
    if let Some(bytes) = &original_index {
        write_atomic(&journal_dir.join(INDEX_TARGET), bytes)?;
    }

    emit(phase(
        "preparing",
        Some(if request.scope == "all" {
            "正在将所有未忽略的更改暂存到提交目标".into()
        } else {
            "正在准备隔离的提交索引".into()
        }),
        Some(0),
        Some(messages.len()),
    ));

    if request.scope == "all" {
        // This is the one intentional mutation of the real index before the
        // commits: the user explicitly chose "all changes", and after success
        // these changes are committed as one plan. Worktree files are not edited.
        crate::git::stage_all(repo)?;
        let staged_bytes = fs::read(&real_index_path).map_err(|error| {
            AppError::State(format!("无法读取暂存全部更改后的索引：{error}"))
        })?;
        write_atomic(&journal_dir.join(INDEX_TARGET), &staged_bytes)?;
    }

    let target_index = {
        let target_path = journal_dir.join(INDEX_TARGET);
        if !target_path.exists() {
            return Err(AppError::State(
                "没有可供提交的目标索引，请先暂存更改".into(),
            ));
        }
        Index::open(&target_path).map_err(|error| {
            AppError::State(format!("无法读取目标索引：{error}"))
        })?
    };
    let temp_dir = tempfile::Builder::new()
        .prefix("git-hunk-commit-plan-")
        .tempdir()?;

    let original_head = journal.original_head.clone();
    let mut previous_oid = original_head_oid(&original_head);
    let mut created_oids: Vec<String> = Vec::new();
    let total = request.commits.len();

    emit(phase(
        "committing",
        Some(format!("准备提交 {total} 个分组")),
        Some(0),
        Some(total),
    ));

    for (step, commit) in request.commits.iter().enumerate() {
        let message = &messages[step];
        emit(CommitPlanProgress::CommitStarted {
            index: step,
            total,
            message: Some(message.clone()),
        });

        let previous_tree = tree_for_commit(repo, previous_oid)?;
        let work_index_path = temp_dir.path().join(format!("index-{step}"));
        let target_bytes = fs::read(journal_dir.join(INDEX_TARGET))
            .map_err(|error| AppError::State(format!("无法读取目标索引快照：{error}")))?;
        fs::write(&work_index_path, target_bytes)?;

        let mut work_index = Index::open(&work_index_path).map_err(|error| {
            AppError::State(format!("无法打开第 {} 个提交的临时索引：{error}", step + 1))
        })?;
        work_index.read_tree(&previous_tree)?;
        let allowed = apply_units_to_index(
            &mut work_index,
            &target_index,
            &commit.unit_ids,
            unit_by_id,
        )?;
        work_index.write()?;
        let new_tree_oid = work_index.write_tree_to(repo)?;
        drop(work_index);
        let new_tree = repo.find_tree(new_tree_oid)?;
        let changed = changed_paths(repo, &previous_tree, &new_tree)?;
        if changed.is_empty() {
            return Err(AppError::State(format!(
                "第 {} 个提交没有产生任何文件变化",
                step + 1
            )));
        }
        let outside: Vec<&String> = changed
            .iter()
            .filter(|path| !allowed.contains(path.as_str()))
            .collect();
        if !outside.is_empty() {
            return Err(AppError::State(format!(
                "第 {} 个提交包含了未分配给它或组外的路径：{}",
                step + 1,
                outside
                    .iter()
                    .take(8)
                    .map(|path| path.as_str())
                    .collect::<Vec<_>>()
                    .join("、")
            )));
        }

        journal.pending = Some(PendingCommit {
            step,
            parent_oid: previous_oid.map(|oid| oid.to_string()),
            tree_oid: new_tree_oid.to_string(),
            message: message.clone(),
        });
        write_journal(journal_dir, journal)?;

        let git_result = run_git_commit(
            repo,
            &work_index_path,
            message,
            request.no_verify.unwrap_or(false),
        );

        // A failing post-commit hook, for example, may still have advanced HEAD.
        // Inspect HEAD in both success and failure paths before deciding whether
        // a commit exists; never let an unrecorded commit escape rollback.
        let inspected = inspect_commit_after_git(
            repo,
            &original_head,
            previous_oid,
            new_tree_oid,
            message,
        )?;
        match inspected {
            StepHead::Created {
                oid,
                summary,
            } => {
                journal.created_oids.push(oid.clone());
                created_oids.push(oid.clone());
                journal.pending = None;
                write_journal(journal_dir, journal)?;
                created_summaries.push(summary.clone());
                if let Err(error) = git_result {
                    return Err(AppError::State(format!(
                        "第 {} 个提交失败：{error}",
                        step + 1
                    )));
                }
                previous_oid = Some(Oid::from_str(&oid)?);
                emit(CommitPlanProgress::CommitDone {
                    index: step,
                    total,
                    oid,
                    summary: Some(summary),
                });
                emit(phase(
                    "committing",
                    None,
                    Some(step + 1),
                    Some(total),
                ));
            }
            StepHead::NotAdvanced => {
                journal.pending = None;
                write_journal(journal_dir, journal)?;
                return Err(AppError::State(format!(
                    "第 {} 个提交失败：{}",
                    step + 1,
                    match git_result {
                        Err(error) => error,
                        Ok(()) => "git commit 未产生新的提交".to_string(),
                    }
                )));
            }
            StepHead::Foreign => {
                return Err(AppError::State(format!(
                    "第 {} 个提交期间 HEAD 被外部移动到非预期提交，已停止且不会覆盖；当前状态：{}",
                    step + 1,
                    describe_repository(repo)
                )));
            }
        }
    }

    let final_oid = created_oids
        .last()
        .cloned()
        .or_else(|| previous_oid.map(|oid| oid.to_string()))
        .ok_or_else(|| AppError::State("提交计划没有产生最终提交".into()))?;
    let final_tree = repo.find_commit(Oid::from_str(&final_oid)?)?.tree()?;
    // Synchronise the real index with the final commit tree. For "staged" this
    // preserves exactly which target blobs were committed without picking up
    // unstaged worktree contents; for "all" it is the staged target already.
    sync_real_index(repo, &final_tree)?;
    Ok(created_oids)
}

fn tree_for_commit<'a>(repo: &'a Repository, oid: Option<Oid>) -> AppResult<git2::Tree<'a>> {
    match oid {
        Some(oid) => Ok(repo.find_commit(oid)?.tree()?),
        None => {
            let empty_tree = repo.treebuilder(None)?.write()?;
            Ok(repo.find_tree(empty_tree)?)
        }
    }
}

fn apply_units_to_index(
    work_index: &mut Index,
    target_index: &Index,
    unit_ids: &[u32],
    unit_by_id: &HashMap<u32, &crate::ai::context::ChangeUnit>,
) -> AppResult<HashSet<String>> {
    let mut allowed = HashSet::new();
    let mut removals: Vec<String> = Vec::new();
    let mut additions: Vec<(String, IndexEntry)> = Vec::new();

    for id in unit_ids {
        let unit = unit_by_id.get(id).ok_or_else(|| {
            AppError::State(format!("提交计划引用了不存在的改动单元 {id}"))
        })?;
        allowed.insert(unit.path.clone());
        removals.push(unit.path.clone());
        // A rename owns both names. A copy (not emitted by the current
        // collector, but part of its status vocabulary) leaves the source
        // untouched, so only renames may remove old_path.
        if unit.status == "renamed"
            && let Some(old_path) = &unit.old_path
        {
            allowed.insert(old_path.clone());
            if old_path != &unit.path {
                removals.push(old_path.clone());
            }
        }
        if let Some(entry) = target_index.get_path(Path::new(&unit.path), 0) {
            additions.push((unit.path.clone(), entry));
        }
    }

    // Remove old and new names first so a swap (A->B and B->C) cannot have the
    // second unit's new entry deleted after it was added.
    for path in removals {
        let _ = work_index.remove_path(Path::new(&path));
    }
    for (_, entry) in additions {
        work_index.add(&entry)?;
    }
    Ok(allowed)
}

fn changed_paths(
    repo: &Repository,
    old_tree: &git2::Tree<'_>,
    new_tree: &git2::Tree<'_>,
) -> AppResult<Vec<String>> {
    let mut options = DiffOptions::new();
    options.include_typechange(true);
    let diff = repo.diff_tree_to_tree(Some(old_tree), Some(new_tree), Some(&mut options))?;
    let mut paths = Vec::new();
    for delta in diff.deltas() {
        for file in [delta.old_file(), delta.new_file()] {
            if let Some(path) = file.path() {
                let path = path.to_string_lossy().replace('\\', "/");
                if !paths.contains(&path) {
                    paths.push(path);
                }
            }
        }
    }
    Ok(paths)
}

enum StepHead {
    Created { oid: String, summary: String },
    NotAdvanced,
    Foreign,
}

/// Classify HEAD after a git commit attempt. A commit only belongs to this
/// transaction when HEAD still has the original branch/detached shape, advances
/// exactly one step from our previous commit, and has our planned tree/message.
fn inspect_commit_after_git(
    repo: &Repository,
    original_head: &HeadRecord,
    previous_oid: Option<Oid>,
    expected_tree: Oid,
    expected_message: &str,
) -> AppResult<StepHead> {
    let current = read_head_record(repo)?;
    if !same_head_shape(original_head, &current) {
        return Ok(StepHead::Foreign);
    }
    let Some(current_oid) = head_oid(&current) else {
        return Ok(StepHead::NotAdvanced);
    };
    if Some(current_oid) == previous_oid {
        return Ok(StepHead::NotAdvanced);
    }
    let Ok(commit) = repo.find_commit(current_oid) else {
        return Ok(StepHead::Foreign);
    };
    if commit.parent_count() > 1 {
        return Ok(StepHead::Foreign);
    }
    let parent_oid = if commit.parent_count() == 1 {
        Some(commit.parent_id(0)?)
    } else {
        None
    };
    if parent_oid != previous_oid {
        return Ok(StepHead::Foreign);
    }
    if commit.tree_id() != expected_tree {
        return Ok(StepHead::Foreign);
    }
    let actual_message = commit.message().unwrap_or("");
    if normalize_git_message(actual_message) != normalize_git_message(expected_message) {
        return Ok(StepHead::Foreign);
    }
    Ok(StepHead::Created {
        oid: current_oid.to_string(),
        summary: commit.summary().unwrap_or("").to_string(),
    })
}

fn normalize_git_message(message: &str) -> String {
    // `git commit -m` strips some trailing whitespace and may retain a final LF
    // depending on cleanup rules. Compare the authored content, not that EOF byte.
    message.trim_end_matches(['\n', '\r']).to_string()
}

fn run_git_commit(
    repo: &Repository,
    index_path: &Path,
    message: &str,
    no_verify: bool,
) -> Result<(), String> {
    let workdir = repo.workdir().ok_or_else(|| "仓库没有工作区".to_string())?;
    let mut command = Command::new("git");
    command.current_dir(workdir);
    command.args(["commit", "-m", message]);
    if no_verify {
        command.arg("--no-verify");
    }
    command
        .env("GIT_INDEX_FILE", index_path)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW, matching the app's other Git invocations.
        command.creation_flags(0x08000000);
    }
    let output = command.output().map_err(|error| format!("无法启动 git commit：{error}"))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let detail = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    let detail = truncate_output(detail, MAX_GIT_OUTPUT);
    Err(format!(
        "git commit 退出状态 {}：{}",
        output
            .status
            .code()
            .map(|code| code.to_string())
            .unwrap_or_else(|| "terminated".into()),
        if detail.is_empty() { "无输出" } else { &detail }
    ))
}

fn truncate_output(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_string();
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…（已截断）", &text[..end])
}

fn sync_real_index(repo: &Repository, tree: &git2::Tree<'_>) -> AppResult<()> {
    let mut index = repo.index()?;
    index.read_tree(tree)?;
    index.write()?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum HeadRecord {
    Attached { refname: String, oid: Option<String> },
    Detached { oid: String },
}

fn read_head_record(repo: &Repository) -> AppResult<HeadRecord> {
    let head = repo.find_reference("HEAD")?;
    if let Some(refname) = head.symbolic_target() {
        let oid = match repo.refname_to_id(refname) {
            Ok(oid) => Some(oid.to_string()),
            Err(error)
                if matches!(
                    error.code(),
                    git2::ErrorCode::NotFound | git2::ErrorCode::UnbornBranch
                ) =>
            {
                None
            }
            Err(error) => return Err(error.into()),
        };
        Ok(HeadRecord::Attached {
            refname: refname.to_string(),
            oid,
        })
    } else {
        let oid = head.target().ok_or_else(|| {
            AppError::State("HEAD 既不是符号引用也没有目标提交".into())
        })?;
        Ok(HeadRecord::Detached {
            oid: oid.to_string(),
        })
    }
}

fn head_oid(head: &HeadRecord) -> Option<Oid> {
    match head {
        HeadRecord::Attached { oid: Some(oid), .. } => Oid::from_str(oid).ok(),
        HeadRecord::Detached { oid } => Oid::from_str(oid).ok(),
        HeadRecord::Attached { oid: None, .. } => None,
    }
}

fn original_head_oid(head: &HeadRecord) -> Option<Oid> {
    head_oid(head)
}

/// Same ref kind/name; used to reject checkouts or detach/attach changes even if
/// they happen to land on the same OID.
fn same_head_shape(left: &HeadRecord, right: &HeadRecord) -> bool {
    match (left, right) {
        (
            HeadRecord::Attached {
                refname: left_ref,
                ..
            },
            HeadRecord::Attached {
                refname: right_ref,
                ..
            },
        ) => left_ref == right_ref,
        (HeadRecord::Detached { .. }, HeadRecord::Detached { .. }) => true,
        _ => false,
    }
}

fn expected_head_after(original: &HeadRecord, last_created: &str) -> HeadRecord {
    match original {
        HeadRecord::Attached { refname, .. } => HeadRecord::Attached {
            refname: refname.clone(),
            oid: Some(last_created.to_string()),
        },
        HeadRecord::Detached { .. } => HeadRecord::Detached {
            oid: last_created.to_string(),
        },
    }
}

fn describe_repository(repo: &Repository) -> String {
    let head = match read_head_record(repo) {
        Ok(HeadRecord::Attached { refname, oid }) => format!(
            "分支 {} @ {}",
            refname,
            oid.unwrap_or_else(|| "尚无提交".into())
        ),
        Ok(HeadRecord::Detached { oid }) => format!("detached HEAD @ {oid}"),
        Err(error) => format!("HEAD 无法读取（{error}）"),
    };
    let state = format!("{:?}", repo.state());
    format!("{head}，仓库状态 {state}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum JournalState {
    Active,
    RollingBack,
    Committed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingCommit {
    step: usize,
    parent_oid: Option<String>,
    tree_oid: String,
    message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitPlanJournal {
    version: u32,
    state: JournalState,
    original_head: HeadRecord,
    original_index_existed: bool,
    created_oids: Vec<String>,
    pending: Option<PendingCommit>,
}

fn journal_dir(repo: &Repository) -> PathBuf {
    repo.path().join(JOURNAL_DIR)
}

fn begin_journal(repo: &Repository, dir: &Path) -> AppResult<CommitPlanJournal> {
    let real_index_path = repo.path().join("index");
    let original_index = match fs::read(&real_index_path) {
        Ok(bytes) => Some(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            return Err(AppError::State(format!(
                "无法备份真实暂存区：{error}"
            )));
        }
    };
    if let Some(bytes) = &original_index {
        write_atomic(&dir.join(INDEX_BACKUP), bytes)?;
    }
    let journal = CommitPlanJournal {
        version: JOURNAL_VERSION,
        state: JournalState::Active,
        original_head: read_head_record(repo)?,
        original_index_existed: original_index.is_some(),
        created_oids: Vec::new(),
        pending: None,
    };
    write_journal(dir, &journal)?;
    Ok(journal)
}

fn write_journal(dir: &Path, journal: &CommitPlanJournal) -> AppResult<()> {
    let data = serde_json::to_vec_pretty(journal)
        .map_err(|error| AppError::State(format!("无法序列化提交事务日志：{error}")))?;
    write_atomic(&dir.join(JOURNAL_FILE), &data)
}

fn read_journal(dir: &Path) -> AppResult<CommitPlanJournal> {
    let path = dir.join(JOURNAL_FILE);
    let data = fs::read(&path).map_err(|error| {
        AppError::State(format!(
            "发现无法读取的残留提交事务记录 {}：{error}",
            path.display()
        ))
    })?;
    let journal: CommitPlanJournal = serde_json::from_slice(&data).map_err(|error| {
        AppError::State(format!(
            "残留提交事务记录格式无效，未自动处理（{}）：{error}",
            path.display()
        ))
    })?;
    if journal.version != JOURNAL_VERSION {
        return Err(AppError::State(format!(
            "残留提交事务记录版本不受支持（{}），未自动处理",
            journal.version
        )));
    }
    Ok(journal)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let parent = path.parent().ok_or_else(|| {
        AppError::State(format!("无法确定写入目录：{}", path.display()))
    })?;
    let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::SeqCst);
    let temp = parent.join(format!(
        ".git-hunk-tmp-{}-{sequence}",
        std::process::id()
    ));
    let result = (|| -> std::io::Result<()> {
        fs::write(&temp, bytes)?;
        fs::rename(&temp, path)?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(AppError::Io(error));
    }
    Ok(())
}

fn handle_transaction_failure(
    repo: &Repository,
    journal_dir: &Path,
    journal: &mut CommitPlanJournal,
    original_error: String,
) -> AppError {
    match rollback_transaction(repo, journal_dir, journal) {
        Ok(()) => AppError::State(format!(
            "{original_error}；已回滚本次提交计划并恢复原暂存区，工作区文件未改动"
        )),
        Err(rollback_error) => AppError::State(format!(
            "{original_error}；自动回滚未完成：{rollback_error}；当前仓库状态：{}；事务备份保留在 {}",
            describe_repository(repo),
            journal_dir.display()
        )),
    }
}

/// Roll back only our own commits. Ref movement is intentionally conditional on
/// HEAD still being the last recorded commit with the original ref shape; an
/// external commit/reset/checkout makes rollback unsafe and leaves everything
/// untouched for explicit recovery.
fn rollback_transaction(
    repo: &Repository,
    journal_dir: &Path,
    journal: &mut CommitPlanJournal,
) -> Result<(), String> {
    let continuing_rollback = journal.state == JournalState::RollingBack;
    journal.state = JournalState::RollingBack;
    write_journal(journal_dir, journal).map_err(|error| error.to_string())?;
    let current = read_head_record(repo).map_err(|error| error.to_string())?;

    if let Some(last) = journal.created_oids.last() {
        let expected = expected_head_after(&journal.original_head, last);
        if current == journal.original_head {
            // A previous rollback may have moved the ref but failed before
            // restoring the index (or before removing the journal). Only a
            // rollback that was already in progress may continue from here;
            // an externally reset HEAD in an active transaction is not ours.
            if !continuing_rollback {
                return Err(format!(
                    "HEAD 已由外部移回原提交，而本事务记录仍是活动状态；拒绝覆盖外部状态（当前：{}）",
                    describe_repository(repo)
                ));
            }
        } else if current == expected {
            restore_original_ref(repo, &journal.original_head, last)
                .map_err(|error| error.to_string())?;
        } else {
            return Err(format!(
                "HEAD 已不再指向本事务的最后一个提交 {last}（当前：{}），拒绝覆盖",
                describe_repository(repo)
            ));
        }
    } else if current != journal.original_head {
        return Err(format!(
            "事务尚未创建提交，但 HEAD 已由外部改变（当前：{}），拒绝覆盖",
            describe_repository(repo)
        ));
    }

    restore_original_index(repo, journal_dir, journal).map_err(|error| error.to_string())?;
    fs::remove_dir_all(journal_dir).map_err(|error| {
        format!("已恢复提交与暂存区，但无法清理事务备份：{error}")
    })?;
    Ok(())
}

fn restore_original_ref(
    repo: &Repository,
    original: &HeadRecord,
    last_created: &str,
) -> AppResult<()> {
    let rollback_message = "git-hunk: 回滚多提交计划";
    match original {
        HeadRecord::Attached {
            refname,
            oid: Some(original_oid),
        } => {
            // Verify the branch still points at our final commit before moving it.
            let current = read_head_record(repo)?;
            if current
                != (HeadRecord::Attached {
                    refname: refname.clone(),
                    oid: Some(last_created.to_string()),
                })
            {
                return Err(AppError::State(
                    "回滚前 HEAD 已发生变化，拒绝移动分支引用".into(),
                ));
            }
            repo.reference(
                refname,
                Oid::from_str(original_oid)?,
                true,
                rollback_message,
            )?;
        }
        HeadRecord::Attached { refname, oid: None } => {
            // The original transaction started on an unborn branch. After our
            // first commit the branch ref exists and points at our last commit;
            // deleting only that ref restores the unborn state.
            let current = read_head_record(repo)?;
            if current
                != (HeadRecord::Attached {
                    refname: refname.clone(),
                    oid: Some(last_created.to_string()),
                })
            {
                return Err(AppError::State(
                    "回滚前 HEAD 已发生变化，拒绝删除分支引用".into(),
                ));
            }
            let mut reference = repo.find_reference(refname)?;
            if reference.target() != Some(Oid::from_str(last_created)?) {
                return Err(AppError::State(
                    "回滚前分支引用已发生变化，拒绝删除".into(),
                ));
            }
            reference.delete()?;
        }
        HeadRecord::Detached { oid: original_oid } => {
            let current = read_head_record(repo)?;
            if current
                != (HeadRecord::Detached {
                    oid: last_created.to_string(),
                })
            {
                return Err(AppError::State(
                    "回滚前 HEAD 已发生变化，拒绝移动 detached HEAD".into(),
                ));
            }
            repo.reference(
                "HEAD",
                Oid::from_str(original_oid)?,
                true,
                rollback_message,
            )?;
        }
    }
    Ok(())
}

fn restore_original_index(
    repo: &Repository,
    journal_dir: &Path,
    journal: &CommitPlanJournal,
) -> AppResult<()> {
    let real_index_path = repo.path().join("index");
    if journal.original_index_existed {
        let backup = fs::read(journal_dir.join(INDEX_BACKUP)).map_err(|error| {
            AppError::State(format!("无法读取原始暂存区备份：{error}"))
        })?;
        write_atomic(&real_index_path, &backup)?;
        // The Repository may have an open libgit2 index object; force a reload
        // so the next status/commit in this process sees the restored bytes.
        if let Ok(mut index) = repo.index() {
            let _ = index.read(true);
        }
    } else {
        match fs::remove_file(&real_index_path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(AppError::State(format!(
                    "无法移除本事务新建的暂存区：{error}"
                )));
            }
        }
        if let Ok(mut index) = repo.index() {
            let _ = index.read(true);
        }
    }
    Ok(())
}

/// Inspect a journal left by a crashed/killed process. Safe cases are completed
/// automatically; anything ambiguous is reported and left byte-for-byte intact.
fn recover_residual_journal(repo: &Repository) -> AppResult<Option<String>> {
    let dir = journal_dir(repo);
    if !dir.exists() {
        return Ok(None);
    }
    let mut journal = read_journal(&dir)?;
    if journal.state == JournalState::Committed {
        fs::remove_dir_all(&dir).map_err(|error| {
            AppError::State(format!("无法清理上次已完成事务的备份：{error}"))
        })?;
        return Ok(Some("已清理上次已完成提交事务的残留日志".into()));
    }

    let mut changed = false;

    // A crash can happen after `git commit` advances HEAD but before we append
    // its OID. The pending record (parent/tree/message + original ref shape) lets
    // us prove that HEAD is the commit this transaction just created.
    if journal.state == JournalState::Active {
        if let Some(pending) = journal.pending.clone() {
            let current = read_head_record(repo)?;
            if let Some(current_oid) = head_oid(&current) {
                let expected_shape = expected_head_after(
                    &journal.original_head,
                    &current_oid.to_string(),
                );
                if current == expected_shape {
                    if let Ok(commit) = repo.find_commit(current_oid) {
                        let actual_parent = if commit.parent_count() == 1 {
                            Some(commit.parent_id(0)?.to_string())
                        } else {
                            None
                        };
                        if actual_parent == pending.parent_oid
                            && commit.tree_id().to_string() == pending.tree_oid
                            && normalize_git_message(commit.message().unwrap_or(""))
                                == normalize_git_message(&pending.message)
                            && journal.original_head != current
                        {
                            journal.created_oids.push(current_oid.to_string());
                            journal.pending = None;
                            changed = true;
                        }
                    }
                }
            }
        }
    }

    if journal.state == JournalState::Active {
        let current = read_head_record(repo)?;
        let original = journal.original_head.clone();
        if let Some(last) = journal.created_oids.last() {
            let expected = expected_head_after(&original, last);
            if current == expected {
                journal.state = JournalState::RollingBack;
                changed = true;
            } else if current == original {
                return Err(AppError::State(format!(
                    "发现未完成的提交事务，但 HEAD 已回到原提交且记录为活动状态；无法确认暂存区是否被外部修改，未自动处理。请检查 {} 后重试",
                    dir.display()
                )));
            } else {
                return Err(AppError::State(format!(
                    "发现未完成的提交事务，但 HEAD 已不再是本事务的最后一个提交（当前：{}）；为避免覆盖外部提交，未自动恢复。事务记录保留在 {}",
                    describe_repository(repo),
                    dir.display()
                )));
            }
        } else if current != original {
            return Err(AppError::State(format!(
                "发现尚未完成的分组提交事务，但 HEAD 已被外部改变（当前：{}）；未自动恢复。事务记录保留在 {}",
                describe_repository(repo),
                dir.display()
            )));
        } else {
            // No commit was created. The only repository mutation we may have
            // made is staging all changes for scope=all. Recover only when the
            // real index is still byte-identical to that target snapshot.
            let current_bytes = match fs::read(repo.path().join("index")) {
                Ok(bytes) => Some(bytes),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                Err(error) => {
                    return Err(AppError::State(format!(
                        "无法读取待恢复的真实暂存区：{error}"
                    )));
                }
            };
            let original_bytes = if journal.original_index_existed {
                Some(fs::read(dir.join(INDEX_BACKUP)).map_err(|error| {
                    AppError::State(format!("无法读取原暂存区备份：{error}"))
                })?)
            } else {
                None
            };
            if current_bytes == original_bytes {
                // Nothing was changed (e.g. crash while preparing); just remove
                // the journal.
                fs::remove_dir_all(&dir).map_err(|error| {
                    AppError::State(format!("无法清理未开始写入的残留事务：{error}"))
                })?;
                return Ok(Some("已清理未产生更改的残留提交事务".into()));
            }
            let target_bytes = fs::read(dir.join(INDEX_TARGET)).ok();
            let index_is_our_target = target_bytes.is_some() && current_bytes == target_bytes;
            if !index_is_our_target {
                return Err(AppError::State(format!(
                    "发现未创建提交但暂存区内容不明的残留事务；为避免覆盖外部暂存内容，未自动恢复。事务记录保留在 {}",
                    dir.display()
                )));
            }
            journal.state = JournalState::RollingBack;
            changed = true;
        }
    }

    if changed {
        write_journal(&dir, &journal)?;
    }
    if journal.state == JournalState::RollingBack {
        rollback_transaction(repo, &dir, &mut journal).map_err(|error| {
            AppError::State(format!(
                "恢复上次未完成的提交事务失败：{error}；当前仓库状态：{}",
                describe_repository(repo)
            ))
        })?;
        return Ok(Some("已回滚上次未完成的提交事务并恢复暂存区".into()));
    }
    Err(AppError::State(format!(
        "发现无法识别的残留提交事务记录，未自动处理：{}",
        dir.display()
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::context::{ChangeSnapshot, collect_change_snapshot};

    fn setup_repo() -> (tempfile::TempDir, Repository) {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        {
            let mut config = repo.config().unwrap();
            config.set_str("user.name", "Commit Plan Test").unwrap();
            config
                .set_str("user.email", "commit-plan@example.invalid")
                .unwrap();
            config.set_str("core.autocrlf", "false").unwrap();
            config.set_str("commit.gpgsign", "false").unwrap();
            config.set_str("tag.gpgsign", "false").unwrap();
        }
        (dir, repo)
    }

    fn write_file(repo: &Repository, path: &str, content: &str) {
        let absolute = repo.workdir().unwrap().join(path);
        if let Some(parent) = absolute.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(absolute, content).unwrap();
    }

    fn stage_path(repo: &Repository, path: &str) {
        let mut index = repo.index().unwrap();
        index.add_path(Path::new(path)).unwrap();
        index.write().unwrap();
    }

    fn commit_current_index(repo: &Repository, message: &str) -> Oid {
        let tree_oid = {
            let mut index = repo.index().unwrap();
            index.write_tree().unwrap()
        };
        let tree = repo.find_tree(tree_oid).unwrap();
        let signature = repo.signature().unwrap();
        let parent = repo.head().ok().map(|head| head.peel_to_commit().unwrap());
        let parents: Vec<&git2::Commit<'_>> = parent.iter().collect();
        repo.commit(Some("HEAD"), &signature, &signature, message, &tree, &parents)
            .unwrap()
    }

    fn baseline(repo: &Repository) {
        write_file(repo, "a.txt", "base\n");
        write_file(repo, "b.txt", "remove me\n");
        stage_path(repo, "a.txt");
        stage_path(repo, "b.txt");
        commit_current_index(repo, "baseline");
    }

    fn request_for(
        snapshot: &ChangeSnapshot,
        scope: &str,
        groups: Vec<(Vec<u32>, &str, &str, &str, &str)>,
    ) -> CommitPlanRequest {
        CommitPlanRequest {
            fingerprint: snapshot.fingerprint.clone(),
            scope: scope.to_string(),
            commits: groups
                .into_iter()
                .map(|(unit_ids, commit_type, commit_scope, subject, breaking)| {
                    CommitPlanCommit {
                        unit_ids,
                        r#type: commit_type.to_string(),
                        scope: commit_scope.to_string(),
                        subject: subject.to_string(),
                        body: format!("body for {subject}"),
                        breaking: breaking.to_string(),
                    }
                })
                .collect(),
            no_verify: None,
        }
    }

    fn unit_id(snapshot: &ChangeSnapshot, path: &str) -> u32 {
        snapshot
            .units
            .iter()
            .find(|unit| unit.path == path)
            .unwrap_or_else(|| panic!("missing unit for {path}: {:?}", snapshot.units.iter().map(|u| &u.path).collect::<Vec<_>>()))
            .id
    }

    fn run(
        repo: &Repository,
        request: &CommitPlanRequest,
    ) -> (AppResult<CommitPlanResult>, Vec<CommitPlanProgress>) {
        let mut events = Vec::new();
        let result = execute_commit_plan(repo, request, &mut |event| events.push(event));
        (result, events)
    }

    fn blob_at(repo: &Repository, commit_oid: Oid, path: &str) -> Option<String> {
        let commit = repo.find_commit(commit_oid).ok()?;
        let tree = commit.tree().ok()?;
        let entry = tree.get_path(Path::new(path)).ok()?;
        let blob = repo.find_blob(entry.id()).ok()?;
        Some(String::from_utf8_lossy(blob.content()).into_owned())
    }

    fn install_commit_msg_hook(repo: &Repository, reject_substring: &str) {
        let hooks = repo.path().join("hooks");
        fs::create_dir_all(&hooks).unwrap();
        let hook = hooks.join("commit-msg");
        let script = format!(
            "#!/bin/sh\nif grep -q '{}' \"$1\"; then echo 'rejected by test hook' >&2; exit 1; fi\nexit 0\n",
            reject_substring
        );
        fs::write(&hook, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = fs::metadata(&hook).unwrap().permissions();
            permissions.set_mode(0o755);
            fs::set_permissions(&hook, permissions).unwrap();
        }
    }

    #[test]
    fn staged_plan_commits_only_index_blob_and_keeps_unstaged_worktree() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        write_file(&repo, "a.txt", "staged content\n");
        stage_path(&repo, "a.txt");
        write_file(&repo, "a.txt", "unstaged content\n");
        let original_head = repo.head().unwrap().target().unwrap();

        let snapshot = collect_change_snapshot(&repo, "staged", false).unwrap();
        assert_eq!(snapshot.units.len(), 1);
        let request = request_for(
            &snapshot,
            "staged",
            vec![(vec![unit_id(&snapshot, "a.txt")], "feat", "", "only staged", "")],
        );
        let (result, events) = run(&repo, &request);
        let result = result.unwrap();
        assert_eq!(result.oids.len(), 1);
        assert_eq!(events.last().unwrap(), &phase("done", None, Some(1), Some(1)));

        let oid = Oid::from_str(&result.oids[0]).unwrap();
        assert_eq!(blob_at(&repo, oid, "a.txt").unwrap(), "staged content\n");
        assert_eq!(
            fs::read_to_string(repo.workdir().unwrap().join("a.txt")).unwrap(),
            "unstaged content\n"
        );
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.id(), oid);
        assert_eq!(head.parent_id(0).unwrap(), original_head);
        assert_eq!(
            head.message().unwrap().trim_end(),
            "feat: only staged\n\nbody for only staged"
        );
        // The real index is synced to the commit tree; the unstaged edit remains
        // a worktree-only difference and was never committed.
        let index_entry = repo.index().unwrap().get_path(Path::new("a.txt"), 0).unwrap();
        let staged_blob = repo.find_blob(index_entry.id).unwrap();
        assert_eq!(staged_blob.content(), b"staged content\n");
        assert!(!journal_dir(&repo).exists());
    }

    #[test]
    fn all_scope_stages_untracked_multiple_commits_in_order() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        write_file(&repo, "a.txt", "next a\n");
        write_file(&repo, "new.txt", "brand new\n");
        fs::remove_file(repo.workdir().unwrap().join("b.txt")).unwrap();
        let original_head = repo.head().unwrap().target().unwrap();

        let snapshot = collect_change_snapshot(&repo, "all", false).unwrap();
        let new_id = unit_id(&snapshot, "new.txt");
        let a_id = unit_id(&snapshot, "a.txt");
        let b_id = unit_id(&snapshot, "b.txt");
        let request = request_for(
            &snapshot,
            "all",
            vec![
                (vec![new_id], "feat", "", "add new file", ""),
                (
                    vec![a_id, b_id],
                    "fix",
                    "scope",
                    "update tracked files",
                    "delete old API\nmigrate callers",
                ),
            ],
        );
        let (result, events) = run(&repo, &request);
        let result = result.unwrap();
        assert_eq!(result.oids.len(), 2);
        assert!(events.iter().any(|event| matches!(event, CommitPlanProgress::CommitStarted { index: 0, total: 2, .. })));
        assert!(events.iter().any(|event| matches!(event, CommitPlanProgress::CommitDone { index: 1, total: 2, .. })));

        let first = repo.find_commit(Oid::from_str(&result.oids[0]).unwrap()).unwrap();
        let second = repo.find_commit(Oid::from_str(&result.oids[1]).unwrap()).unwrap();
        assert_eq!(first.parent_id(0).unwrap(), original_head);
        assert_eq!(second.parent_id(0).unwrap(), first.id());
        assert_eq!(first.message().unwrap().trim_end(), "feat: add new file\n\nbody for add new file");
        assert_eq!(
            second.message().unwrap().trim_end(),
            "fix(scope): update tracked files\n\nbody for update tracked files\n\nBREAKING CHANGE: delete old API\nmigrate callers"
        );
        assert_eq!(blob_at(&repo, first.id(), "new.txt").unwrap(), "brand new\n");
        assert_eq!(blob_at(&repo, first.id(), "a.txt").unwrap(), "base\n");
        assert!(blob_at(&repo, first.id(), "b.txt").is_some());
        assert_eq!(blob_at(&repo, second.id(), "a.txt").unwrap(), "next a\n");
        assert!(blob_at(&repo, second.id(), "b.txt").is_none());
        assert_eq!(
            fs::read_to_string(repo.workdir().unwrap().join("new.txt")).unwrap(),
            "brand new\n"
        );
        assert!(!repo.workdir().unwrap().join("b.txt").exists());
        // All selected worktree changes were committed and then the real index
        // was synchronised with final HEAD (no staged/unstaged delta left).
        let index = repo.index().unwrap();
        assert!(index.get_path(Path::new("new.txt"), 0).is_some());
        assert!(index.get_path(Path::new("b.txt"), 0).is_none());
        assert!(!journal_dir(&repo).exists());
    }

    #[test]
    fn rejects_wrong_fingerprint_incomplete_coverage_and_empty_commits_without_writes() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        write_file(&repo, "a.txt", "changed\n");
        stage_path(&repo, "a.txt");
        write_file(&repo, "new.txt", "new\n");
        stage_path(&repo, "new.txt");
        let head_before = repo.head().unwrap().target();
        let index_before = fs::read(repo.path().join("index")).unwrap();
        let snapshot = collect_change_snapshot(&repo, "staged", false).unwrap();
        assert_eq!(snapshot.units.len(), 2);

        let mut wrong_fingerprint = request_for(
            &snapshot,
            "staged",
            vec![(
                snapshot.units.iter().map(|unit| unit.id).collect(),
                "feat",
                "",
                "valid",
                "",
            )],
        );
        wrong_fingerprint.fingerprint = "different".into();
        assert!(execute_commit_plan(&repo, &wrong_fingerprint, &mut |_| {}).is_err());

        let missing_one = request_for(
            &snapshot,
            "staged",
            vec![(vec![unit_id(&snapshot, "a.txt")], "feat", "", "only one", "")],
        );
        let error = execute_commit_plan(&repo, &missing_one, &mut |_| {}).unwrap_err();
        assert!(error.to_string().contains("未覆盖全部改动"), "{error}");

        let mut invalid_type = missing_one.clone();
        invalid_type.commits[0].r#type = "   ".into();
        invalid_type.commits[0].unit_ids = snapshot.units.iter().map(|unit| unit.id).collect();
        let error = execute_commit_plan(&repo, &invalid_type, &mut |_| {}).unwrap_err();
        assert!(error.to_string().contains("类型"), "{error}");

        let mut empty_subject = missing_one.clone();
        empty_subject.commits[0].unit_ids = snapshot.units.iter().map(|unit| unit.id).collect();
        empty_subject.commits[0].subject = "\n".into();
        assert!(execute_commit_plan(&repo, &empty_subject, &mut |_| {}).is_err());

        let mut duplicate = missing_one.clone();
        duplicate.commits[0].unit_ids = vec![1, 1, 2];
        assert!(execute_commit_plan(&repo, &duplicate, &mut |_| {}).is_err());
        assert_eq!(repo.head().unwrap().target(), head_before);
        assert_eq!(fs::read(repo.path().join("index")).unwrap(), index_before);
        assert!(!journal_dir(&repo).exists());
    }

    #[test]
    fn commit_msg_hook_failure_rolls_back_all_commits_and_index() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        write_file(&repo, "a.txt", "one\n");
        write_file(&repo, "b.txt", "two\n");
        stage_path(&repo, "a.txt");
        stage_path(&repo, "b.txt");
        let original_head = repo.head().unwrap().target().unwrap();
        let original_index = fs::read(repo.path().join("index")).unwrap();
        install_commit_msg_hook(&repo, "FAIL second");
        let snapshot = collect_change_snapshot(&repo, "staged", false).unwrap();
        let request = request_for(
            &snapshot,
            "staged",
            vec![
                (
                    vec![unit_id(&snapshot, "a.txt")],
                    "feat",
                    "",
                    "first succeeds",
                    "",
                ),
                (
                    vec![unit_id(&snapshot, "b.txt")],
                    "fix",
                    "",
                    "FAIL second",
                    "",
                ),
            ],
        );
        let (result, events) = run(&repo, &request);
        let error = result.unwrap_err().to_string();
        assert!(error.contains("回滚") || error.contains("恢复"), "{error}");
        assert!(!error.contains("自动回滚未完成"), "{error}");
        assert!(events.iter().any(|event| matches!(event, CommitPlanProgress::CommitDone { index: 0, .. })));
        assert_eq!(repo.head().unwrap().target().unwrap(), original_head);
        assert_eq!(fs::read(repo.path().join("index")).unwrap(), original_index);
        assert_eq!(fs::read_to_string(repo.workdir().unwrap().join("a.txt")).unwrap(), "one\n");
        assert_eq!(fs::read_to_string(repo.workdir().unwrap().join("b.txt")).unwrap(), "two\n");
        assert!(!journal_dir(&repo).exists());
    }

    #[test]
    fn unborn_branch_multi_commit_and_hook_rollback_restore_unborn_ref_and_index() {
        let (_dir, repo) = setup_repo();
        let original_head = read_head_record(&repo).unwrap();
        assert!(matches!(original_head, HeadRecord::Attached { oid: None, .. }));
        assert!(!repo.path().join("index").exists());
        write_file(&repo, "one.txt", "one\n");
        write_file(&repo, "two.txt", "two\n");
        install_commit_msg_hook(&repo, "FAIL second");
        let snapshot = collect_change_snapshot(&repo, "all", false).unwrap();
        let request = request_for(
            &snapshot,
            "all",
            vec![
                (
                    vec![unit_id(&snapshot, "one.txt")],
                    "feat",
                    "",
                    "root first",
                    "",
                ),
                (
                    vec![unit_id(&snapshot, "two.txt")],
                    "fix",
                    "",
                    "FAIL second",
                    "",
                ),
            ],
        );
        let error = execute_commit_plan(&repo, &request, &mut |_| {})
            .unwrap_err()
            .to_string();
        assert!(error.contains("回滚") || error.contains("恢复"), "{error}");
        assert!(!error.contains("自动回滚未完成"), "{error}");
        assert_eq!(read_head_record(&repo).unwrap(), original_head);
        assert!(repo.head().is_err(), "branch should be unborn again");
        assert!(!repo.path().join("index").exists(), "index did not exist originally");
        assert_eq!(fs::read_to_string(repo.workdir().unwrap().join("one.txt")).unwrap(), "one\n");
        assert_eq!(fs::read_to_string(repo.workdir().unwrap().join("two.txt")).unwrap(), "two\n");
        assert!(!journal_dir(&repo).exists());
    }

    #[test]
    fn unborn_branch_multi_commit_success_has_parent_chain() {
        let (_dir, repo) = setup_repo();
        write_file(&repo, "one.txt", "one\n");
        write_file(&repo, "two.txt", "two\n");
        let snapshot = collect_change_snapshot(&repo, "all", false).unwrap();
        let request = request_for(
            &snapshot,
            "all",
            vec![
                (vec![unit_id(&snapshot, "one.txt")], "feat", "", "root one", ""),
                (vec![unit_id(&snapshot, "two.txt")], "feat", "", "root two", ""),
            ],
        );
        let result = execute_commit_plan(&repo, &request, &mut |_| {}).unwrap();
        assert_eq!(result.oids.len(), 2);
        let first = repo.find_commit(Oid::from_str(&result.oids[0]).unwrap()).unwrap();
        let second = repo.find_commit(Oid::from_str(&result.oids[1]).unwrap()).unwrap();
        assert_eq!(first.parent_count(), 0);
        assert_eq!(second.parent_id(0).unwrap(), first.id());
        assert_eq!(blob_at(&repo, first.id(), "one.txt").unwrap(), "one\n");
        assert!(blob_at(&repo, first.id(), "two.txt").is_none());
        assert_eq!(blob_at(&repo, second.id(), "two.txt").unwrap(), "two\n");
    }

    #[test]
    fn external_head_commit_is_never_overwritten_by_rollback() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        write_file(&repo, "a.txt", "our staged work\n");
        stage_path(&repo, "a.txt");
        let dir = journal_dir(&repo);
        fs::create_dir(&dir).unwrap();
        let mut journal = begin_journal(&repo, &dir).unwrap();

        let our_commit = commit_current_index(&repo, "feat: ours");
        journal.created_oids.push(our_commit.to_string());
        write_journal(&dir, &journal).unwrap();

        // A second actor commits on top of our commit while the journal is active.
        write_file(&repo, "a.txt", "external staged work\n");
        stage_path(&repo, "a.txt");
        let external_commit = commit_current_index(&repo, "external");
        let external_index = fs::read(repo.path().join("index")).unwrap();

        let error = rollback_transaction(&repo, &dir, &mut journal).unwrap_err();
        assert!(error.contains("拒绝覆盖"), "{error}");
        assert_eq!(repo.head().unwrap().target().unwrap(), external_commit);
        assert_eq!(fs::read(repo.path().join("index")).unwrap(), external_index);
        assert!(dir.exists(), "unresolved journal must be retained");
        assert!(repo.find_commit(our_commit).is_ok());
        assert!(repo.find_commit(external_commit).is_ok());
    }

    #[test]
    fn residual_active_journal_rolls_back_recorded_commit_before_new_transaction() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        let original_head = repo.head().unwrap().target().unwrap();
        write_file(&repo, "a.txt", "staged for interrupted transaction\n");
        stage_path(&repo, "a.txt");
        let dir = journal_dir(&repo);
        fs::create_dir(&dir).unwrap();
        let mut journal = begin_journal(&repo, &dir).unwrap();
        let index_backup = fs::read(repo.path().join("index")).unwrap();

        // Simulate a process killed after `git commit` advanced HEAD but before
        // the OOID was appended to the journal: record the commit as created.
        let interrupted_commit = commit_current_index(&repo, "feat: interrupted");
        journal.created_oids.push(interrupted_commit.to_string());
        write_journal(&dir, &journal).unwrap();

        let recovered = recover_residual_journal(&repo).unwrap();
        assert!(recovered.is_some());
        assert_eq!(repo.head().unwrap().target().unwrap(), original_head);
        assert_eq!(fs::read(repo.path().join("index")).unwrap(), index_backup);
        assert!(!dir.exists());
        assert_eq!(fs::read_to_string(repo.workdir().unwrap().join("a.txt")).unwrap(), "staged for interrupted transaction\n");
    }

    #[test]
    fn message_builder_matches_form_layout_and_never_adds_closes() {
        let commit = CommitPlanCommit {
            unit_ids: vec![1],
            r#type: "refactor".into(),
            scope: " ai ".into(),
            subject: "  add planner  ".into(),
            body: "\nfirst line\nsecond line\n".into(),
            breaking: "  old field removed  ".into(),
        };
        assert_eq!(
            build_commit_message(&commit).unwrap(),
            "refactor(ai): add planner\n\nfirst line\nsecond line\n\nBREAKING CHANGE: old field removed"
        );
        let mut no_scope = commit.clone();
        no_scope.scope.clear();
        no_scope.body.clear();
        no_scope.breaking.clear();
        assert_eq!(build_commit_message(&no_scope).unwrap(), "refactor: add planner");
        let mut bad = commit.clone();
        bad.subject = "two\nlines".into();
        assert!(build_commit_message(&bad).is_err());
        let mut bad = commit.clone();
        bad.r#type = "feat(scope)".into();
        assert!(build_commit_message(&bad).is_err());
        let mut nully = commit;
        nully.body = "nul\0byte".into();
        assert!(build_commit_message(&nully).is_err());
    }

    #[test]
    fn progress_and_request_wire_shapes_match_frontend_contract() {
        let started = CommitPlanProgress::CommitStarted {
            index: 0,
            total: 2,
            message: Some("feat: x".into()),
        };
        let value = serde_json::to_value(&started).unwrap();
        assert_eq!(value["name"], "commit_started");
        assert_eq!(value["index"], 0);
        assert_eq!(value["total"], 2);
        assert_eq!(value["message"], "feat: x");

        let done = CommitPlanProgress::CommitDone {
            index: 1,
            total: 2,
            oid: "abc".into(),
            summary: Some("feat: x".into()),
        };
        let value = serde_json::to_value(&done).unwrap();
        assert_eq!(value["name"], "commit_done");
        assert_eq!(value["oid"], "abc");
        assert_eq!(value["summary"], "feat: x");

        let rollback = phase("rolling_back", None, Some(1), Some(2));
        let value = serde_json::to_value(&rollback).unwrap();
        assert_eq!(value["name"], "phase");
        assert_eq!(value["phase"], "rolling_back");
        assert_eq!(value["completed"], 1);
        assert!(value.get("message").is_none());

        let request: CommitPlanRequest = serde_json::from_value(serde_json::json!({
            "fingerprint": "fp",
            "scope": "staged",
            "commits": [{
                "unitIds": [1],
                "type": "feat",
                "scope": "ai",
                "subject": "hello",
                "body": "details",
                "breaking": ""
            }],
            "noVerify": true
        }))
        .unwrap();
        assert_eq!(request.commits[0].r#type, "feat");
        assert_eq!(request.commits[0].unit_ids, vec![1]);
        assert_eq!(request.no_verify, Some(true));
        assert_eq!(
            serde_json::to_value(CommitPlanResult {
                oids: vec!["a".into(), "b".into()]
            })
            .unwrap(),
            serde_json::json!({ "oids": ["a", "b"] })
        );
    }

    #[test]
    fn rename_unit_owns_both_old_and_new_paths() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        let workdir = repo.workdir().unwrap();
        fs::rename(workdir.join("a.txt"), workdir.join("renamed.txt")).unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("renamed.txt")).unwrap();
            index.remove_path(Path::new("a.txt")).unwrap();
            index.write().unwrap();
        }
        let snapshot = collect_change_snapshot(&repo, "staged", false).unwrap();
        let renamed = snapshot
            .units
            .iter()
            .find(|unit| unit.path == "renamed.txt")
            .expect("rename unit");
        assert_eq!(renamed.status, "renamed");
        assert_eq!(renamed.old_path.as_deref(), Some("a.txt"));
        let request = request_for(
            &snapshot,
            "staged",
            vec![(vec![renamed.id], "refactor", "", "rename a to renamed", "")],
        );
        let result = execute_commit_plan(&repo, &request, &mut |_| {}).unwrap();
        let commit = repo.find_commit(Oid::from_str(&result.oids[0]).unwrap()).unwrap();
        assert!(blob_at(&repo, commit.id(), "a.txt").is_none());
        assert_eq!(blob_at(&repo, commit.id(), "renamed.txt").unwrap(), "base\n");
        assert!(commit.parent_count() == 1);
    }

    #[test]
    fn all_scope_excludes_ignored_untracked_files() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        write_file(&repo, ".gitignore", "ignored.log\n");
        stage_path(&repo, ".gitignore");
        commit_current_index(&repo, "ignore logs");
        write_file(&repo, "ignored.log", "not for the commit\n");
        write_file(&repo, "a.txt", "visible change\n");
        write_file(&repo, "new.txt", "new visible\n");
        let snapshot = collect_change_snapshot(&repo, "all", false).unwrap();
        assert!(snapshot.units.iter().all(|unit| unit.path != "ignored.log"));
        assert!(snapshot.units.iter().any(|unit| unit.path == "new.txt"));
        let request = request_for(
            &snapshot,
            "all",
            vec![(
                snapshot.units.iter().map(|unit| unit.id).collect(),
                "feat",
                "",
                "visible changes only",
                "",
            )],
        );
        let result = execute_commit_plan(&repo, &request, &mut |_| {}).unwrap();
        let commit = repo.find_commit(Oid::from_str(&result.oids[0]).unwrap()).unwrap();
        assert!(blob_at(&repo, commit.id(), "ignored.log").is_none());
        assert_eq!(
            fs::read_to_string(repo.workdir().unwrap().join("ignored.log")).unwrap(),
            "not for the commit\n"
        );
        assert!(repo.index().unwrap().get_path(Path::new("ignored.log"), 0).is_none());
    }

    #[test]
    fn all_scope_hook_failure_restores_original_index_and_keeps_worktree_changes() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        write_file(&repo, "a.txt", "worktree change\n");
        write_file(&repo, "untracked.txt", "still here\n");
        let original_head = repo.head().unwrap().target().unwrap();
        let original_index = fs::read(repo.path().join("index")).unwrap();
        install_commit_msg_hook(&repo, "FAIL");
        let snapshot = collect_change_snapshot(&repo, "all", false).unwrap();
        let request = request_for(
            &snapshot,
            "all",
            vec![(
                snapshot.units.iter().map(|unit| unit.id).collect(),
                "fix",
                "",
                "FAIL planned commit",
                "",
            )],
        );
        let error = execute_commit_plan(&repo, &request, &mut |_| {})
            .unwrap_err()
            .to_string();
        assert!(error.contains("回滚") || error.contains("恢复"), "{error}");
        assert_eq!(repo.head().unwrap().target().unwrap(), original_head);
        assert_eq!(fs::read(repo.path().join("index")).unwrap(), original_index);
        assert_eq!(fs::read_to_string(repo.workdir().unwrap().join("a.txt")).unwrap(), "worktree change\n");
        assert_eq!(fs::read_to_string(repo.workdir().unwrap().join("untracked.txt")).unwrap(), "still here\n");
        assert!(repo.index().unwrap().get_path(Path::new("untracked.txt"), 0).is_none());
    }

    #[test]
    fn recovery_recognises_commit_created_before_journal_recorded_its_oid() {
        let (_dir, repo) = setup_repo();
        baseline(&repo);
        let original_head = repo.head().unwrap().target().unwrap();
        write_file(&repo, "a.txt", "changed for pending recovery\n");
        stage_path(&repo, "a.txt");
        let dir = journal_dir(&repo);
        fs::create_dir(&dir).unwrap();
        let mut journal = begin_journal(&repo, &dir).unwrap();
        let original_index = fs::read(repo.path().join("index")).unwrap();
        let planned_message = "feat: pending commit";
        let created = commit_current_index(&repo, planned_message);
        let tree_oid = repo.find_commit(created).unwrap().tree_id().to_string();
        // Simulate a kill after git commit advanced HEAD but before the OID was
        // appended to journal.created_oids. Only pending proof is on disk.
        journal.pending = Some(PendingCommit {
            step: 0,
            parent_oid: Some(original_head.to_string()),
            tree_oid,
            message: planned_message.to_string(),
        });
        write_journal(&dir, &journal).unwrap();

        let message = recover_residual_journal(&repo).unwrap().unwrap();
        assert!(message.contains("回滚"), "{message}");
        assert_eq!(repo.head().unwrap().target().unwrap(), original_head);
        assert_eq!(fs::read(repo.path().join("index")).unwrap(), original_index);
        assert!(!dir.exists());
    }
}
