//! Tauri 命令层：全异步卸载至后台线程池，杜绝阻塞 GUI 主消息循环。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};
use tauri::Manager;

use crate::error::{AppError, AppResult};
use crate::git;
use crate::model::{
    CommitResult, ConflictMergeApply, ConflictMergeData, ConflictResolution, FileDiff, FilePair,
    RepoStatus, StageArea,
};
use crate::state::AppState;

const REPO_GATE_WAIT_TIMEOUT: Duration = Duration::from_secs(120);
const REPO_GATE_POLL_INTERVAL: Duration = Duration::from_millis(20);

async fn run_blocking<F, T>(f: F) -> AppResult<T>
where
    F: FnOnce() -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::State(format!("后台任务执行异常: {e}")))?
}

/// 等待仓库写锁时也要有界：排队期间响应取消，避免操作无限期停在后台队列里。
fn acquire_repo_gate<'a>(
    gate: &'a Mutex<()>,
    generation: &AtomicU64,
    expected: u64,
) -> AppResult<MutexGuard<'a, ()>> {
    acquire_repo_gate_with_timeout(gate, generation, expected, REPO_GATE_WAIT_TIMEOUT)
}

fn acquire_repo_gate_with_timeout<'a>(
    gate: &'a Mutex<()>,
    generation: &AtomicU64,
    expected: u64,
    timeout: Duration,
) -> AppResult<MutexGuard<'a, ()>> {
    let deadline = Instant::now() + timeout;
    loop {
        match gate.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(TryLockError::Poisoned(_)) => {
                return Err(AppError::State("repository lock poisoned".into()));
            }
            Err(TryLockError::WouldBlock) => {
                if generation.load(Ordering::SeqCst) != expected {
                    return Err(AppError::State(
                        "Git 操作已取消；请检查当前仓库状态，已完成的步骤会保留".into(),
                    ));
                }
                if Instant::now() >= deadline {
                    return Err(AppError::State(
                        "等待其他 Git 操作结束超时；请稍后重试或取消当前操作".into(),
                    ));
                }
                std::thread::sleep(REPO_GATE_POLL_INTERVAL);
            }
        }
    }
}

#[cfg(test)]
mod gate_wait_tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;

    #[test]
    fn gate_wait_returns_error_on_timeout() {
        let gate = Mutex::new(());
        let held = gate.lock().unwrap();
        let generation = AtomicU64::new(0);
        let started = Instant::now();
        let result = acquire_repo_gate_with_timeout(&gate, &generation, 0, Duration::from_millis(40));
        let error = match result {
            Ok(_) => panic!("held gate should time out"),
            Err(error) => error.to_string(),
        };
        assert!(error.contains("等待其他 Git 操作结束超时"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(held);
    }

    #[test]
    fn gate_wait_cancelled_while_queued() {
        let gate = Arc::new(Mutex::new(()));
        let held = gate.lock().unwrap();
        let generation = Arc::new(AtomicU64::new(7));
        let waiter_gate = Arc::clone(&gate);
        let waiter_generation = Arc::clone(&generation);
        let waiter = thread::spawn(move || {
            match acquire_repo_gate_with_timeout(&waiter_gate, &waiter_generation, 7, Duration::from_secs(5)) {
                Ok(_) => None,
                Err(error) => Some(error.to_string()),
            }
        });
        thread::sleep(Duration::from_millis(40));
        generation.fetch_add(1, Ordering::SeqCst);
        let error = waiter
            .join()
            .unwrap()
            .expect("cancelled waiter must not acquire the gate");
        assert!(error.contains("Git 操作已取消"), "{error}");
        drop(held);
    }

    #[test]
    fn gate_wait_acquires_after_holder_releases() {
        let gate = Arc::new(Mutex::new(()));
        let held = gate.lock().unwrap();
        let generation = Arc::new(AtomicU64::new(0));
        let waiter_gate = Arc::clone(&gate);
        let waiter_generation = Arc::clone(&generation);
        let waiter = thread::spawn(move || {
            match acquire_repo_gate_with_timeout(&waiter_gate, &waiter_generation, 0, Duration::from_secs(1)) {
                Ok(_guard) => None,
                Err(error) => Some(error.to_string()),
            }
        });
        thread::sleep(Duration::from_millis(30));
        drop(held);
        assert_eq!(waiter.join().unwrap(), None);
    }
}

/// Resolve the caller's workspace before scheduling; never consult global active state.
async fn run_with_repo_unlocked<F, T>(
    app: tauri::AppHandle,
    workspace: String,
    f: F,
) -> AppResult<T>
where
    F: FnOnce(&git2::Repository) -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    run_blocking(move || {
        app.state::<AppState>().workspace_path(&workspace)?;
        f(&git2::Repository::open(path)?)
    })
    .await
}

async fn run_with_repo_write<F, T>(app: tauri::AppHandle, workspace: String, f: F) -> AppResult<T>
where
    F: FnOnce(&git2::Repository) -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    let gate = app.state::<AppState>().workspace_gate(&workspace)?;
    let generation = app
        .state::<AppState>()
        .search_generation(&workspace, "operation")?;
    let expected = generation.load(Ordering::SeqCst);
    run_blocking(move || {
        let _write = acquire_repo_gate(&gate, &generation, expected)?;
        let _operation = crate::process::begin_operation(generation, expected)?;
        app.state::<AppState>().workspace_path(&workspace)?;
        f(&git2::Repository::open(path)?)
    })
    .await
}

async fn run_with_repo_mut_unlocked<F, T>(
    app: tauri::AppHandle,
    workspace: String,
    f: F,
) -> AppResult<T>
where
    F: FnOnce(&mut git2::Repository) -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    let gate = app.state::<AppState>().workspace_gate(&workspace)?;
    let generation = app
        .state::<AppState>()
        .search_generation(&workspace, "operation")?;
    let expected = generation.load(Ordering::SeqCst);
    run_blocking(move || {
        let _write = acquire_repo_gate(&gate, &generation, expected)?;
        let _operation = crate::process::begin_operation(generation, expected)?;
        app.state::<AppState>().workspace_path(&workspace)?;
        f(&mut git2::Repository::open(path)?)
    })
    .await
}

async fn run_with_workdir<F, T>(app: tauri::AppHandle, workspace: String, f: F) -> AppResult<T>
where
    F: FnOnce(&std::path::Path) -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    run_blocking(move || f(&path)).await
}

#[tauri::command]
pub async fn repo_read_text_document(app: tauri::AppHandle, workspace: String, path: String) -> AppResult<crate::documents::TextDocument> {
    run_with_workdir(app, workspace, move |root| crate::documents::read(root, &path)).await
}

#[tauri::command]
pub async fn repo_save_text_document(app: tauri::AppHandle, workspace: String, path: String, content: String, expected_version: String, recreate: bool) -> AppResult<crate::documents::SaveResult> {
    run_with_repo_write(app, workspace, move |repo| crate::documents::save(repo.workdir().ok_or(AppError::NoRepo)?, &path, &content, &expected_version, recreate)).await
}

#[tauri::command]
pub async fn repo_save_text_document_as(app: tauri::AppHandle, workspace: String, path: String, content: String, overwrite: bool) -> AppResult<crate::documents::SaveAsResult> {
    run_with_repo_write(app, workspace, move |repo| crate::documents::save_as(repo.workdir().ok_or(AppError::NoRepo)?, &path, &content, overwrite)).await
}

/// Resolve a static import specifier to a workspace-relative source path.
#[tauri::command]
pub async fn repo_resolve_import(
    app: tauri::AppHandle,
    workspace: String,
    importer: String,
    specifier: String,
) -> AppResult<crate::import_paths::ImportResolution> {
    run_with_workdir(app, workspace, move |workdir| {
        crate::import_paths::resolve(workdir, &importer, &specifier)
    })
    .await
}

#[tauri::command]
pub fn app_quit_confirmed(app: tauri::AppHandle) {
    app.state::<AppState>().allow_exit();
    app.exit(0);
}

pub(crate) fn open_workspace_blocking(state: &AppState, path: String) -> AppResult<RepoStatus> {
    let repo = git::discover(&path)?;
    let canonical = repo.workdir().ok_or(AppError::NoRepo)?.canonicalize()?;
    let workdir = crate::catalog::normalize_path(&canonical.to_string_lossy());
    // Reopen the canonical root so status, IPC and the workspace map use one ID.
    let repo = git2::Repository::open(&workdir)?;

    let status = git::read_status(&repo)?;
    state.open_workspace(workdir, repo)?;
    state.cache_status(&status)?;
    Ok(status)
}

