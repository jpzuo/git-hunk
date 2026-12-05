//! Bounded Git process execution, including descendant processes and pipe drains.

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, AtomicU64, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};

use crate::error::{AppError, AppResult};
use crate::model::SyncResult;

const MAX_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
type Processes = std::collections::HashMap<u32, (std::path::PathBuf, Arc<AtomicBool>)>;
static RUNNING: OnceLock<Mutex<Processes>> = OnceLock::new();

#[derive(Clone)]
struct OperationContext {
    generation: Arc<AtomicU64>,
    expected: u64,
}
thread_local! {
    static OPERATION: std::cell::RefCell<Option<OperationContext>> = const { std::cell::RefCell::new(None) };
}
pub(crate) struct OperationGuard(Option<OperationContext>);
impl Drop for OperationGuard {
    fn drop(&mut self) {
        OPERATION.with(|context| {
            *context.borrow_mut() = self.0.take();
        });
    }
}

pub(crate) fn begin_operation(
    generation: Arc<AtomicU64>,
    expected: u64,
) -> AppResult<OperationGuard> {
    if generation.load(Ordering::SeqCst) != expected {
        return Err(cancelled_error());
    }
    Ok(OperationGuard(OPERATION.with(|context| {
        context.replace(Some(OperationContext {
            generation,
            expected,
        }))
    })))
}

fn cancelled_error() -> AppError {
    AppError::State("Git 操作已取消；请检查当前仓库状态，已完成的步骤会保留".into())
}

struct Registration(u32);
impl Drop for Registration {
    fn drop(&mut self) {
        if let Some(processes) = RUNNING.get() {
            if let Ok(mut processes) = processes.lock() {
                processes.remove(&self.0);
            }
        }
    }
}

pub(crate) fn cancel_git(workdir: &Path) -> usize {
    let path = workdir
        .canonicalize()
        .unwrap_or_else(|_| workdir.to_path_buf());
    let Some(processes) = RUNNING.get() else {
        return 0;
    };
    let targets: Vec<_> = processes
        .lock()
        .map(|processes| {
            processes
                .iter()
                .filter(|(_, (root, _))| root == &path)
                .map(|(pid, (_, cancelled))| (*pid, cancelled.clone()))
                .collect()
        })
        .unwrap_or_default();
    // The owner kills the tree before reaping the parent, so taskkill can still
    // discover descendants on Windows.
    for (_, cancelled) in &targets {
        cancelled.store(true, Ordering::SeqCst);
    }
    targets.len()
}

pub(crate) fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(0x08000000)
            .output();
    }
    #[cfg(unix)]
    {
        let group = format!("-{pid}");
        // Git, its hooks and credential helpers share this dedicated process group.
        let _ = Command::new("kill").args(["-TERM", "--", &group]).output();
        std::thread::sleep(Duration::from_millis(100));
        let _ = Command::new("kill").args(["-KILL", "--", &group]).output();
    }
}

fn drain(mut reader: impl Read + Send + 'static) -> mpsc::Receiver<Vec<u8>> {
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut output = Vec::new();
        let mut chunk = [0; 8192];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let keep = n.min(MAX_OUTPUT_BYTES.saturating_sub(output.len()));
                    output.extend_from_slice(&chunk[..keep]);
                }
            }
        }
        let _ = tx.send(output);
    });
    rx
}

pub(crate) fn run_git(workdir: &Path, args: &[&str], timeout: Duration) -> AppResult<SyncResult> {
    let result = run_git_allow_failure(workdir, args, timeout)?;
    if !result.success {
        let detail = if result.stderr.trim().is_empty() {
            result.stdout.trim()
        } else {
            result.stderr.trim()
        };
        return Err(AppError::State(format!(
            "git {} 失败: {detail}",
            args.first().unwrap_or(&"command")
        )));
    }
    Ok(result)
}

/// Preserve porcelain output for callers that distinguish rejected remote updates.
pub(crate) fn run_git_allow_failure(
    workdir: &Path,
    args: &[&str],
    timeout: Duration,
) -> AppResult<SyncResult> {
    let operation = OPERATION.with(|context| context.borrow().clone());
    let operation_cancelled = || {
        operation
            .as_ref()
            .is_some_and(|context| context.generation.load(Ordering::SeqCst) != context.expected)
    };
    if operation_cancelled() {
        return Err(cancelled_error());
    }
    let mut command = Command::new("git");
    command
        .current_dir(workdir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000 | 0x00000200);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }

    let mut child = command.spawn()?;
    let pid = child.id();
    let cancelled = Arc::new(AtomicBool::new(false));
    RUNNING
        .get_or_init(|| Mutex::new(Default::default()))
        .lock()
        .map_err(|_| AppError::State("Git process registry poisoned".into()))?
        .insert(
            pid,
            (
                workdir
                    .canonicalize()
                    .unwrap_or_else(|_| workdir.to_path_buf()),
                cancelled.clone(),
            ),
        );
    let _registration = Registration(pid);
    let stdout = drain(child.stdout.take().expect("piped stdout"));
    let stderr = drain(child.stderr.take().expect("piped stderr"));
    let deadline = Instant::now() + timeout;
    let mut status = None;
    let mut out = None;
    let mut err = None;
    loop {
        if cancelled.load(Ordering::SeqCst) || operation_cancelled() {
            kill_process_tree(pid);
            let _ = child.kill();
            let _ = child.wait();
            return Err(cancelled_error());
        }
        if status.is_none() {
            status = child.try_wait()?;
        }
        if out.is_none() {
            out = stdout.try_recv().ok();
        }
        if err.is_none() {
            err = stderr.try_recv().ok();
        }
        if status.is_some() && out.is_some() && err.is_some() {
            break;
        }
        if Instant::now() >= deadline {
            kill_process_tree(pid);
            let _ = child.kill();
            let _ = child.wait();
            // Never join a pipe reader: an inherited handle must not extend the deadline.
            return Err(AppError::State(format!(
                "git {} 执行超时（{} 秒）",
                args.first().unwrap_or(&"command"),
                timeout.as_secs()
            )));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let stdout = String::from_utf8_lossy(&out.unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&err.unwrap_or_default()).into_owned();
    Ok(SyncResult {
        success: status.expect("completed process").success(),
        stdout,
        stderr,
    })
}
