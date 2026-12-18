//! 跨平台项目脚本并发运行器：支持实时 ANSI 流式日志、进程树彻底回收与退出清理。

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, serde::Deserialize)]
pub struct RunScriptRequest {
    pub script_id: String,
    pub name: String,
    pub cwd: String,
    pub display_command: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ScriptRunSession {
    pub run_id: String,
    /// 登记该脚本时的工作区键（规范化路径）。
    ///
    /// 同一项目可以开多个工作区（worktree），同一个 `pnpm dev` 脚本在两边会得到
    /// **相同的 script id**。只有这个字段能回答「这个进程属于谁」，
    /// 停止与过滤都必须以它为准，不能靠脚本 id 或路径前缀猜。
    pub workspace: String,
    pub workdir: String,
    pub script_id: String,
    pub name: String,
    pub cwd: String,
    pub display_command: String,
    pub status: String,
    pub exit_code: Option<i32>,
    pub started_at: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ScriptOutputEvent {
    pub run_id: String,
    /// 冗余携带，让前端在首次见到未知 run 时也能正确归属到工作区。
    pub workspace: String,
    pub stream: String,
    pub chunk: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ScriptExitEvent {
    pub run_id: String,
    pub workspace: String,
    pub exit_code: Option<i32>,
    pub success: bool,
    pub stopped_by_user: bool,
}

struct RunningProcess {
    pid: u32,
    session: ScriptRunSession,
    stopped_by_user: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct ScriptRunnerManager {
    next_seq: AtomicU64,
    processes: Arc<Mutex<HashMap<String, RunningProcess>>>,
}

pub fn resolve_script_cwd(workdir: &Path, raw_cwd: &str) -> AppResult<std::path::PathBuf> {
    let trimmed = raw_cwd.trim();
    let target = if trimmed.is_empty() || trimmed == "." {
        workdir.to_path_buf()
    } else {
        let rel = Path::new(trimmed);
        for c in rel.components() {
            if matches!(
                c,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            ) {
                return Err(AppError::InvalidPath(
                    "Script working directory must stay within workspace".into(),
                ));
            }
        }
        workdir.join(rel)
    };

    if !target.exists() || !target.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Script working directory does not exist: {}",
            target.to_string_lossy()
        )));
    }

    let canon_workdir = workdir.canonicalize()?;
    let canon_target = target.canonicalize()?;
    if !canon_target.starts_with(&canon_workdir) {
        return Err(AppError::InvalidPath(
            "Script working directory escapes workspace".into(),
        ));
    }

    // 子进程 cwd 不能带 Windows verbatim 前缀，否则 cmd.exe 会把 `\\?\E:\...`
    // 当成 UNC 路径并回退到 Windows 目录，pnpm 等工具会报 lstat 'E'。
    Ok(crate::catalog::strip_verbatim(&canon_target))
}

use crate::process::kill_process_tree;

/// 将读取到的字节安全转换为完整 UTF-8 字符串，保留尾部跨块截断的多字节残片等待下次拼接。
pub(crate) fn decode_utf8_streaming(pending: &mut Vec<u8>, incoming: &[u8]) -> String {
    pending.extend_from_slice(incoming);
    match std::str::from_utf8(pending) {
        Ok(s) => {
            let out = s.to_string();
            pending.clear();
            out
        }
        Err(e) => {
            let valid_up_to = e.valid_up_to();
            let out = std::str::from_utf8(&pending[..valid_up_to])
                .unwrap_or("")
                .to_string();
            if e.error_len().is_some() {
                // 非法字节跳过并用 U+FFFD 兜底，防止永久堵塞
                let mut rest = pending.split_off(valid_up_to);
                let skip = e.error_len().unwrap_or(1).min(rest.len());
                rest.drain(..skip);
                *pending = rest;
                return format!("{out}\u{FFFD}");
            }
            *pending = pending.split_off(valid_up_to);
            out
        }
    }
}

fn spawn_output_reader<R: Read + Send + 'static>(
    app: AppHandle,
    run_id: String,
    workspace: String,
    stream_name: &'static str,
    reader: R,
) {
    spawn_batched_output(app, "script://output", reader, move |chunk| ScriptOutputEvent {
        run_id: run_id.clone(),
        workspace: workspace.clone(),
        stream: stream_name.to_string(),
        chunk,
    });
}