/// 打开仓库（自动向上发现），并加入工作区管理设为当前活跃。
#[tauri::command]
pub async fn repo_open(app: tauri::AppHandle, path: String) -> AppResult<RepoStatus> {
    workspace_open(app, path).await
}

// ---------------------------------------------------------------------------
// 多工作区管理
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn workspace_open(app: tauri::AppHandle, path: String) -> AppResult<RepoStatus> {
    run_blocking(move || open_workspace_blocking(&app.state::<AppState>(), path)).await
}

#[tauri::command]
pub async fn workspace_switch(app: tauri::AppHandle, path: String) -> AppResult<RepoStatus> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        if !state.is_workspace_open(&path) {
            // 如果该工作区尚未在多工作区列表中打开，自动打开并设为活跃
            return open_workspace_blocking(&state, path);
        }
        state.switch_workspace(&path)?;
        let repo_path = state.workspace_path(&path)?;
        let repo = git2::Repository::open(&repo_path)?;
        git::read_status(&repo)
    })
    .await
}

#[tauri::command]
pub async fn workspace_close(app: tauri::AppHandle, path: String) -> AppResult<Option<RepoStatus>> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let next_active = state.close_workspace(&path)?;
        match next_active {
            Some(next) => {
                let repo_path = state.workspace_path(&next)?;
                let repo = git2::Repository::open(&repo_path)?;
                git::read_status(&repo).map(Some)
            }
            None => Ok(None),
        }
    })
    .await
}

#[tauri::command]
pub async fn workspace_list(
    app: tauri::AppHandle,
) -> AppResult<Vec<crate::model::WorkspaceSummary>> {
    run_blocking(move || app.state::<AppState>().workspace_summaries()).await
}

// ---------------------------------------------------------------------------
// 仓库统一管理中心与分组命令
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn catalog_list(
    app: tauri::AppHandle,
) -> AppResult<Vec<crate::model::CatalogItemSummary>> {
    run_blocking(move || app.state::<AppState>().get_catalog_summaries()).await
}

#[tauri::command]
pub async fn catalog_repo_rename(
    path: String,
    alias: Option<String>,
    app: tauri::AppHandle,
) -> AppResult<()> {
    run_blocking(move || app.state::<AppState>().rename_catalog_repo(&path, alias)).await
}

#[tauri::command]
pub async fn catalog_repo_set_group(
    path: String,
    group: String,
    app: tauri::AppHandle,
) -> AppResult<()> {
    run_blocking(move || {
        app.state::<AppState>()
            .set_catalog_repo_group(&path, &group)
    })
    .await
}

#[tauri::command]
pub async fn catalog_repo_remove(
    path: String,
    delete_disk_files: Option<bool>,
    app: tauri::AppHandle,
) -> AppResult<()> {
    run_blocking(move || {
        app.state::<AppState>()
            .remove_catalog_repo(&path, delete_disk_files.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub async fn catalog_group_create(name: String, app: tauri::AppHandle) -> AppResult<()> {
    run_blocking(move || app.state::<AppState>().create_catalog_group(&name)).await
}

#[tauri::command]
pub async fn catalog_group_rename(
    old_name: String,
    new_name: String,
    app: tauri::AppHandle,
) -> AppResult<()> {
    run_blocking(move || {
        app.state::<AppState>()
            .rename_catalog_group(&old_name, &new_name)
    })
    .await
}

#[tauri::command]
pub async fn catalog_group_delete(name: String, app: tauri::AppHandle) -> AppResult<()> {
    run_blocking(move || app.state::<AppState>().delete_catalog_group(&name)).await
}

#[tauri::command]
pub async fn catalog_discover_worktrees(
    path: String,
) -> AppResult<Vec<crate::model::WorktreeInfo>> {
    run_blocking(move || crate::catalog::discover_worktrees(&path)).await
}

#[tauri::command]
pub async fn catalog_import_worktrees(
    path: String,
    target_group: String,
    app: tauri::AppHandle,
) -> AppResult<usize> {
    run_blocking(move || {
        app.state::<AppState>()
            .import_worktrees_to_group(&path, &target_group)
    })
    .await
}

/// 在给定目录向上发现仓库，不改变当前打开状态（用于“这个目录是不是仓库”探测）。
#[tauri::command]
pub async fn repo_discover(path: String) -> AppResult<Option<String>> {
    run_blocking(move || match git::discover(&path) {
        Ok(repo) => Ok(repo
            .workdir()
            .map(|p| p.to_string_lossy().replace('\\', "/"))),
        Err(_) => Ok(None),
    })
    .await
}

/// 读取当前仓库状态。
#[tauri::command]
pub async fn repo_status(workspace: String, app: tauri::AppHandle) -> AppResult<RepoStatus> {
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    run_blocking(move || {
        let start = std::time::Instant::now();
        let status = git::read_status_basic(&git2::Repository::open(path)?)?;
        app.state::<AppState>().cache_status(&status)?;
        if std::env::var_os("GIT_HUNK_STARTUP_TRACE").is_some() {
            eprintln!(
                "[startup] repo_status elapsed_ms={}",
                start.elapsed().as_millis()
            );
        }
        Ok(status)
    })
    .await
}

/// 读取单文件 diff。
#[tauri::command]
pub async fn repo_diff_file(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    area: StageArea,
) -> AppResult<FileDiff> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        git::read_file_diff(repo, &path, area)
    })
    .await
}

/// 读取工作区单文件前后完整内容（FilePair），供统一的 SideBySideDiff 渲染。
#[tauri::command]
pub async fn repo_workdir_file_pair(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    area: StageArea,
) -> AppResult<FilePair> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        git::read_workdir_file_pair(repo, &path, area)
    })
    .await
}

#[tauri::command]
pub async fn repo_resolve_conflict(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    block_index: Option<usize>,
    expected_start_line: Option<u32>,
    resolution: ConflictResolution,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        git::resolve_conflict(repo, &path, block_index, expected_start_line, resolution)
    })
    .await
}

#[tauri::command]
pub async fn repo_conflict_merge_data(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
) -> AppResult<ConflictMergeData> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        git::read_conflict_merge_data(repo, &path)
    })
    .await
}

#[tauri::command]
pub async fn repo_conflict_merge_apply(
    workspace: String,
    app: tauri::AppHandle,
    input: ConflictMergeApply,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        git::apply_conflict_merge_result(repo, input)
    })
    .await
}

#[tauri::command]
pub async fn repo_stage_file(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| git::stage_file(repo, &path)).await
}

#[tauri::command]
pub async fn repo_unstage_file(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| git::unstage_file(repo, &path)).await
}

#[tauri::command]
pub async fn repo_discard_file(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    area: StageArea,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        git::discard_file(repo, &path, area)
    })
    .await
}

#[tauri::command]
pub async fn repo_stage_paths(
    workspace: String,
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| git::stage_paths(repo, &paths)).await
}

#[tauri::command]
pub async fn repo_unstage_paths(
    workspace: String,
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| git::unstage_paths(repo, &paths)).await
}

#[tauri::command]
pub async fn repo_discard_paths(
    workspace: String,
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| git::discard_paths(repo, &paths)).await
}

#[tauri::command]
pub async fn repo_clean_untracked_paths(
    workspace: String,
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        git::clean_untracked_paths(repo, &paths)
    })
    .await
}

#[tauri::command]
pub async fn repo_add_to_gitignore(
    workspace: String,
    app: tauri::AppHandle,
    pattern: String,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        git::add_to_gitignore(repo, &pattern)
    })
    .await
}

