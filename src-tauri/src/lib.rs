//! 隙光 · Hunklight 后端入口。
//!
//! M0 阶段目标：接好 git2，提供仓库打开、状态读取、diff 解析、hunk 级 stage/discard、
//! commit 等最小闭环能力，并通过 Tauri 命令暴露给前端。

// MSVC 链接器会通过 stdout 报告「正在创建库 …lib」这类正常信息，
// 被 rustc 当作 linker_messages 告警；这里关掉以免淹没真正的告警。
#![allow(linker_messages)]

mod ai;
mod catalog;
mod commands;
mod documents;
mod content_search;
mod search_session;
mod error;
mod files;
mod import_paths;
mod git;
mod history;
mod model;
mod operations;
mod process;
mod remote_sync;
mod project_scripts;
mod script_runner;
mod terminal;
mod state;
mod update;
mod watcher;
mod worktrees;

/// 冒烟验证入口，供 `bin/smoke.rs` 在真实仓库上驱动业务函数。
pub mod smoke;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod e2e_tests;

#[cfg(test)]
mod history_tests;

#[cfg(test)]
mod pair_tests;

#[cfg(test)]
mod stash_tests;

#[cfg(test)]
mod operation_tests;

#[cfg(test)]
mod workspace_tests;

#[cfg(test)]
mod catalog_tests;

#[cfg(test)]
mod regression_tests;

#[cfg(test)]
mod startup_tests;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

use state::AppState;

