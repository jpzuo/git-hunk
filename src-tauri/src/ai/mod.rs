//! 提交区 AI 后端：多服务配置、变更采集、流式 OpenAI 兼容客户端与提交规划。
//!
//! 应用入口需要 `mod ai;`、`.manage(ai::AiState::new(&app.handle().clone()))`
//! 并注册本模块导出的 `ai_*` 命令。模块内所有网络访问都在 Rust 侧完成。

pub mod client;
pub mod context;
pub mod planner;
pub mod settings;

use git2::Repository;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

pub use settings::{AiSaveProfileInput, AiSettingsView, AiState};

use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPlanRequest {
    pub request_id: String,
    pub workspace: String,
    pub scope: String,
    pub amend: bool,
    pub single_only: bool,
    pub allowed_types: Vec<String>,
    pub profile_id: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiCommitDraft {
    pub unit_ids: Vec<u32>,
    #[serde(rename = "type")]
    pub r#type: String,
    pub scope: String,
    pub subject: String,
    pub body: String,
    pub breaking: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUnitView {
    pub id: u32,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub additions: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deletions: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPlanResult {
    pub fingerprint: String,
    pub units: Vec<AiUnitView>,
    pub commits: Vec<AiCommitDraft>,
}

/// 事件对外使用 `name` 判别式，名称与前端契约保持一致（如 `commit_started`）。
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "name", rename_all = "snake_case")]
pub enum AiPlanEvent {
    Progress {
        phase: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        index: Option<usize>,
        #[serde(skip_serializing_if = "Option::is_none")]
        total: Option<usize>,
    },
    CommitStarted {
        index: usize,
        total: usize,
    },
    Delta {
        index: usize,
        text: String,
    },
    CommitReady {
        index: usize,
        total: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        commit: Option<AiCommitDraft>,
    },
}

#[tauri::command]
pub async fn ai_get_settings(state: State<'_, AiState>) -> AppResult<AiSettingsView> {
    state.view()
}

#[tauri::command]
pub async fn ai_save_profile(
    state: State<'_, AiState>,
    profile: AiSaveProfileInput,
) -> AppResult<AiSettingsView> {
    state.save_profile(profile)
}

#[tauri::command]
pub async fn ai_delete_profile(
    state: State<'_, AiState>,
    profile_id: String,
) -> AppResult<AiSettingsView> {
    state.delete_profile(&profile_id)
}

#[tauri::command]
pub async fn ai_select_profile(
    state: State<'_, AiState>,
    profile_id: String,
) -> AppResult<AiSettingsView> {
    state.select_profile(&profile_id)
}

#[tauri::command]
pub async fn ai_save_rules(
    state: State<'_, AiState>,
    rules: String,
) -> AppResult<AiSettingsView> {
    state.save_rules(rules)
}

fn resolve_workspace(app: &AppHandle, workspace: &str) -> AppResult<std::path::PathBuf> {
    app.state::<AppState>().workspace_path(workspace)
}

#[tauri::command]
pub async fn ai_generate_plan(
    app: AppHandle,
    state: State<'_, AiState>,
    request: AiPlanRequest,
    on_event: Channel<AiPlanEvent>,
) -> AppResult<AiPlanResult> {
    if request.request_id.trim().is_empty() {
        return Err(AppError::State("缺少 AI 生成请求 ID".into()));
    }
    if request.scope != "staged" && request.scope != "all" {
        return Err(AppError::State("AI 生成范围无效，只能是 staged 或 all".into()));
    }
    let workspace_path = resolve_workspace(&app, &request.workspace)?;
    let (sequence, cancel) = state.begin_job(&request.request_id);
    let result = planner::generate_plan(
        workspace_path,
        &state,
        &request,
        cancel,
        &on_event,
    )
    .await;
    state.finish_job(&request.request_id, sequence);
    result
}

#[tauri::command]
pub async fn ai_cancel_plan(state: State<'_, AiState>, request_id: String) -> AppResult<()> {
    state.cancel_job(&request_id);
    Ok(())
}

#[tauri::command]
pub async fn ai_verify_context(
    app: AppHandle,
    workspace: String,
    scope: String,
    amend: bool,
    fingerprint: String,
) -> AppResult<bool> {
    if fingerprint.trim().is_empty() {
        return Err(AppError::State("缺少变更指纹，无法校验上下文".into()));
    }
    let path = resolve_workspace(&app, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || -> AppResult<bool> {
        let repo = Repository::open(&path)
            .map_err(|e| AppError::State(format!("无法打开当前仓库：{e}")))?;
        let snapshot = context::collect_change_snapshot(&repo, &scope, amend)?;
        Ok(snapshot.fingerprint == fingerprint)
    })
    .await
    .map_err(|e| AppError::State(format!("校验变更上下文的后台任务异常：{e}")))?
}