#[tauri::command]
pub async fn repo_stage_hunk(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    hunk_index: usize,
    expected_version: String,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        git::apply_hunk_checked(
            repo,
            &path,
            hunk_index,
            StageArea::Unstaged,
            &expected_version,
            false,
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_unstage_hunk(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    hunk_index: usize,
    expected_version: String,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        git::apply_hunk_checked(
            repo,
            &path,
            hunk_index,
            StageArea::Staged,
            &expected_version,
            true,
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_discard_hunk(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    hunk_index: usize,
    expected_version: String,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        git::apply_hunk_checked(
            repo,
            &path,
            hunk_index,
            StageArea::Unstaged,
            &expected_version,
            true,
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_commit(
    workspace: String,
    app: tauri::AppHandle,
    message: String,
    no_verify: Option<bool>,
) -> AppResult<CommitResult> {
    run_with_repo_write(app, workspace, move |repo| {
        git::commit_with_options(repo, &message, no_verify.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub async fn repo_amend(
    workspace: String,
    app: tauri::AppHandle,
    message: String,
    no_verify: Option<bool>,
) -> AppResult<CommitResult> {
    run_with_repo_write(app, workspace, move |repo| {
        git::amend_with_options(repo, &message, no_verify.unwrap_or(false))
    })
    .await
}

// ---------------------------------------------------------------------------
// 提交历史
// ---------------------------------------------------------------------------

/// 读取提交历史（分页 + 取消令牌）。`limit` 默认由前端传入，`branch` 可选指定分支范围，`query` 可选全历史过滤关键词。
#[tauri::command]
pub async fn repo_history(
    workspace: String,
    app: tauri::AppHandle,
    limit: usize,
    skip: usize,
    branch: Option<String>,
    query: Option<String>,
) -> AppResult<crate::model::CommitPage> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let gen_arc = state.search_generation(&workspace, "history")?;
        let token = gen_arc.fetch_add(1, Ordering::SeqCst) + 1;
        let repo_path = state.workspace_path(&workspace)?;
        let repo = git2::Repository::open(&repo_path)?;
        crate::history::read_history_cancellable(
            &repo,
            limit,
            skip,
            branch.as_deref(),
            query.as_deref(),
            move || gen_arc.load(Ordering::Relaxed) != token,
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_cancel_history_search(workspace: String, app: tauri::AppHandle) -> AppResult<()> {
    app.state::<AppState>()
        .search_generation(&workspace, "history")?
        .fetch_add(1, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn repo_commit_statistics(
    workspace: String,
    app: tauri::AppHandle,
    branch: String,
    query: String,
    since: Option<i64>,
    until: Option<i64>,
) -> AppResult<Vec<crate::model::AuthorStats>> {
    let generation = app
        .state::<AppState>()
        .search_generation(&workspace, "statistics")?;
    let token = generation.fetch_add(1, Ordering::SeqCst) + 1;
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::commit_statistics(repo, &branch, &query, since, until, || {
            generation.load(Ordering::Relaxed) != token
        })
    })
    .await
}

#[tauri::command]
pub async fn repo_commit_statistics_start(
    workspace: String,
    app: tauri::AppHandle,
    branch: String,
    query: String,
    since: Option<i64>,
    until: Option<i64>,
    on_event: tauri::ipc::Channel<crate::history::StatisticsProgress>,
) -> AppResult<String> {
    let state = app.state::<AppState>();
    let path = state.workspace_path(&workspace)?;
    let (request_id, cancelled) = state.statistics_jobs.start(&workspace)?;
    let jobs_app = app.clone(); let jobs_workspace = workspace.clone(); let jobs_id = request_id.clone();
    let worker_request_id = request_id.clone();
    let channel_failed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let worker_channel_failed = channel_failed.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| -> AppResult<()> {
            let repo = git2::Repository::open(path)?;
            let mut sequence = 0;
            let outcome = crate::history::stream_statistics(&repo, &branch, &query, since, until,
                worker_request_id.clone(), || cancelled.load(Ordering::Relaxed) || worker_channel_failed.load(Ordering::Relaxed), |progress| {
                    sequence = progress.sequence;
                    if on_event.send(progress).is_err() { worker_channel_failed.store(true, Ordering::Relaxed); }
                });
            if let Err(error) = outcome {
                if !cancelled.load(Ordering::Relaxed) {
                    let _ = on_event.send(crate::history::StatisticsProgress {
                        request_id: worker_request_id.clone(), sequence: sequence + 1, state: "failed".into(),
                        scanned: 0, total: None, completed: 0, rows: Vec::new(), error: Some(error.to_string()),
                    });
                }
            }
            Ok(())
        })();
        if let Err(error) = result {
            if !cancelled.load(Ordering::Relaxed) {
                let _ = on_event.send(crate::history::StatisticsProgress {
                    request_id: worker_request_id.clone(), sequence: u64::MAX, state: "failed".into(),
                    scanned: 0, total: None, completed: 0, rows: Vec::new(), error: Some(error.to_string()),
                });
            }
        }
        jobs_app.state::<AppState>().statistics_jobs.finish(&jobs_workspace, &jobs_id);
    });
    Ok(request_id)
}

#[tauri::command]
pub fn repo_commit_statistics_cancel_request(
    workspace: String, request_id: String, app: tauri::AppHandle,
) -> AppResult<()> {
    app.state::<AppState>().statistics_jobs.cancel(&workspace, &request_id)
}

#[tauri::command]
pub fn repo_cancel_commit_statistics(workspace: String, app: tauri::AppHandle) -> AppResult<()> {
    app.state::<AppState>().statistics_jobs.cancel_workspace(&workspace)?;
    app.state::<AppState>()
        .search_generation(&workspace, "statistics")?
        .fetch_add(1, Ordering::SeqCst);
    Ok(())
}

/// 读取单个提交的详情。
#[tauri::command]
pub async fn repo_commit_detail(
    workspace: String,
    app: tauri::AppHandle,
    oid: String,
) -> AppResult<crate::model::CommitDetail> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_commit_detail(repo, &oid)
    })
    .await
}

#[tauri::command]
pub async fn repo_commit_tree(
    workspace: String,
    app: tauri::AppHandle,
    oid: String,
    path: String,
) -> AppResult<Vec<crate::history::CommitTreeEntry>> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_commit_tree(repo, &oid, &path)
    })
    .await
}

#[tauri::command]
pub async fn repo_commit_file_preview(
    workspace: String,
    app: tauri::AppHandle,
    oid: String,
    path: String,
) -> AppResult<FilePreviewResult> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_commit_file_preview(repo, &oid, &path)
    })
    .await
}

#[tauri::command]
pub async fn repo_file_history(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    skip: usize,
    limit: usize,
) -> AppResult<crate::history::FileHistoryPage> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_file_history(repo, &path, skip, limit)
    })
    .await
}

#[tauri::command]
pub async fn repo_file_blame(
    workspace: String,
    app: tauri::AppHandle,
    oid: Option<String>,
    buffer: Option<String>,
    path: String,
) -> AppResult<Vec<crate::history::FileBlameHunk>> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_file_blame(repo, oid.as_deref(), buffer.as_deref(), &path)
    })
    .await
}

#[tauri::command]
pub async fn repo_compare_file_versions(
    workspace: String,
    app: tauri::AppHandle,
    old_oid: String,
    old_path: String,
    new_oid: String,
    new_path: String,
) -> AppResult<FilePair> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_versions_file_pair(repo, &old_oid, &old_path, &new_oid, &new_path)
    })
    .await
}

/// 读取某个提交中某个文件的 diff。
#[tauri::command]
pub async fn repo_commit_file_diff(
    workspace: String,
    app: tauri::AppHandle,
    oid: String,
    path: String,
) -> AppResult<crate::model::FileDiff> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_commit_file_diff(repo, &oid, &path)
    })
    .await
}

/// 读取某个提交中某个文件的「修改前 / 修改后」完整内容（VS Code 式全文对比）。
#[tauri::command]
pub async fn repo_commit_file_pair(
    workspace: String,
    app: tauri::AppHandle,
    oid: String,
    path: String,
) -> AppResult<crate::model::FilePair> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_file_pair(repo, &oid, &path)
    })
    .await
}

/// 读取 Stash 详情：已跟踪改动与随储藏保存的未跟踪新增文件。
#[tauri::command]
pub async fn repo_stash_detail(
    workspace: String,
    app: tauri::AppHandle,
    oid: String,
) -> AppResult<crate::model::CommitDetail> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_stash_detail(repo, &oid)
    })
    .await
}

/// 读取 Stash 中单个文件的完整前后内容（包括第三父提交中的未跟踪文件）。
#[tauri::command]
pub async fn repo_stash_file_pair(
    workspace: String,
    app: tauri::AppHandle,
    oid: String,
    path: String,
) -> AppResult<crate::model::FilePair> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::history::read_stash_file_pair(repo, &oid, &path)
    })
    .await
}

// ---------------------------------------------------------------------------
// 分支管理
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn repo_branches(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<Vec<crate::model::BranchInfo>> {
    run_with_repo_unlocked(app, workspace, crate::operations::list_branches).await
}

#[tauri::command]
pub async fn repo_branch_create(
    workspace: String,
    app: tauri::AppHandle,
    name: String,
    target_oid: Option<String>,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::create_branch(repo, &name, target_oid.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn repo_branch_checkout(
    workspace: String,
    app: tauri::AppHandle,
    name: String,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::checkout_branch(repo, &name)
    })
    .await
}

#[tauri::command]
pub async fn repo_branch_delete(
    workspace: String,
    app: tauri::AppHandle,
    name: String,
    force: bool,
    delete_remote: Option<bool>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::delete_branch(repo, &name, force, delete_remote.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub async fn repo_branch_rename(
    workspace: String,
    app: tauri::AppHandle,
    old_name: String,
    new_name: String,
) -> AppResult<()> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::rename_branch(repo, &old_name, &new_name)
    })
    .await
}

