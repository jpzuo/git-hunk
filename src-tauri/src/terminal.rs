//! Interactive pseudo-terminal sessions owned by the application.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};
use crate::process::kill_process_tree;

#[derive(Debug, Clone, serde::Serialize)]
pub struct TerminalSession {
    pub terminal_id: String,
    pub workspace: String,
    pub cwd: String,
    pub title: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TerminalOutputEvent {
    pub terminal_id: String,
    pub workspace: String,
    pub data: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TerminalExitEvent {
    pub terminal_id: String,
    pub workspace: String,
    pub exit_code: Option<u32>,
}

struct RunningTerminal {
    session: TerminalSession,
    pid: u32,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
}

#[derive(Default)]
pub struct TerminalManager {
    next_seq: AtomicU64,
    sessions: Arc<Mutex<HashMap<String, RunningTerminal>>>,
}

fn shell_command(cwd: &Path) -> CommandBuilder {
    #[cfg(windows)]
    let mut command = {
        let shell = if which::which("pwsh.exe").is_ok() {
            "pwsh.exe"
        } else {
            "powershell.exe"
        };
        CommandBuilder::new(shell)
    };
    #[cfg(windows)]
    command.args([
        "-NoLogo",
        "-NoExit",
        "-Command",
        "function prompt { $leaf = Split-Path -Leaf (Get-Location).ProviderPath; \"PS $leaf> \" }",
    ]);

    #[cfg(not(windows))]
    let mut command = {
        let shell = std::env::var_os("SHELL")
            .filter(|value| Path::new(value).is_file())
            .unwrap_or_else(|| "sh".into());
        let mut builder = CommandBuilder::new(shell);
        builder.arg("-l");
        builder
    };

    command.cwd(cwd);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command
}

impl TerminalManager {
    pub fn create(
        &self,
        app: AppHandle,
        workspace: &str,
        cwd: &Path,
        cols: u16,
        rows: u16,
    ) -> AppResult<TerminalSession> {
        if !cwd.is_dir() {
            return Err(AppError::InvalidPath(
                "Terminal working directory does not exist".into(),
            ));
        }
        // canonicalize 在 Windows 上会返回 `\\?\E:\...`，作为 Shell 的 cwd 会让
        // cmd.exe 把它当成 UNC 路径，pnpm 等工具随后报 `EISDIR: lstat 'E'`。
        let cwd = crate::catalog::strip_verbatim(&cwd.canonicalize()?);
        let pty = native_pty_system();
        let pair = pty
            .openpty(PtySize {
                rows: rows.max(2),
                cols: cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| AppError::State(format!("无法创建终端: {error}")))?;
        let child = pair
            .slave
            .spawn_command(shell_command(&cwd))
            .map_err(|error| AppError::State(format!("无法启动 Shell: {error}")))?;
        drop(pair.slave);

        let id = self.next_seq.fetch_add(1, Ordering::Relaxed) + 1;
        let terminal_id = format!("terminal-{id}");
        let workspace_key = crate::catalog::normalize_path(workspace);
        let session = TerminalSession {
            terminal_id: terminal_id.clone(),
            workspace: workspace_key.clone(),
            cwd: cwd.to_string_lossy().replace('\\', "/"),
            title: format!("终端 {id}"),
        };
        let pid = child.process_id().unwrap_or_default();
        let writer =
            Arc::new(Mutex::new(pair.master.take_writer().map_err(|error| {
                AppError::State(format!("无法连接终端输入: {error}"))
            })?));
        let master: Arc<Mutex<Box<dyn MasterPty + Send>>> = Arc::new(Mutex::new(pair.master));
        let reader = master
            .lock()
            .map_err(|_| AppError::State("Terminal lock poisoned".into()))?
            .try_clone_reader()
            .map_err(|error| AppError::State(format!("无法连接终端输出: {error}")))?;

        self.sessions
            .lock()
            .map_err(|_| AppError::State("Terminal manager lock poisoned".into()))?
            .insert(
                terminal_id.clone(),
                RunningTerminal {
                    session: session.clone(),
                    pid,
                    writer,
                    master,
                },
            );

        let read_id = terminal_id.clone();
        let read_workspace = workspace_key.clone();
        let read_app = app.clone();
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut buffer = [0u8; 8192];
            let mut pending = Vec::new();
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let data =
                            crate::script_runner::decode_utf8_streaming(&mut pending, &buffer[..n]);
                        if !data.is_empty() {
                            let _ = read_app.emit(
                                "terminal://output",
                                TerminalOutputEvent {
                                    terminal_id: read_id.clone(),
                                    workspace: read_workspace.clone(),
                                    data,
                                },
                            );
                        }
                    }
                }
            }
            if !pending.is_empty() {
                let data = String::from_utf8_lossy(&pending).into_owned();
                let _ = read_app.emit(
                    "terminal://output",
                    TerminalOutputEvent {
                        terminal_id: read_id,
                        workspace: read_workspace,
                        data,
                    },
                );
            }
        });

        let map = self.sessions.clone();
        let exit_id = terminal_id.clone();
        let exit_workspace = workspace_key;
        std::thread::spawn(move || {
            let mut child = child;
            let exit_code = child.wait().ok().map(|status| status.exit_code());
            if let Ok(mut sessions) = map.lock() {
                sessions.remove(&exit_id);
            }
            let _ = app.emit(
                "terminal://exit",
                TerminalExitEvent {
                    terminal_id: exit_id,
                    workspace: exit_workspace,
                    exit_code,
                },
            );
        });

        Ok(session)
    }

    pub fn write(&self, terminal_id: &str, data: &str) -> AppResult<()> {
        let writer = {
            let sessions = self
                .sessions
                .lock()
                .map_err(|_| AppError::State("Terminal manager lock poisoned".into()))?;
            sessions
                .get(terminal_id)
                .map(|session| session.writer.clone())
        }
        .ok_or_else(|| AppError::State("终端会话已关闭".into()))?;
        let mut writer = writer
            .lock()
            .map_err(|_| AppError::State("Terminal writer lock poisoned".into()))?;
        writer.write_all(data.as_bytes())?;
        writer.flush()?;
        Ok(())
    }

    pub fn resize(&self, terminal_id: &str, cols: u16, rows: u16) -> AppResult<()> {
        let master = {
            let sessions = self
                .sessions
                .lock()
                .map_err(|_| AppError::State("Terminal manager lock poisoned".into()))?;
            sessions
                .get(terminal_id)
                .map(|session| session.master.clone())
        }
        .ok_or_else(|| AppError::State("终端会话已关闭".into()))?;
        master
            .lock()
            .map_err(|_| AppError::State("Terminal master lock poisoned".into()))?
            .resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| AppError::State(format!("调整终端大小失败: {error}")))?;
        Ok(())
    }

    pub fn close(&self, terminal_id: &str) {
        let pid = self
            .sessions
            .lock()
            .ok()
            .and_then(|sessions| sessions.get(terminal_id).map(|session| session.pid));
        if let Some(pid) = pid.filter(|pid| *pid != 0) {
            kill_process_tree(pid);
        }
    }

    pub fn stop_all(&self) {
        let pids: Vec<u32> = self
            .sessions
            .lock()
            .map(|sessions| {
                sessions
                    .values()
                    .map(|s| s.pid)
                    .filter(|pid| *pid != 0)
                    .collect()
            })
            .unwrap_or_default();
        for pid in pids {
            kill_process_tree(pid);
        }
    }

    pub fn list_for_workspace(&self, workspace: &str) -> Vec<TerminalSession> {
        let workspace = crate::catalog::normalize_path(workspace);
        self.sessions
            .lock()
            .map(|sessions| {
                sessions
                    .values()
                    .filter(|session| session.session.workspace == workspace)
                    .map(|session| session.session.clone())
                    .collect()
            })
            .unwrap_or_default()
    }
}