/// Reads `reader` to EOF and pushes its decoded text as micro-batched events
/// (35ms / 16KB, whichever comes first). Shared by the script console and the
/// terminal so neither emits one IPC event per small PTY read.
pub fn spawn_batched_output<R: Read + Send + 'static, E: serde::Serialize + Clone + Send + 'static>(
    app: AppHandle,
    event: &'static str,
    mut reader: R,
    make_event: impl Fn(String) -> E + Send + 'static,
) {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::sync_channel::<String>(64);

    // 读线程：专注阻塞读取管道并做流式 UTF-8 边界解码，遇到背压平滑等待
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut pending = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = decode_utf8_streaming(&mut pending, &buf[..n]);
                    if !chunk.is_empty() && tx.send(chunk).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        if !pending.is_empty() {
            let tail = String::from_utf8_lossy(&pending).to_string();
            if !tail.is_empty() {
                let _ = tx.send(tail);
            }
        }
    });

    // 批发送线程：按 35ms / 16KB 微批合并 IPC 推送，避免构建刷屏时触发前端渲染风暴
    std::thread::spawn(move || batch_stream(rx, |chunk| {
        let _ = app.emit(event, make_event(chunk));
    }));
}

const FLUSH_INTERVAL: Duration = Duration::from_millis(35);
const FLUSH_MAX_BYTES: usize = 16 * 1024;