// ---------------------------------------------------------------------------
// 远程网络同步
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn repo_remotes(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<Vec<crate::model::RemoteInfo>> {
    run_with_repo_unlocked(app, workspace, crate::operations::list_remotes).await
}

#[tauri::command]
pub async fn repo_fetch(
    workspace: String,
    app: tauri::AppHandle,
    remote: Option<String>,
    all: Option<bool>,
    prune: Option<bool>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::fetch(
            repo,
            remote.as_deref(),
            all.unwrap_or(false),
            prune.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_pull(
    workspace: String,
    app: tauri::AppHandle,
    remote: Option<String>,
    branch: Option<String>,
    rebase: Option<bool>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::pull(
            repo,
            remote.as_deref(),
            branch.as_deref(),
            rebase.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_undo_commit(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::undo_commit).await
}

#[tauri::command]
pub async fn repo_sync(
    workspace: String,
    app: tauri::AppHandle,
    strategy: Option<String>,
) -> AppResult<crate::model::SyncResult> {
    let strategy = match strategy.as_deref() {
        None | Some("merge") => crate::remote_sync::PullStrategy::Merge,
        Some("rebase") => crate::remote_sync::PullStrategy::Rebase,
        Some("ff_only") => crate::remote_sync::PullStrategy::FfOnly,
        Some(other) => {
            return Err(AppError::State(format!(
                "同步策略只能是 merge / rebase / ff_only，收到：{other}"
            )))
        }
    };
    run_with_repo_write(app, workspace, move |repo| match strategy {
        // 默认路径直接复用 `sync`，保持与既有调用完全一致。
        crate::remote_sync::PullStrategy::Merge => crate::operations::sync(repo),
        other => crate::operations::sync_with(repo, other),
    })
    .await
}

#[tauri::command]
pub async fn repo_discard_all_unstaged(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::discard_all_unstaged).await
}

#[tauri::command]
pub async fn repo_unstage_all(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::unstage_all).await
}

#[tauri::command]
pub async fn repo_discard_all_changes(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::discard_all_changes).await
}

#[tauri::command]
pub async fn repo_clean_untracked(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::clean_untracked).await
}

#[tauri::command]
pub async fn repo_abort_merge(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::abort_merge).await
}

#[tauri::command]
pub async fn repo_abort_rebase(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::abort_rebase).await
}

#[tauri::command]
pub async fn repo_abort_cherry_pick(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::abort_cherry_pick).await
}

#[tauri::command]
pub async fn repo_push(
    workspace: String,
    app: tauri::AppHandle,
    remote: Option<String>,
    branch: Option<String>,
    set_upstream: bool,
    force: bool,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::push(
            repo,
            remote.as_deref(),
            branch.as_deref(),
            set_upstream,
            force,
        )
    })
    .await
}

// ---------------------------------------------------------------------------
// 工作区储藏 (Stash)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn repo_stashes(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<Vec<crate::model::StashInfo>> {
    run_with_repo_mut_unlocked(app, workspace, crate::operations::list_stashes).await
}

#[tauri::command]
pub async fn repo_stash_save(
    workspace: String,
    app: tauri::AppHandle,
    message: Option<String>,
    include_untracked: bool,
    keep_index: Option<bool>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::stash_save(
            repo,
            message.as_deref(),
            include_untracked,
            keep_index.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_stash_pop(
    workspace: String,
    app: tauri::AppHandle,
    index: usize,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::stash_pop(repo, index)
    })
    .await
}

#[tauri::command]
pub async fn repo_stash_apply(
    workspace: String,
    app: tauri::AppHandle,
    index: usize,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::stash_apply(repo, index)
    })
    .await
}

#[tauri::command]
pub async fn repo_stash_drop(
    workspace: String,
    app: tauri::AppHandle,
    index: usize,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::stash_drop(repo, index)
    })
    .await
}

#[tauri::command]
pub async fn repo_stash_clear(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::stash_clear).await
}

#[tauri::command]
pub async fn repo_stash_branch(
    workspace: String,
    app: tauri::AppHandle,
    branch_name: String,
    index: usize,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::stash_branch(repo, &branch_name, index)
    })
    .await
}

// ---------------------------------------------------------------------------
// 标签管理 (Tags)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn repo_tags(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<Vec<crate::model::TagInfo>> {
    run_with_repo_unlocked(app, workspace, crate::operations::list_tags).await
}