/// 恢复并置顶显示主窗口。
fn restore_main_window(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.visibility.set_visible(true);
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let startup_started = std::time::Instant::now();
    let is_quitting = Arc::new(AtomicBool::new(false));
    let quitting_for_window = Arc::clone(&is_quitting);
    let quitting_for_run = is_quitting;

    tauri::Builder::default()
        .on_page_load(move |_webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
                && std::env::var_os("GIT_HUNK_STARTUP_TRACE").is_some()
            {
                eprintln!("[startup] page_loaded elapsed_ms={}", startup_started.elapsed().as_millis());
            }
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            restore_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .manage(update::PendingUpdate::default())
        .setup(move |app| {
            app.manage(ai::AiState::new(app.handle()));
            #[cfg(desktop)]
            {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }

            // 初始化仓库管理中心存储路径
            if let Some(state) = app.try_state::<AppState>() {
                state.init_catalog_path(&app.handle().clone());
                state.content_searches.configure_cache(app.path().app_cache_dir()?.join("content-search"));
            }

            // 创建系统托盘与右键菜单（支持点击恢复窗口与真正退出应用）
            let show_item = MenuItem::with_id(app, "tray_show", "显示主窗口", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(
                app,
                "tray_quit",
                "退出 隙光 · Hunklight",
                true,
                None::<&str>,
            )?;
            let tray_menu = Menu::with_items(app, &[&show_item, &separator, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&tray_menu)
                .tooltip("隙光 · Hunklight")
                .show_menu_on_left_click(false)
                .on_menu_event(move |app_handle, event| match event.id().as_ref() {
                    "tray_show" => restore_main_window(app_handle),
                    "tray_quit" => {
                        restore_main_window(app_handle);
                        let _ = app_handle.emit("app://quit-requested", ());
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        restore_main_window(tray.app_handle());
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            // 仓库变更监听：状态变化时向前端推送 repo://changed
            let watcher_flag = Arc::new(AtomicBool::new(false));
            watcher::start(app.handle().clone(), watcher_flag);
            Ok(())
        })
        .on_window_event(move |window, event| match event {
            // 拦截 Alt+F4 / 任务栏关闭等系统关闭请求，改为隐藏到系统托盘并降频后台监视
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if !quitting_for_window.load(Ordering::SeqCst) {
                    api.prevent_close();
                    if let Some(state) = window.try_state::<AppState>() {
                        state.visibility.set_visible(false);
                    }
                    let _ = window.hide();
                }
            }
            tauri::WindowEvent::Focused(true) => {
                if let Some(state) = window.try_state::<AppState>() {
                    state.visibility.set_visible(true);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::repo_open,
            commands::repo_discover,
            commands::repo_status,
            // 多工作区
            commands::workspace_open,
            commands::workspace_activate,
            commands::repo_record_visit,
            commands::workspace_switch,
            commands::workspace_close,
            commands::workspace_list,
            commands::repo_diff_file,
            commands::repo_workdir_file_pair,
            commands::repo_resolve_conflict,
            commands::repo_conflict_merge_data,
            commands::repo_conflict_merge_apply,
            commands::repo_stage_file,
            commands::repo_unstage_file,
            commands::repo_discard_file,
            commands::repo_stage_paths,
            commands::repo_unstage_paths,
            commands::repo_discard_paths,
            commands::repo_clean_untracked_paths,
            commands::repo_add_to_gitignore,
            commands::repo_stage_hunk,
            commands::repo_unstage_hunk,
            commands::repo_discard_hunk,
            commands::repo_commit,
            commands::repo_amend,
            commands::repo_undo_commit,
            commands::repo_discard_all_changes,
            commands::repo_discard_all_unstaged,
            commands::repo_unstage_all,
            commands::repo_clean_untracked,
            commands::repo_sync,
            commands::repo_abort_merge,
            commands::repo_continue_operation,
            commands::repo_abort_operation,
            commands::repo_abort_rebase,
            commands::repo_abort_cherry_pick,
            commands::repo_history,
            commands::repo_commit_statistics,
            commands::repo_commit_statistics_start,
            commands::repo_commit_statistics_cancel_request,
            commands::repo_cancel_commit_statistics,
            commands::repo_cancel_history_search,
            commands::repo_commit_detail,
            commands::repo_commit_tree,
            commands::repo_commit_file_preview,
            commands::repo_file_history,
            commands::repo_file_blame,
            commands::repo_compare_file_versions,
            commands::repo_commit_file_diff,
            commands::repo_commit_file_pair,
            // 分支
            commands::repo_branches,
            commands::repo_branch_create,
            commands::repo_branch_checkout,
            commands::repo_branch_delete,
            commands::repo_branch_rename,
            // 远程
            commands::repo_remotes,
            commands::repo_fetch,
            commands::repo_pull,
            commands::repo_push,
            commands::repo_publish_branch,
            commands::repo_cancel_operation,
            // Stash
            commands::repo_stashes,
            commands::repo_stash_detail,
            commands::repo_stash_file_pair,
            commands::repo_stash_save,
            commands::repo_stash_pop,
            commands::repo_stash_apply,
            commands::repo_stash_drop,
            commands::repo_stash_clear,
            commands::repo_stash_branch,
            // Tag
            commands::repo_tags,
            commands::repo_tag_create,
            commands::repo_tag_delete,
            commands::repo_tag_push,
            commands::repo_tag_push_all,
            commands::repo_tag_checkout,
            // 仓库管理中心与分组
            commands::catalog_list,
            commands::catalog_take_warning,
            commands::catalog_repo_rename,
            commands::catalog_repo_set_group,
            commands::catalog_repo_remove,
            commands::catalog_group_create,
            commands::catalog_group_rename,
            commands::catalog_group_delete,
            commands::catalog_discover_worktrees,
            commands::catalog_import_worktrees,
            commands::repo_worktree_options,
            commands::repo_worktree_prepare,
            commands::repo_worktree_create,
            commands::repo_merge_prepare,
            commands::repo_merge_branch,
            commands::repo_remote_options,
            commands::repo_pull_prepare,
            commands::repo_pull_apply,
            commands::repo_push_prepare,
            commands::repo_push_apply,
            commands::repo_push_check,
            commands::catalog_register_worktree,
            // 原生窗口控制
            commands::window_minimize,
            commands::window_toggle_maximize,
            commands::window_close,
            commands::window_is_maximized,
            commands::window_start_dragging,
            // 系统与外部工具联动
            commands::system_open_file,
            commands::system_reveal_in_explorer,
            commands::system_open_terminal,
            commands::system_allow_external_paths,
            commands::system_revoke_external_paths,
            commands::system_clipboard_files,
            // 工作区文件目录浏览与只读预览
            commands::repo_read_dir,
            commands::repo_search_files,
            commands::repo_read_file,
            // 工作区文件写操作
            commands::repo_fs_create_file,
            commands::repo_fs_create_dir,
            commands::repo_fs_rename,
            commands::repo_fs_copy,
            commands::repo_fs_move,
            commands::repo_fs_import,
            commands::repo_fs_delete,
            commands::repo_read_text_document,
            commands::repo_save_text_document,
            commands::repo_save_text_document_as,
            commands::repo_resolve_import,
            commands::app_quit_confirmed,
            commands::repo_search_content_start,
            commands::repo_search_content_files,
            commands::repo_search_content_matches,
            commands::repo_search_content_issues,
            commands::repo_release_content_search,
            commands::repo_cancel_content_search,
            // 项目脚本解析与并发执行
            commands::repo_discover_scripts,
            commands::repo_run_script,
            commands::repo_stop_script,
            commands::repo_list_running_scripts,
            commands::terminal_create,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
            commands::terminal_list,
            // 自动更新
            update::update_check,
            update::update_install,
            // AI 提交助手
            ai::ai_get_settings,
            ai::ai_save_profile,
            ai::ai_delete_profile,
            ai::ai_select_profile,
            ai::ai_save_rules,
            ai::ai_generate_commit,
            ai::ai_cancel_generation,
            ai::ai_verify_staged,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |app_handle, event| match event {
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                let exit_allowed = app_handle
                    .try_state::<AppState>()
                    .map(|s| s.is_exit_allowed())
                    .unwrap_or(false);
                if code.is_none() && !quitting_for_run.load(Ordering::SeqCst) && !exit_allowed {
                    api.prevent_exit();
                } else if let Some(state) = app_handle.try_state::<AppState>() {
                    state.stop_all_scripts();
                    state.terminal_manager.stop_all();
                }
            }
            tauri::RunEvent::Exit => {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    state.stop_all_scripts();
                    state.terminal_manager.stop_all();
                }
            }
            _ => {}
        });
}