/// Combines small chunks read within `FLUSH_INTERVAL` into one `emit` call;
/// a batch reaching `FLUSH_MAX_BYTES` is flushed immediately. Flushes the
/// remainder when the channel closes.
fn batch_stream(rx: std::sync::mpsc::Receiver<String>, mut emit: impl FnMut(String)) {
    use std::time::Instant;
    use std::sync::mpsc::RecvTimeoutError;

    let mut batch = String::new();
    let mut last_flush = Instant::now();
    loop {
        let wait = FLUSH_INTERVAL.saturating_sub(last_flush.elapsed());
        match rx.recv_timeout(wait) {
            Ok(part) => {
                batch.push_str(&part);
                if batch.len() >= FLUSH_MAX_BYTES || last_flush.elapsed() >= FLUSH_INTERVAL {
                    emit(std::mem::take(&mut batch));
                    last_flush = Instant::now();
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if !batch.is_empty() {
                    emit(std::mem::take(&mut batch));
                }
                last_flush = Instant::now();
            }
            Err(RecvTimeoutError::Disconnected) => {
                if !batch.is_empty() {
                    emit(batch);
                }
                break;
            }
        }
    }
}

/// 选出要终止的进程，并就地标记为「用户主动停止」。
///
/// 抽成纯函数是为了能在不真正杀进程的前提下测「只命中目标工作区」这条约束。
fn select_targets(
    processes: &HashMap<String, RunningProcess>,
    predicate: impl Fn(&RunningProcess) -> bool,
) -> Vec<u32> {
    processes
        .values()
        .filter(|entry| predicate(entry))
        .map(|entry| {
            entry.stopped_by_user.store(true, Ordering::SeqCst);
            entry.pid
        })
        .collect()
}

impl ScriptRunnerManager {
    pub fn list_running(&self) -> Vec<ScriptRunSession> {
        let Ok(guard) = self.processes.lock() else {
            return Vec::new();
        };
        let mut list: Vec<ScriptRunSession> = guard.values().map(|p| p.session.clone()).collect();
        list.sort_by_key(|s| s.started_at);
        list
    }

    pub fn start_script(
        &self,
        app: AppHandle,
        workspace: &str,
        workdir: &Path,
        req: RunScriptRequest,
    ) -> AppResult<ScriptRunSession> {
        if req.display_command.trim().is_empty() {
            return Err(AppError::State("脚本命令为空".into()));
        }

        let target_cwd = resolve_script_cwd(workdir, &req.cwd)?;
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed) + 1;
        let run_id = format!("run-{seq}");
        let started_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);

        let mut cmd = build_shell_command(&req.display_command, &target_cwd);
        let mut child = cmd
            .spawn()
            .map_err(|e| AppError::State(format!("启动脚本失败: {e}")))?;

        let pid = child.id();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let workdir_str = workdir.to_string_lossy().replace('\\', "/");
        let workspace_key = crate::catalog::normalize_path(workspace);
        let session = ScriptRunSession {
            run_id: run_id.clone(),
            workspace: workspace_key.clone(),
            workdir: workdir_str,
            script_id: req.script_id,
            name: req.name,
            cwd: req.cwd,
            display_command: req.display_command,
            status: "running".to_string(),
            exit_code: None,
            started_at,
        };

        let stopped_flag = Arc::new(AtomicBool::new(false));
        {
            let mut guard = self
                .processes
                .lock()
                .map_err(|_| AppError::State("script runner lock poisoned".into()))?;
            guard.insert(
                run_id.clone(),
                RunningProcess {
                    pid,
                    session: session.clone(),
                    stopped_by_user: stopped_flag.clone(),
                },
            );
        }

        if let Some(out) = stdout {
            spawn_output_reader(app.clone(), run_id.clone(), workspace_key.clone(), "stdout", out);
        }
        if let Some(err) = stderr {
            spawn_output_reader(app.clone(), run_id.clone(), workspace_key.clone(), "stderr", err);
        }

        let map_arc = self.processes.clone();
        let wait_run_id = run_id.clone();
        let wait_workspace = workspace_key.clone();
        std::thread::spawn(move || {
            let status = child.wait().ok();
            let exit_code = status.and_then(|s| s.code());
            let stopped_by_user = stopped_flag.load(Ordering::SeqCst);
            let success = !stopped_by_user && status.is_some_and(|s| s.success());

            if let Ok(mut guard) = map_arc.lock() {
                guard.remove(&wait_run_id);
            }

            let _ = app.emit(
                "script://exit",
                ScriptExitEvent {
                    run_id: wait_run_id,
                    workspace: wait_workspace,
                    exit_code,
                    success,
                    stopped_by_user,
                },
            );
        });

        Ok(session)
    }

    pub fn stop_script(&self, run_id: &str) -> AppResult<()> {
        let pid_opt = {
            let Ok(guard) = self.processes.lock() else {
                return Ok(());
            };
            if let Some(entry) = guard.get(run_id) {
                entry.stopped_by_user.store(true, Ordering::SeqCst);
                Some(entry.pid)
            } else {
                None
            }
        };

        if let Some(pid) = pid_opt {
            kill_process_tree(pid);
        }
        Ok(())
    }

    /// 停止某个工作区名下的脚本，返回被终止的进程数。
    ///
    /// 只按 session.workspace **精确相等**匹配：同一项目的不同 worktree 共用
    /// 同一套脚本 id，任何「像前缀/像子路径」的模糊比较都会误伤其它工作区。
    pub fn stop_for_workdir(&self, workspace: &str) -> usize {
        let key = crate::catalog::normalize_path(workspace);
        let pids = {
            let Ok(guard) = self.processes.lock() else {
                return 0;
            };
            select_targets(&guard, |entry| entry.session.workspace == key)
        };
        for pid in &pids {
            kill_process_tree(*pid);
        }
        pids.len()
    }

    /// 某个工作区当前在跑的会话（供 UI 对账，避免跨工作区看到别人的运行实例）。
    pub fn list_running_for(&self, workspace: &str) -> Vec<ScriptRunSession> {
        let key = crate::catalog::normalize_path(workspace);
        let Ok(guard) = self.processes.lock() else {
            return Vec::new();
        };
        let mut list: Vec<ScriptRunSession> = guard
            .values()
            .filter(|entry| entry.session.workspace == key)
            .map(|entry| entry.session.clone())
            .collect();
        list.sort_by_key(|session| session.started_at);
        list
    }

    pub fn stop_all(&self) {
        let pids: Vec<u32> = {
            let Ok(guard) = self.processes.lock() else {
                return;
            };
            guard
                .values()
                .map(|p| {
                    p.stopped_by_user.store(true, Ordering::SeqCst);
                    p.pid
                })
                .collect()
        };
        for pid in pids {
            kill_process_tree(pid);
        }
    }
}