#[tauri::command]
pub async fn repo_tag_create(
    workspace: String,
    app: tauri::AppHandle,
    name: String,
    target_oid: Option<String>,
    message: Option<String>,
    force: Option<bool>,
    push_remote: Option<bool>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::create_tag(
            repo,
            &name,
            target_oid.as_deref(),
            message.as_deref(),
            force.unwrap_or(false),
            push_remote.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_tag_delete(
    workspace: String,
    app: tauri::AppHandle,
    name: String,
    delete_remote: Option<bool>,
    remote: Option<String>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::delete_tag(
            repo,
            &name,
            delete_remote.unwrap_or(false),
            remote.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn repo_tag_push(
    workspace: String,
    app: tauri::AppHandle,
    name: String,
    remote: Option<String>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::push_tag(repo, &name, remote.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn repo_tag_push_all(
    workspace: String,
    app: tauri::AppHandle,
    remote: Option<String>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::push_all_tags(repo, remote.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn repo_tag_checkout(
    workspace: String,
    app: tauri::AppHandle,
    name: String,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::checkout_tag(repo, &name)
    })
    .await
}

// ---------------------------------------------------------------------------
// 原生窗口控制 (Window Controls)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn window_minimize(window: tauri::Window) -> AppResult<()> {
    window.minimize()?;
    Ok(())
}

#[tauri::command]
pub fn window_toggle_maximize(window: tauri::Window) -> AppResult<bool> {
    if window.is_maximized()? {
        window.unmaximize()?;
        Ok(false)
    } else {
        window.maximize()?;
        Ok(true)
    }
}

#[tauri::command]
pub fn window_close(app: tauri::AppHandle, window: tauri::Window) -> AppResult<()> {
    app.state::<AppState>().visibility.set_visible(false);
    window.hide()?;
    Ok(())
}

#[tauri::command]
pub fn window_is_maximized(window: tauri::Window) -> AppResult<bool> {
    Ok(window.is_maximized()? || window.is_fullscreen()?)
}

#[tauri::command]
pub fn window_start_dragging(window: tauri::Window) -> AppResult<()> {
    window.start_dragging()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 系统与外部工具联动 (System Actions)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn system_open_file(path: String) -> AppResult<()> {
    run_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let _ = std::process::Command::new("cmd")
                .args(["/C", "start", "", &path])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
        #[cfg(target_os = "macos")]
        {
            let _ = std::process::Command::new("open").arg(&path).spawn();
        }
        #[cfg(target_os = "linux")]
        {
            let _ = std::process::Command::new("xdg-open").arg(&path).spawn();
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn system_reveal_in_explorer(path: String) -> AppResult<()> {
    run_blocking(move || {
        tauri_plugin_opener::reveal_item_in_dir(path)
            .map_err(|error| AppError::State(format!("无法在文件管理器中显示文件：{error}")))
    })
    .await
}

#[tauri::command]
pub async fn system_open_terminal(path: String) -> AppResult<()> {
    run_blocking(move || {
        let p = std::path::Path::new(&path);
        let dir = if p.is_dir() {
            p.to_path_buf()
        } else {
            p.parent().unwrap_or(p).to_path_buf()
        };
        #[cfg(target_os = "windows")]
        {
            if std::process::Command::new("wt.exe")
                .args(["-d", dir.to_str().unwrap_or(".")])
                .spawn()
                .is_err()
            {
                let _ = std::process::Command::new("powershell.exe")
                    .current_dir(&dir)
                    .spawn();
            }
        }
        #[cfg(target_os = "macos")]
        {
            let _ = std::process::Command::new("open")
                .args(["-a", "Terminal", dir.to_str().unwrap_or(".")])
                .spawn();
        }
        #[cfg(target_os = "linux")]
        {
            let _ = std::process::Command::new("x-terminal-emulator")
                .current_dir(&dir)
                .spawn();
        }
        Ok(())
    })
    .await
}

// ---------------------------------------------------------------------------
// 工作区文件目录浏览与只读预览
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_markdown: bool,
    pub is_image: bool,
    pub size: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FileSearchResult {
    pub matches: Vec<FileEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FilePreviewResult {
    pub path: String,
    pub name: String,
    pub is_binary: bool,
    pub is_image: bool,
    pub is_markdown: bool,
    pub mime_type: Option<String>,
    pub text_content: Option<String>,
    pub base64_content: Option<String>,
    pub size: u64,
    pub line_count: Option<usize>,
}

pub(crate) fn is_markdown_extension(ext: &str) -> bool {
    ext.eq_ignore_ascii_case("md")
        || ext.eq_ignore_ascii_case("markdown")
        || ext.eq_ignore_ascii_case("mdown")
}

pub(crate) fn is_image_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "svg" | "webp" | "ico" | "bmp" | "avif"
    )
}

fn guess_image_mime(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        _ => "image/png",
    }
}

fn to_base64(bytes: &[u8]) -> String {
    const CHARSET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut buf = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };
        buf.push(CHARSET[(b0 >> 2) as usize] as char);
        buf.push(CHARSET[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            buf.push(CHARSET[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            buf.push('=');
        }
        if chunk.len() > 2 {
            buf.push(CHARSET[(b2 & 0x3f) as usize] as char);
        } else {
            buf.push('=');
        }
    }
    buf
}

fn build_file_entry(
    workdir: &std::path::Path,
    entry: &std::fs::DirEntry,
) -> AppResult<Option<(FileEntry, std::fs::FileType)>> {
    let name = entry.file_name().to_string_lossy().to_string();
    if name == ".git" {
        return Ok(None);
    }

    let file_type = entry.file_type()?;
    let is_dir = file_type.is_dir();
    let metadata = entry.metadata().ok();
    let size = metadata.as_ref().map(|m| m.len()).unwrap_or(0);

    let ext = std::path::Path::new(&name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let is_markdown = !is_dir && is_markdown_extension(ext);
    let is_image = !is_dir && is_image_extension(ext);

    let abs_path = entry.path();
    let rel_path = match abs_path.strip_prefix(workdir) {
        Ok(p) => p.to_string_lossy().replace('\\', "/"),
        Err(_) => name.clone(),
    };

    Ok(Some((
        FileEntry {
            name,
            path: rel_path,
            is_dir,
            is_markdown,
            is_image,
            size,
        },
        file_type,
    )))
}

fn sort_file_entries(list: &mut [FileEntry]) {
    list.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
}

/// 读取工作区指定相对目录下的所有文件条目（内部核心逻辑，供单元测试与命令调用）。
pub fn read_dir_internal(
    workdir: &std::path::Path,
    path: Option<&str>,
) -> AppResult<Vec<FileEntry>> {
    let target = if let Some(sub) = path.filter(|s| !s.trim().is_empty()) {
        let rel = std::path::Path::new(sub);
        for c in rel.components() {
            if let std::path::Component::ParentDir = c {
                return Err(crate::error::AppError::InvalidPath(
                    "Parent directory traversal not allowed".into(),
                ));
            }
        }
        workdir.join(rel)
    } else {
        workdir.to_path_buf()
    };

    if !target.exists() || !target.is_dir() {
        return Err(crate::error::AppError::InvalidPath(format!(
            "Directory does not exist: {}",
            target.to_string_lossy()
        )));
    }

    // 校验目标路径未脱离工作区
    let canon_workdir = workdir.canonicalize()?;
    let canon_target = target.canonicalize()?;
    if !canon_target.starts_with(&canon_workdir) {
        return Err(crate::error::AppError::InvalidPath(
            "Target directory is outside workspace".into(),
        ));
    }

    let entries = std::fs::read_dir(&target)?;
    let mut list = Vec::new();

    for entry in entries.flatten() {
        if let Some((item, _)) = build_file_entry(workdir, &entry)? {
            list.push(item);
        }
    }

    sort_file_entries(&mut list);

    Ok(list)
}

/// 判断搜索词是否直接命中条目自身（避免仅命中父目录前缀导致子孙节点全部被误标命中）。
fn matches_search_query(item: &FileEntry, q_lower: &str, has_slash: bool) -> bool {
    let name_lower = item.name.to_lowercase();
    if !has_slash {
        return name_lower.contains(q_lower);
    }
    let path_lower = item.path.to_lowercase();
    let prefix_len = path_lower.len().saturating_sub(name_lower.len());
    path_lower
        .match_indices(q_lower)
        .any(|(idx, _)| idx + q_lower.len() > prefix_len)
}

fn should_skip_search_descent(dir_path: &std::path::Path, name: &str) -> bool {
    matches!(
        name,
        "node_modules" | ".pnpm-store" | "__pycache__" | ".venv" | ".next" | ".nuxt" | ".turbo"
    ) || dir_path.join("CACHEDIR.TAG").exists()
}

/// 递归搜索工作区中匹配名称或路径片段的目录与文件（最少 3 个字符，广度优先保障浅层优先）。
#[cfg_attr(not(test), allow(dead_code))]
pub fn search_files_internal(
    workdir: &std::path::Path,
    query: &str,
    max_results: usize,
) -> AppResult<FileSearchResult> {
    search_files_cancellable(workdir, query, max_results, || false)
}

/// 支持取消回调的工作区文件/目录广度优先检索。
pub fn search_files_cancellable<F>(
    workdir: &std::path::Path,
    query: &str,
    max_results: usize,
    mut should_cancel: F,
) -> AppResult<FileSearchResult>
where
    F: FnMut() -> bool,
{
    let normalized = query
        .trim()
        .replace('\\', "/")
        .trim_matches('/')
        .to_lowercase();
    if normalized.chars().count() < 3 || max_results == 0 {
        return Ok(FileSearchResult {
            matches: Vec::new(),
            truncated: false,
        });
    }

    if !workdir.exists() || !workdir.is_dir() {
        return Err(crate::error::AppError::InvalidPath(format!(
            "Workspace directory does not exist: {}",
            workdir.to_string_lossy()
        )));
    }

    const MAX_DEPTH: usize = 32;
    const MAX_VISITED: usize = 100_000;

    let has_slash = normalized.contains('/');
    let mut matches = Vec::new();
    let mut truncated = false;
    let mut visited = 0usize;
    let mut queue = std::collections::VecDeque::new();
    queue.push_back((workdir.to_path_buf(), 0usize));

    while let Some((dir, depth)) = queue.pop_front() {
        if should_cancel() {
            return Ok(FileSearchResult {
                matches: Vec::new(),
                truncated: false,
            });
        }
        let Ok(read) = std::fs::read_dir(&dir) else {
            continue;
        };

        let mut level_items: Vec<(FileEntry, std::path::PathBuf, bool)> = Vec::new();
        for entry in read.flatten() {
            visited += 1;
            if visited % 128 == 0 && should_cancel() {
                return Ok(FileSearchResult {
                    matches: Vec::new(),
                    truncated: false,
                });
            }
            if visited > MAX_VISITED {
                truncated = true;
                break;
            }
            let Ok(Some((item, file_type))) = build_file_entry(workdir, &entry) else {
                continue;
            };
            // 不跟踪符号链接目录，防止循环软链或越界访问
            let can_descend = item.is_dir
                && !file_type.is_symlink()
                && depth + 1 < MAX_DEPTH
                && !should_skip_search_descent(&entry.path(), &item.name);
            level_items.push((item, entry.path(), can_descend));
        }

        level_items.sort_by(|(a, _, _), (b, _, _)| match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        });

        for (item, full_path, can_descend) in level_items {
            if matches_search_query(&item, &normalized, has_slash) {
                matches.push(item);
                if matches.len() >= max_results {
                    truncated = true;
                    break;
                }
            }
            if can_descend {
                queue.push_back((full_path, depth + 1));
            }
        }

        if truncated {
            break;
        }
    }

    Ok(FileSearchResult { matches, truncated })
}

/// 读取工作区指定相对目录下的所有文件条目（文件夹排前，同级按名称字母排序，排除 .git）。
#[tauri::command]
pub async fn repo_read_dir(
    workspace: String,
    app: tauri::AppHandle,
    path: Option<String>,
) -> AppResult<Vec<FileEntry>> {
    run_with_workdir(app, workspace, move |workdir| {
        read_dir_internal(workdir, path.as_deref())
    })
    .await
}

/// 搜索工作区中匹配的目录与文件（要求至少 3 个有效字符）。
#[tauri::command]
pub async fn repo_search_files(
    workspace: String,
    app: tauri::AppHandle,
    query: String,
) -> AppResult<FileSearchResult> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let gen_arc = state.search_generation(&workspace, "file")?;
        let token = gen_arc.fetch_add(1, Ordering::SeqCst) + 1;
        let workdir = state.workspace_path(&workspace)?;
        search_files_cancellable(&workdir, &query, 500, move || {
            gen_arc.load(Ordering::Relaxed) != token
        })
    })
    .await
}

/// 读取工作区指定相对文件的只读预览数据（内部核心逻辑）。
pub fn read_file_internal(workdir: &std::path::Path, path: &str) -> AppResult<FilePreviewResult> {
    let rel = std::path::Path::new(path);
    for c in rel.components() {
        if let std::path::Component::ParentDir = c {
            return Err(crate::error::AppError::InvalidPath(
                "Parent directory traversal not allowed".into(),
            ));
        }
    }

    let target = workdir.join(rel);
    if !target.exists() {
        return Err(crate::error::AppError::InvalidPath(format!(
            "File does not exist: {}",
            path
        )));
    }

    let metadata = target.metadata()?;
    if metadata.is_dir() {
        return Err(crate::error::AppError::InvalidPath(
            "Target is a directory, not a file".into(),
        ));
    }

    let canon_workdir = workdir.canonicalize()?;
    let canon_target = target.canonicalize()?;
    if !canon_target.starts_with(&canon_workdir) {
        return Err(crate::error::AppError::InvalidPath(
            "Target file is outside workspace".into(),
        ));
    }

    file_preview(&path.replace('\\', "/"), metadata.len(), false, || {
        Ok(std::fs::read(&target)?)
    })
}

pub(crate) fn preview_bytes(path: &str, bytes: &[u8], force_text: bool) -> AppResult<FilePreviewResult> {
    file_preview(path, bytes.len() as u64, force_text, || Ok(bytes.to_vec()))
}

fn file_preview(
    path: &str,
    size: u64,
    force_text: bool,
    read: impl FnOnce() -> AppResult<Vec<u8>>,
) -> AppResult<FilePreviewResult> {
    let name = std::path::Path::new(path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string());
    let ext = std::path::Path::new(&name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let is_markdown = !force_text && is_markdown_extension(ext);
    let is_image = !force_text && is_image_extension(ext);
    let rel_path_clean = path.to_string();

    // 图片文件处理
    if is_image {
        let mime = guess_image_mime(ext);
        if size > 25 * 1024 * 1024 {
            // 超大图片提示
            return Ok(FilePreviewResult {
                path: rel_path_clean,
                name,
                is_binary: true,
                is_image: true,
                is_markdown: false,
                mime_type: Some(mime.to_string()),
                text_content: None,
                base64_content: None,
                size,
                line_count: None,
            });
        }

        let bytes = read()?;
        let b64 = to_base64(&bytes);
        return Ok(FilePreviewResult {
            path: rel_path_clean,
            name,
            is_binary: false,
            is_image: true,
            is_markdown: false,
            mime_type: Some(mime.to_string()),
            text_content: None,
            base64_content: Some(b64),
            size,
            line_count: None,
        });
    }

    // 超大文本文件处理（> 5MB 视为大文件，避免内存与 UI 阻塞）
    const MAX_TEXT_BYTES: u64 = 5 * 1024 * 1024;
    if size > MAX_TEXT_BYTES {
        return Ok(FilePreviewResult {
            path: rel_path_clean,
            name,
            is_binary: true,
            is_image: false,
            is_markdown,
            mime_type: None,
            text_content: None,
            base64_content: None,
            size,
            line_count: None,
        });
    }

    let bytes = read()?;

    // 二进制启发式检测（首 8KB 是否包含 null byte）
    let check_len = bytes.len().min(8192);
    let has_null = bytes[..check_len].contains(&0);
    if has_null {
        return Ok(FilePreviewResult {
            path: rel_path_clean,
            name,
            is_binary: true,
            is_image: false,
            is_markdown,
            mime_type: None,
            text_content: None,
            base64_content: None,
            size,
            line_count: None,
        });
    }

    match String::from_utf8(bytes) {
        Ok(text) => {
            let line_count = text.lines().count();
            Ok(FilePreviewResult {
                path: rel_path_clean,
                name,
                is_binary: false,
                is_image: false,
                is_markdown,
                mime_type: Some("text/plain".into()),
                text_content: Some(text),
                base64_content: None,
                size,
                line_count: Some(line_count),
            })
        }
        Err(_) => Ok(FilePreviewResult {
            path: rel_path_clean,
            name,
            is_binary: true,
            is_image: false,
            is_markdown,
            mime_type: None,
            text_content: None,
            base64_content: None,
            size,
            line_count: None,
        }),
    }
}

/// 读取工作区指定相对文件的只读预览数据（文本、Base64 图片或二进制判定）。
#[tauri::command]
pub async fn repo_read_file(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
) -> AppResult<FilePreviewResult> {
    run_with_workdir(app, workspace, move |workdir| {
        read_file_internal(workdir, &path)
    })
    .await
}

// ---------------------------------------------------------------------------
// 工作区文件写操作（新建 / 重命名 / 复制 / 移动 / 导入 / 删除）
// ---------------------------------------------------------------------------

/// 新建空文件（父目录必须已存在，同名不覆盖）。
#[tauri::command]
pub async fn repo_fs_create_file(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
) -> AppResult<String> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::files::create_file(repo.workdir().ok_or(AppError::NoRepo)?, &path)
    })
    .await
}

/// 新建文件夹（父目录必须已存在）。
#[tauri::command]
pub async fn repo_fs_create_dir(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
) -> AppResult<String> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::files::create_dir(repo.workdir().ok_or(AppError::NoRepo)?, &path)
    })
    .await
}

