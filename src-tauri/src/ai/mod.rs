//! 提交区 AI 后端：多服务配置、只读暂存区采集、流式 OpenAI 兼容客户端与单提交生成。
//!
//! AI 只生成一条提交信息供用户确认回填，不暂存、不提交、不修改任何 Git 引用。
//! 应用入口需要 `mod ai;`、`.manage(ai::AiState::new(app.handle()))` 并注册本模块
//! 导出的 `ai_*` 命令；所有网络访问都在 Rust 侧完成。

pub mod client;
pub mod context;
mod generator;
pub mod settings;

use git2::Repository;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

pub use settings::{AiSaveProfileInput, AiSettingsView, AiState};

use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// 单提交生成请求：只指定仓库与当前表单允许的类型，不携带服务、范围或数量。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiGenerateCommitRequest {
    pub request_id: String,
    pub workspace: String,
    pub allowed_types: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiCommitDraft {
    #[serde(rename = "type")]
    pub r#type: String,
    pub scope: String,
    pub subject: String,
    pub body: String,
    pub breaking: String,
}

/// 一次生成只返回一份草稿和采集时的暂存区指纹；不返回计划或变更单元。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiGenerationResult {
    pub fingerprint: String,
    pub draft: AiCommitDraft,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AiGenerationPhase {
    Collecting,
    Analyzing,
    Generating,
    Validating,
    Done,
}

/// 只保留阶段进度；模型原始增量与多提交事件不再传给前端。
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "name", rename_all = "snake_case")]
pub enum AiGenerationEvent {
    Progress {
        phase: AiGenerationPhase,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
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
pub async fn ai_generate_commit(
    app: AppHandle,
    state: State<'_, AiState>,
    request: AiGenerateCommitRequest,
    on_event: Channel<AiGenerationEvent>,
) -> AppResult<AiGenerationResult> {
    if request.request_id.trim().is_empty() {
        return Err(AppError::State("缺少 AI 生成请求 ID".into()));
    }
    let workspace_path = resolve_workspace(&app, &request.workspace)?;
    let (sequence, cancel) = state.begin_job(&request.request_id);
    let result = generator::generate_commit(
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
pub async fn ai_cancel_generation(
    state: State<'_, AiState>,
    request_id: String,
) -> AppResult<()> {
    state.cancel_job(&request_id);
    Ok(())
}

/// 仅供回填前核对：重新采集暂存区并比较指纹，不暂存、不提交、不改写任何引用。
#[tauri::command]
pub async fn ai_verify_staged(
    app: AppHandle,
    workspace: String,
    fingerprint: String,
) -> AppResult<bool> {
    if fingerprint.trim().is_empty() {
        return Err(AppError::State("缺少暂存区变更指纹，无法校验".into()));
    }
    let path = resolve_workspace(&app, &workspace)?;
    tauri::async_runtime::spawn_blocking(move || -> AppResult<bool> {
        let repo = Repository::open(&path)
            .map_err(|e| AppError::State(format!("无法打开当前仓库：{e}")))?;
        generator::verify_staged_fingerprint(&repo, &fingerprint)
    })
    .await
    .map_err(|e| AppError::State(format!("校验暂存区的后台任务异常：{e}")))?
}