pub fn build_shell_command(command_line: &str, cwd: &Path) -> Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;

        let mut cmd = Command::new("cmd.exe");
        cmd.args(["/C", command_line])
            .current_dir(cwd)
            .env("FORCE_COLOR", "1")
            .env("CLICOLOR_FORCE", "1")
            .env("PYTHONUNBUFFERED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
        cmd
    }
    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::process::CommandExt;
        let mut cmd = Command::new("sh");
        cmd.args(["-lc", command_line])
            .current_dir(cwd)
            .env("FORCE_COLOR", "1")
            .env("CLICOLOR_FORCE", "1")
            .env("PYTHONUNBUFFERED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0);
        cmd
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    #[test]
    fn batch_stream_merges_small_chunks_within_the_flush_interval() {
        let (tx, rx) = std::sync::mpsc::sync_channel::<String>(64);
        let emitted = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = Arc::clone(&emitted);
        let worker = std::thread::spawn(move || {
            batch_stream(rx, |chunk| sink.lock().unwrap().push(chunk));
        });
        // Three quick reads inside one interval become a single event.
        for part in ["a", "b", "c"] {
            tx.send(part.to_string()).unwrap();
        }
        std::thread::sleep(Duration::from_millis(80));
        // A later read after the interval is its own event, and a large chunk is
        // flushed immediately without waiting for the timer and without merging
        // with the preceding small read.
        tx.send("d".to_string()).unwrap();
        std::thread::sleep(Duration::from_millis(80));
        tx.send("x".repeat(FLUSH_MAX_BYTES)).unwrap();
        drop(tx);
        worker.join().unwrap();
        let batches = emitted.lock().unwrap().clone();
        assert_eq!(batches.len(), 3, "{batches:?}");
        assert_eq!(batches[0], "abc");
        assert_eq!(batches[1], "d");
        assert_eq!(batches[2].len(), FLUSH_MAX_BYTES);
    }

    fn entry(run_id: &str, workspace: &str, pid: u32) -> (String, RunningProcess) {
        (
            run_id.to_string(),
            RunningProcess {
                pid,
                session: ScriptRunSession {
                    run_id: run_id.to_string(),
                    workspace: workspace.to_string(),
                    workdir: workspace.to_string(),
                    script_id: "pnpm:.::package.json:dev".into(),
                    name: "dev".into(),
                    cwd: ".".into(),
                    display_command: "pnpm dev".into(),
                    status: "running".into(),
                    exit_code: None,
                    started_at: 0,
                },
                stopped_by_user: Arc::new(AtomicBool::new(false)),
            },
        )
    }

    /// 同一项目的两个 worktree 共用同一个脚本 id，停止其一绝不能命中另一个。
    #[test]
    fn stopping_one_workspace_never_targets_another() {
        let processes: HashMap<String, RunningProcess> = [
            entry("run-1", "e:/proj", 101),
            entry("run-2", "e:/proj-feature", 102),
        ]
        .into_iter()
        .collect();

        let targets = select_targets(&processes, |item| item.session.workspace == "e:/proj");
        assert_eq!(targets, vec![101]);
        // 另一个工作区的进程必须仍未被标记为「用户停止」。
        assert!(
            !processes["run-2"]
                .stopped_by_user
                .load(Ordering::SeqCst)
        );
    }

    /// 相同的 script_id 不代表同一个运行实例：停止只能按 run_id 精确命中。
    #[test]
    fn stopping_by_run_id_is_exact() {
        let processes: HashMap<String, RunningProcess> = [
            entry("run-1", "e:/proj", 201),
            entry("run-2", "e:/proj-feature", 202),
        ]
        .into_iter()
        .collect();

        let targets = select_targets(&processes, |item| item.session.run_id == "run-2");
        assert_eq!(targets, vec![202]);
    }

    /// 路径写法不同但指向同一工作区时，规范化后应命中同一条记录。
    #[test]
    fn workspace_keys_are_normalized_before_comparison() {
        let processes: HashMap<String, RunningProcess> =
            [entry("run-1", &crate::catalog::normalize_path("E:\\Proj\\"), 301)]
                .into_iter()
                .collect();

        let key = crate::catalog::normalize_path("e:/Proj");
        let targets = select_targets(&processes, |item| item.session.workspace == key);
        assert_eq!(targets, vec![301]);
    }

    #[test]
    fn workspace_key_case_follows_the_platform() {
        let upper = crate::catalog::normalize_path("/workspace/Proj");
        let lower = crate::catalog::normalize_path("/workspace/proj");
        #[cfg(windows)]
        assert_eq!(upper, lower);
        #[cfg(not(windows))]
        assert_ne!(upper, lower);
    }

    /// 会话必须能回答「属于哪个工作区」。
    #[test]
    fn sessions_carry_their_workspace() {
        let (_id, item) = entry("run-9", "e:/repo", 401);
        assert_eq!(item.session.workspace, "e:/repo");
        assert_eq!(item.session.script_id, "pnpm:.::package.json:dev");
    }
}