/// 在同一目录内重命名文件或文件夹。
#[tauri::command]
pub async fn repo_fs_rename(
    workspace: String,
    app: tauri::AppHandle,
    path: String,
    new_name: String,
) -> AppResult<String> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::files::rename_entry(repo.workdir().ok_or(AppError::NoRepo)?, &path, &new_name)
    })
    .await
}

/// 复制条目到工作区内的目标目录（`Rename` 策略遇到重名自动改名）。
#[tauri::command]
pub async fn repo_fs_copy(
    workspace: String,
    app: tauri::AppHandle,
    sources: Vec<String>,
    dest_dir: String,
    on_conflict: crate::files::ConflictPolicy,
) -> AppResult<crate::files::ImportReport> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::files::copy_entries(
            repo.workdir().ok_or(AppError::NoRepo)?,
            &sources,
            &dest_dir,
            on_conflict,
        )
    })
    .await
}

/// 移动条目到工作区内的目标目录（内部拖放 / 剪切粘贴）。
#[tauri::command]
pub async fn repo_fs_move(
    workspace: String,
    app: tauri::AppHandle,
    sources: Vec<String>,
    dest_dir: String,
    on_conflict: crate::files::ConflictPolicy,
) -> AppResult<crate::files::ImportReport> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::files::move_entries(
            repo.workdir().ok_or(AppError::NoRepo)?,
            &sources,
            &dest_dir,
            on_conflict,
        )
    })
    .await
}

/// 把外部路径（拖放/对话框选中）导入工作区；`move` 仅对工作区内条目生效。
#[tauri::command]
pub async fn repo_fs_import(
    workspace: String,
    app: tauri::AppHandle,
    paths: Vec<String>,
    dest_dir: String,
    mode: crate::files::TransferMode,
    on_conflict: crate::files::ConflictPolicy,
) -> AppResult<crate::files::ImportReport> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::files::transfer(
            repo.workdir().ok_or(AppError::NoRepo)?,
            &paths,
            &dest_dir,
            mode,
            on_conflict,
        )
    })
    .await
}

/// 删除条目；`permanent` 为假时移入系统回收站。
#[tauri::command]
pub async fn repo_fs_delete(
    workspace: String,
    app: tauri::AppHandle,
    paths: Vec<String>,
    permanent: bool,
) -> AppResult<crate::files::DeleteReport> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::files::delete_entries(repo.workdir().ok_or(AppError::NoRepo)?, &paths, permanent)
    })
    .await
}

/// 授权一批外部路径可被读取（拖放/对话框明确选择后调用），返回失败原因。
#[tauri::command]
pub fn system_allow_external_paths(paths: Vec<String>) -> AppResult<Vec<String>> {
    if paths.len() > crate::files::MAX_IMPORT_ENTRIES {
        return Err(AppError::InvalidPath(format!(
            "一次最多授权 {} 项",
            crate::files::MAX_IMPORT_ENTRIES
        )));
    }
    Ok(crate::files::grant_external(&paths))
}

/// 收回外部路径的读取授权。
#[tauri::command]
pub fn system_revoke_external_paths(paths: Vec<String>) {
    crate::files::revoke_external(&paths);
}

/// 读取系统剪贴板中的文件列表（Windows 走 CF_HDROP，其它平台暂不支持）。
#[tauri::command]
pub fn system_clipboard_files() -> AppResult<Vec<String>> {
    Ok(clipboard_file_paths())
}

#[cfg(windows)]
fn clipboard_file_paths() -> Vec<String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    const CF_HDROP: u32 = 15;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(owner: *mut core::ffi::c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn GetClipboardData(format: u32) -> *mut core::ffi::c_void;
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn DragQueryFileW(drop: *mut core::ffi::c_void, index: u32, path: *mut u16, len: u32) -> u32;
    }

    // SAFETY: 先打开剪贴板，读取期间句柄由系统持有；所有分支都会关闭剪贴板。
    unsafe {
        // 剪贴板可能被别的进程短暂占用，失败时重试几次。
        let mut opened = 0;
        for _ in 0..5 {
            opened = OpenClipboard(std::ptr::null_mut());
            if opened != 0 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        if opened == 0 {
            return Vec::new();
        }
        let drop = GetClipboardData(CF_HDROP);
        if drop.is_null() {
            CloseClipboard();
            return Vec::new();
        }
        let count = DragQueryFileW(drop, u32::MAX, std::ptr::null_mut(), 0);
        let mut paths = Vec::with_capacity(count as usize);
        for index in 0..count {
            let len = DragQueryFileW(drop, index, std::ptr::null_mut(), 0);
            if len == 0 {
                continue;
            }
            let mut buffer = vec![0u16; len as usize + 1];
            let written = DragQueryFileW(drop, index, buffer.as_mut_ptr(), buffer.len() as u32);
            if written == 0 {
                continue;
            }
            buffer.truncate(written as usize);
            paths.push(OsString::from_wide(&buffer).to_string_lossy().into_owned());
        }
        CloseClipboard();
        paths
    }
}

#[cfg(not(windows))]
fn clipboard_file_paths() -> Vec<String> {
    Vec::new()
}

/// Start a workspace-scoped full scan; only progress travels over the channel.
#[tauri::command]
pub async fn repo_search_content_start(workspace: String, app: tauri::AppHandle, options: crate::content_search::ContentSearchOptions, on_event: tauri::ipc::Channel<crate::search_session::Progress>) -> AppResult<String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let root = state.workspace_path(&workspace)?;
        state.content_searches.start(&workspace, root, options, move |progress| { let _ = on_event.send(progress); })
    }).await
}

#[tauri::command]
pub async fn repo_search_content_files(workspace: String, app: tauri::AppHandle, search_id: String, offset: usize, limit: usize, since_version: u64) -> AppResult<Vec<crate::search_session::FileSummary>> {
    Ok(app.state::<AppState>().content_searches.get(&workspace, &search_id)?.files(offset, limit, since_version))
}

#[tauri::command]
pub async fn repo_search_content_matches(workspace: String, app: tauri::AppHandle, search_id: String, file_id: usize, offset: usize, limit: usize) -> AppResult<Vec<crate::content_search::LineContentMatch>> {
    let task = app.state::<AppState>().content_searches.get(&workspace, &search_id)?;
    run_blocking(move || task.matches(file_id, offset, limit)).await
}

#[tauri::command]
pub async fn repo_search_content_issues(workspace: String, app: tauri::AppHandle, search_id: String, offset: usize, limit: usize) -> AppResult<Vec<crate::search_session::SearchIssue>> {
    let task = app.state::<AppState>().content_searches.get(&workspace, &search_id)?;
    run_blocking(move || task.issues(offset, limit)).await
}

#[tauri::command]
pub async fn repo_cancel_content_search(workspace: String, app: tauri::AppHandle, search_id: String) -> AppResult<()> {
    app.state::<AppState>().content_searches.get(&workspace, &search_id)?.cancel();
    Ok(())
}

#[tauri::command]
pub async fn repo_release_content_search(workspace: String, app: tauri::AppHandle, search_id: String) -> AppResult<()> {
    app.state::<AppState>().content_searches.release(&workspace, &search_id);
    Ok(())
}

/// 自动发现当前工作区下主流语言/构建工具的可执行脚本列表。
#[tauri::command]
pub async fn repo_discover_scripts(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<Vec<crate::project_scripts::ScriptGroup>> {
    run_with_workdir(
        app,
        workspace,
        crate::project_scripts::discover_scripts_internal,
    )
    .await
}

/// 启动执行工作区中的某个脚本（后台并发运行，通过 `script://output` 与 `script://exit` 推送状态）。
#[tauri::command]
pub async fn repo_run_script(
    workspace: String,
    app: tauri::AppHandle,
    request: crate::project_scripts::ScriptItem,
) -> AppResult<crate::script_runner::ScriptRunSession> {
    run_blocking(move || {
        let workdir = app.state::<AppState>().workspace_path(&workspace)?;
        let app_clone = app.clone();
        app.state::<AppState>().script_runner.start_script(
            app_clone,
            &workspace,
            &workdir,
            crate::script_runner::RunScriptRequest {
                script_id: request.id,
                name: request.name,
                cwd: request.cwd,
                display_command: request.display_command,
            },
        )
    })
    .await
}

/// 终止指定正在运行的脚本及其子进程树。
#[tauri::command]
pub async fn repo_stop_script(app: tauri::AppHandle, run_id: String) -> AppResult<()> {
    run_blocking(move || app.state::<AppState>().script_runner.stop_script(&run_id)).await
}

/// 获取当前正在运行中的所有脚本会话。
///
/// 传入 `workspace` 时只返回该工作区的运行实例：同一项目的不同 worktree 共用
/// 同一套脚本 id，UI 必须按工作区过滤才不会把别人的 dev server 当成自己的。
#[tauri::command]
pub async fn repo_list_running_scripts(
    app: tauri::AppHandle,
    workspace: Option<String>,
) -> AppResult<Vec<crate::script_runner::ScriptRunSession>> {
    run_blocking(move || {
        let runner = &app.state::<AppState>().script_runner;
        Ok(match workspace {
            Some(path) => runner.list_running_for(&path),
            None => runner.list_running(),
        })
    })
    .await
}

#[tauri::command]
pub async fn terminal_create(
    workspace: String,
    cols: u16,
    rows: u16,
    app: tauri::AppHandle,
) -> AppResult<crate::terminal::TerminalSession> {
    run_blocking(move || {
        let cwd = app.state::<AppState>().workspace_path(&workspace)?;
        app.state::<AppState>().terminal_manager.create(app.clone(), &workspace, &cwd, cols, rows)
    }).await
}

#[tauri::command]
pub async fn terminal_write(app: tauri::AppHandle, terminal_id: String, data: String) -> AppResult<()> {
    run_blocking(move || app.state::<AppState>().terminal_manager.write(&terminal_id, &data)).await
}

#[tauri::command]
pub async fn terminal_resize(app: tauri::AppHandle, terminal_id: String, cols: u16, rows: u16) -> AppResult<()> {
    run_blocking(move || app.state::<AppState>().terminal_manager.resize(&terminal_id, cols, rows)).await
}

#[tauri::command]
pub async fn terminal_close(app: tauri::AppHandle, terminal_id: String) -> AppResult<()> {
    run_blocking(move || { app.state::<AppState>().terminal_manager.close(&terminal_id); Ok(()) }).await
}

#[tauri::command]
pub async fn terminal_list(app: tauri::AppHandle, workspace: String) -> AppResult<Vec<crate::terminal::TerminalSession>> {
    run_blocking(move || Ok(app.state::<AppState>().terminal_manager.list_for_workspace(&workspace))).await
}

#[tauri::command]
pub async fn repo_continue_operation(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::continue_operation).await
}

#[tauri::command]
pub async fn repo_abort_operation(
    workspace: String,
    app: tauri::AppHandle,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, crate::operations::abort_operation).await
}

#[tauri::command]
pub async fn repo_publish_branch(
    app: tauri::AppHandle,
    workspace: String,
    remote: Option<String>,
) -> AppResult<crate::model::SyncResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::operations::publish_branch(repo, remote.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn repo_cancel_operation(app: tauri::AppHandle, workspace: String) -> AppResult<()> {
    let workdir = app.state::<AppState>().workspace_path(&workspace)?;
    app.state::<AppState>()
        .search_generation(&workspace, "operation")?
        .fetch_add(1, Ordering::SeqCst);
    run_blocking(move || {
        crate::process::cancel_git(&workdir);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn catalog_take_warning(app: tauri::AppHandle) -> AppResult<Option<String>> {
    Ok(app
        .state::<AppState>()
        .catalog_warning
        .lock()
        .map_err(|_| AppError::State("catalog warning lock poisoned".into()))?
        .take())
}

#[tauri::command]
pub async fn repo_worktree_options(
    app: tauri::AppHandle,
    workspace: String,
) -> AppResult<crate::worktrees::WorktreeOptions> {
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    run_blocking(move || {
        let mut options = crate::worktrees::options(&git2::Repository::open(&path)?)?;
        let catalog = app.state::<AppState>();
        let catalog = catalog
            .catalog
            .lock()
            .map_err(|_| AppError::State("catalog poisoned".into()))?;
        options.default_group = catalog
            .repos
            .iter()
            .find(|entry| entry.path == crate::catalog::normalize_path(&workspace))
            .map(|entry| entry.group.clone())
            .unwrap_or_else(|| crate::catalog::extract_basename(&options.main_path));
        options.groups = catalog
            .groups
            .iter()
            .map(|group| group.name.clone())
            .collect();
        if !options.groups.contains(&options.default_group) {
            options.groups.push(options.default_group.clone());
        }
        Ok(options)
    })
    .await
}

#[tauri::command]
pub async fn repo_worktree_prepare(
    app: tauri::AppHandle,
    workspace: String,
    input: crate::worktrees::WorktreeInput,
) -> AppResult<crate::worktrees::WorktreePlan> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::worktrees::prepare(repo, input)
    })
    .await
}

#[tauri::command]
pub async fn repo_worktree_create(
    app: tauri::AppHandle,
    workspace: String,
    plan: crate::worktrees::WorktreePlan,
    group: String,
) -> AppResult<crate::worktrees::WorktreeResult> {
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    let gate = app.state::<AppState>().workspace_gate(&workspace)?;
    let generation = app
        .state::<AppState>()
        .search_generation(&workspace, "operation")?;
    let expected = generation.load(Ordering::SeqCst);
    run_blocking(move || {
        let _write = gate
            .lock()
            .map_err(|_| AppError::State("repository lock poisoned".into()))?;
        app.state::<AppState>().workspace_path(&workspace)?;
        let repo = git2::Repository::open(path)?;
        let execution = {
            let _operation = crate::process::begin_operation(generation, expected)?;
            crate::worktrees::add(&repo, &plan)
        };
        let mut result = crate::worktrees::reconcile(&repo, &plan, execution);
        if matches!(result.state, crate::worktrees::CreationState::Created) {
            result.catalog_error = app
                .state::<AppState>()
                .register_worktree(&result.path, &group)
                .err()
                .map(|error| error.to_string());
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
pub async fn catalog_register_worktree(
    app: tauri::AppHandle,
    plan: crate::worktrees::WorktreePlan,
    group: String,
) -> AppResult<()> {
    run_blocking(move || {
        let repo = git2::Repository::open(&plan.input.path)?;
        let gate = app.state::<AppState>().workspace_gate(&plan.input.path)?;
        let _write = gate
            .lock()
            .map_err(|_| AppError::State("repository lock poisoned".into()))?;
        let result = crate::worktrees::reconcile(&repo, &plan, Ok(()));
        if !matches!(result.state, crate::worktrees::CreationState::Created) {
            return Err(AppError::State(
                "工作树状态已变化，请在仓库管理中检查该路径".into(),
            ));
        }
        app.state::<AppState>()
            .register_worktree(&result.path, &group)
    })
    .await
}

#[tauri::command]
pub async fn repo_merge_prepare(
    app: tauri::AppHandle,
    workspace: String,
    source_ref: String,
    mode: crate::operations::MergeMode,
) -> AppResult<crate::operations::MergePlan> {
    run_with_repo_unlocked(app, workspace, move |repo| {
        crate::operations::prepare_merge(repo, &source_ref, mode)
    })
    .await
}

#[tauri::command]
pub async fn repo_merge_branch(
    app: tauri::AppHandle,
    workspace: String,
    plan: crate::operations::MergePlan,
    message: String,
) -> AppResult<crate::operations::MergeResult> {
    let path = app.state::<AppState>().workspace_path(&workspace)?;
    let gate = app.state::<AppState>().workspace_gate(&workspace)?;
    let generation = app
        .state::<AppState>()
        .search_generation(&workspace, "operation")?;
    let expected = generation.load(Ordering::SeqCst);
    run_blocking(move || {
        let _write = gate
            .lock()
            .map_err(|_| AppError::State("repository lock poisoned".into()))?;
        app.state::<AppState>().workspace_path(&workspace)?;
        let repo = git2::Repository::open(path)?;
        let execution = {
            let _operation = crate::process::begin_operation(generation, expected)?;
            let current = crate::operations::prepare_merge(&repo, &plan.source_ref, plan.mode)?;
            if current != plan {
                return Err(AppError::State(
                    "分支或仓库状态已变化，请重新确认合并".into(),
                ));
            }
            crate::operations::execute_merge(&repo, &plan, &message)
        };
        crate::operations::read_merge_result(&repo, &plan, execution)
    })
    .await
}

#[tauri::command]
pub async fn repo_remote_options(
    app: tauri::AppHandle,
    workspace: String,
) -> AppResult<crate::remote_sync::RemoteOptions> {
    run_with_repo_unlocked(app, workspace, crate::remote_sync::options).await
}
#[tauri::command]
pub async fn repo_pull_prepare(
    app: tauri::AppHandle,
    workspace: String,
    remote: String,
    branch: String,
    strategy: crate::remote_sync::PullStrategy,
) -> AppResult<crate::remote_sync::PullPlan> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::remote_sync::prepare_pull(repo, &remote, &branch, strategy)
    })
    .await
}
#[tauri::command]
pub async fn repo_pull_apply(
    app: tauri::AppHandle,
    workspace: String,
    plan: crate::remote_sync::PullPlan,
) -> AppResult<crate::operations::MergeResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::remote_sync::apply_pull(repo, &plan)
    })
    .await
}
#[tauri::command]
pub async fn repo_push_prepare(
    app: tauri::AppHandle,
    workspace: String,
    remote: String,
    branch: String,
    mode: crate::remote_sync::PushMode,
    set_upstream: bool,
) -> AppResult<crate::remote_sync::PushPlan> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::remote_sync::prepare_push(repo, &remote, &branch, mode, set_upstream)
    })
    .await
}
#[tauri::command]
pub async fn repo_push_apply(
    app: tauri::AppHandle,
    workspace: String,
    plan: crate::remote_sync::PushPlan,
) -> AppResult<crate::remote_sync::PushResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::remote_sync::apply_push(repo, &plan)
    })
    .await
}
#[tauri::command]
pub async fn repo_push_check(
    app: tauri::AppHandle,
    workspace: String,
    plan: crate::remote_sync::PushPlan,
    repair_local: bool,
) -> AppResult<crate::remote_sync::PushResult> {
    run_with_repo_write(app, workspace, move |repo| {
        crate::remote_sync::check_push(repo, &plan, repair_local)
    })
    .await
}

pub(crate) fn activate_workspace_blocking(
    state: &AppState,
    path: String,
) -> AppResult<crate::model::WorkspaceInfo> {
    let started = std::time::Instant::now();
    let repo = git::discover(&path)?;
    let canonical = repo.workdir().ok_or(AppError::NoRepo)?.canonicalize()?;
    let workdir = crate::catalog::normalize_path(&canonical.to_string_lossy());
    let repo = git2::Repository::open(&workdir)?;
    let repository_id = crate::worktrees::repository_id(&repo)?;
    state.activate_workspace(workdir.clone(), repo)?;
    let summary = state
        .workspace_summaries()?
        .into_iter()
        .find(|item| item.path == workdir)
        .ok_or(AppError::NoRepo)?;
    if std::env::var_os("GIT_HUNK_STARTUP_TRACE").is_some() {
        eprintln!(
            "[startup] workspace_activate elapsed_ms={}",
            started.elapsed().as_millis()
        );
    }
    Ok(crate::model::WorkspaceInfo {
        workdir,
        repository_id,
        branch: summary.branch.clone(),
        detached: summary.detached,
        summary,
    })
}

#[tauri::command]
pub async fn workspace_activate(
    app: tauri::AppHandle,
    path: String,
) -> AppResult<crate::model::WorkspaceInfo> {
    run_blocking(move || activate_workspace_blocking(&app.state::<AppState>(), path)).await
}

#[tauri::command]
pub async fn repo_record_visit(app: tauri::AppHandle, workspace: String) -> AppResult<()> {
    run_blocking(move || app.state::<AppState>().record_workspace_visit(&workspace)).await
}
