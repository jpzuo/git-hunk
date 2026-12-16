//! Native filesystem signals, debounced per workspace, with fingerprint fallback.

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant, SystemTime};

use git2::{Repository, StatusOptions};
use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;

/// 状态变更事件名，前端据此刷新。
pub const EVENT_REPO_CHANGED: &str = "repo://changed";

const DEBOUNCE: Duration = Duration::from_millis(350);
const MAX_DELAY: Duration = Duration::from_secs(1);

struct WorkspaceWatch {
    repo: Repository,
    root: PathBuf,
    git: PathBuf,
    common: PathBuf,
    last_fp: u64,
    checked: Instant,
    /// 索引中的工作区相对路径（`/` 分隔），避免每个事件都重新解析 index。
    tracked: HashSet<String>,
    /// 未跟踪路径的忽略判定缓存，索引或指纹变化时清空。
    ignored: HashMap<PathBuf, bool>,
}
impl WorkspaceWatch {
    fn open(path: &str) -> Option<Self> {
        let repo = Repository::open(path).ok()?;
        let root = repo.workdir()?.canonicalize().ok()?;
        let git = repo.path().canonicalize().ok()?;
        let common = repo.commondir().canonicalize().ok()?;
        let last_fp = fingerprint(&repo);
        let tracked = Self::collect_tracked(&repo);
        Some(Self {
            repo,
            root,
            git,
            common,
            last_fp,
            checked: Instant::now(),
            tracked,
            ignored: HashMap::new(),
        })
    }
    fn collect_tracked(repo: &Repository) -> HashSet<String> {
        let mut tracked = HashSet::new();
        if let Ok(index) = repo.index() {
            for entry in index.iter() {
                tracked.insert(String::from_utf8_lossy(&entry.path).replace('\\', "/"));
            }
        }
        tracked
    }
    /// 重新读取索引并清空忽略缓存；stage/checkout 等改变索引后调用。
    fn refresh_index(&mut self) {
        self.tracked = Self::collect_tracked(&self.repo);
        self.ignored.clear();
    }
    fn relevant(&mut self, path: &Path) -> bool {
        for git in [&self.git, &self.common] {
            if let Ok(relative) = path.strip_prefix(git) {
                let first = relative
                    .components()
                    .next()
                    .map(|p| p.as_os_str().to_string_lossy());
                return !matches!(first.as_deref(), Some("objects" | "logs"))
                    && !path
                        .file_name()
                        .is_some_and(|name| name.to_string_lossy().ends_with(".lock"));
            }
        }
        let Ok(relative) = path.strip_prefix(&self.root) else {
            return false;
        };
        if relative
            .file_name()
            .is_some_and(|name| name == ".gitignore" || name == ".git")
        {
            return true;
        }
        // Tracked files remain relevant even after an ignore rule starts matching them.
        let key = relative.to_string_lossy().replace('\\', "/");
        if self.tracked.contains(&key) {
            return true;
        }
        if let Some(&ignored) = self.ignored.get(relative) {
            return !ignored;
        }
        let ignored = self.repo.status_should_ignore(relative).unwrap_or(false);
        self.ignored.insert(relative.to_path_buf(), ignored);
        !ignored
    }
}

#[derive(Clone)]
struct Pending {
    first: Instant,
    last: Instant,
}
impl Pending {
    fn due(&self, now: Instant) -> bool {
        now.duration_since(self.last) >= DEBOUNCE || now.duration_since(self.first) >= MAX_DELAY
    }
}
fn interval(healthy: bool, visible: bool) -> Duration {
    Duration::from_millis(match (healthy, visible) {
        (true, true) => 30_000,
        (true, false) => 120_000,
        (false, true) => 1500,
        (false, false) => 10_000,
    })
}
fn roots(workspaces: &HashMap<String, WorkspaceWatch>) -> HashSet<PathBuf> {
    let all: HashSet<_> = workspaces
        .values()
        .flat_map(|w| [w.root.clone(), w.git.clone(), w.common.clone()])
        .collect();
    all.iter()
        .filter(|root| {
            !all.iter()
                .any(|parent| parent != *root && root.starts_with(parent))
        })
        .cloned()
        .collect()
}
fn create_watcher(
    tx: mpsc::SyncSender<notify::Result<Event>>,
    overflow: Arc<AtomicBool>,
) -> notify::Result<RecommendedWatcher> {
    notify::recommended_watcher(move |event| {
        if tx.try_send(event).is_err() {
            overflow.store(true, Ordering::Relaxed);
        }
    })
}

/// 启动后台监听线程。重复调用是安全的（由 `running` 标志保证只起一个）。
pub fn start(app: AppHandle, running: Arc<AtomicBool>) {
    if running.swap(true, Ordering::SeqCst) {
        return;
    }

    std::thread::spawn(move || {
        let (tx, rx) = mpsc::sync_channel(2048);
        let overflow = Arc::new(AtomicBool::new(false));
        let mut watcher = create_watcher(tx.clone(), overflow.clone()).ok();
        let mut registered = HashSet::new();
        let mut workspaces: HashMap<String, WorkspaceWatch> = HashMap::new();
        let mut pending: HashMap<String, Pending> = HashMap::new();
        let mut retry = Instant::now();
        let mut visible_before = true;
        let mut emitted: HashMap<String, Instant> = HashMap::new();
        loop {
            let event = rx.recv_timeout(Duration::from_millis(100));
            let Some(state) = app.try_state::<AppState>() else {
                continue;
            };
            let now = Instant::now();
            let visible = state.visibility.is_visible();
            let resumed = visible && !visible_before;
            visible_before = visible;
            let open_paths = state.get_open_paths();
            workspaces.retain(|path, _| open_paths.contains(path));
            pending.retain(|path, _| open_paths.contains(path));
            emitted.retain(|path, _| open_paths.contains(path));
            for path in open_paths {
                if !workspaces.contains_key(&path) {
                    if let Some(watch) = WorkspaceWatch::open(&path) {
                        workspaces.insert(path, watch);
                    }
                }
            }
            let desired = roots(&workspaces);
            if watcher.is_none() && now.duration_since(retry) >= Duration::from_secs(30) {
                watcher = create_watcher(tx.clone(), overflow.clone()).ok();
                retry = now;
            }
            let mut failed = overflow.swap(false, Ordering::Relaxed);
            if let Some(watcher) = watcher.as_mut() {
                for root in registered.difference(&desired) {
                    let _ = watcher.unwatch(root);
                }
                registered.retain(|root| desired.contains(root));
                for root in desired.difference(&registered) {
                    if watcher.watch(root, RecursiveMode::Recursive).is_err() {
                        failed = true;
                        break;
                    }
                }
                if !failed {
                    registered = desired;
                }
            }
            // A continuous event producer must not starve debounce deadlines.
            let events = event.ok().into_iter().chain(rx.try_iter().take(2048));
            for event in events {
                match event {
                    Ok(event) if !matches!(event.kind, EventKind::Access(_)) => {
                        if event.need_rescan() {
                            failed = true;
                        }
                        for (path, workspace) in &mut workspaces {
                            if event.paths.iter().any(|path| workspace.relevant(path)) {
                                pending
                                    .entry(path.clone())
                                    .and_modify(|p| p.last = now)
                                    .or_insert(Pending {
                                        first: now,
                                        last: now,
                                    });
                            }
                        }
                    }
                    Err(_) => failed = true,
                    _ => {}
                }
            }
            if failed {
                watcher = None;
                registered.clear();
                retry = now;
            }
            for (path, workspace) in &mut workspaces {
                if failed
                    || resumed
                    || now.duration_since(workspace.checked) >= interval(watcher.is_some(), visible)
                {
                    let fp = fingerprint(&workspace.repo);
                    workspace.checked = now;
                    if failed || resumed || fp != workspace.last_fp {
                        // 指纹变化意味着 index 或忽略规则可能已改变，重建索引与缓存。
                        workspace.refresh_index();
                        pending.entry(path.clone()).or_insert(Pending {
                            first: now - MAX_DELAY,
                            last: now - DEBOUNCE,
                        });
                    }
                    workspace.last_fp = fp;
                }
                if pending.get(path).is_some_and(|p| p.due(now))
                    && emitted
                        .get(path)
                        .is_none_or(|last| now.duration_since(*last) >= MAX_DELAY)
                {
                    let _ = app.emit(EVENT_REPO_CHANGED, path);
                    pending.remove(path);
                    emitted.insert(path.clone(), now);
                }
            }
        }
    });
}

/// 状态指纹：任何会影响 Source Control 面板的变化都会改变它。
pub(crate) fn fingerprint(repo: &Repository) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    // Fallback must also notice configuration and ignore-rule edits.
    for root in [repo.path(), repo.commondir()] {
        for name in [
            "HEAD",
            "index",
            "config",
            "config.worktree",
            "packed-refs",
            "shallow",
            "info/exclude",
        ] {
            let path = root.join(name);
            path.hash(&mut hasher);
            if let Ok(meta) = path.metadata() {
                meta.len().hash(&mut hasher);
                meta.modified().ok().hash(&mut hasher);
            }
        }
    }

    // index 文件修改时间：stage / unstage 必然改变它
    if let Some(idx) = repo.path().join("index").metadata().ok() {
        if let Ok(modified) = idx.modified() {
            if let Ok(d) = modified.duration_since(SystemTime::UNIX_EPOCH) {
                d.as_nanos().hash(&mut hasher);
            }
        }
    }

    // HEAD 指向：commit / amend / checkout 会改变它
    if let Ok(head) = repo.head() {
        head.name().unwrap_or("").hash(&mut hasher);
        head.target().map(|o| o.to_string()).hash(&mut hasher);
    }

    // 工作区状态位与路径：新增/修改/删除文件会改变它
    let mut opts = StatusOptions::new();
    opts.include_untracked(true)
        .recurse_untracked_dirs(true)
        .exclude_submodules(true);

    if let Ok(statuses) = repo.statuses(Some(&mut opts)) {
        for entry in statuses.iter() {
            entry.status().bits().hash(&mut hasher);
            entry.path().unwrap_or("").hash(&mut hasher);
            if let (Some(root), Some(path)) = (repo.workdir(), entry.path()) {
                if let Ok(meta) = root.join(path).symlink_metadata() {
                    meta.len().hash(&mut hasher);
                    meta.modified()
                        .ok()
                        .and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
                        .hash(&mut hasher);
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::MetadataExt;
                        meta.ctime().hash(&mut hasher);
                        meta.ctime_nsec().hash(&mut hasher);
                    }
                }
            }
        }
    }

    if let Ok(refs) = repo.references() {
        for reference in refs.flatten() {
            reference.name().hash(&mut hasher);
            reference.target().hash(&mut hasher);
            reference.symbolic_target().hash(&mut hasher);
        }
    }
    format!("{:?}", repo.state()).hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_git_noise_but_preserves_tracked_ignored_files_and_rule_changes() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        std::fs::write(dir.path().join("tracked.log"), "tracked").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("tracked.log")).unwrap();
        index.write().unwrap();
        std::fs::write(dir.path().join(".gitignore"), "*.log\nignored/\n").unwrap();
        let mut watch = WorkspaceWatch::open(dir.path().to_str().unwrap()).unwrap();
        assert!(watch.relevant(&watch.root.join("tracked.log")));
        assert!(!watch.relevant(&watch.root.join("untracked.log")));
        assert!(!watch.relevant(&watch.root.join("ignored/file")));
        assert!(watch.relevant(&watch.root.join(".gitignore")));
        for path in [
            "HEAD",
            "index",
            "refs/heads/main",
            "packed-refs",
            "config",
            "shallow",
            "info/exclude",
        ] {
            assert!(watch.relevant(&watch.git.join(path)), "{path}");
        }
        for path in ["objects/aa/blob", "logs/HEAD", "index.lock"] {
            assert!(!watch.relevant(&watch.git.join(path)), "{path}");
        }
        let before = fingerprint(&repo);
        std::fs::write(repo.path().join("info/exclude"), "other/").unwrap();
        assert_ne!(before, fingerprint(&repo));
    }
    #[test]
    fn debounce_has_a_deadline_and_fallback_intervals_match_visibility() {
        let now = Instant::now();
        let mut pending = Pending {
            first: now,
            last: now,
        };
        assert!(!pending.due(now + Duration::from_millis(349)));
        assert!(pending.due(now + DEBOUNCE));
        pending.last = now + Duration::from_millis(999);
        assert!(pending.due(now + MAX_DELAY));
        assert_eq!(interval(true, true).as_secs(), 30);
        assert_eq!(interval(true, false).as_secs(), 120);
        assert_eq!(interval(false, true).as_millis(), 1500);
        assert_eq!(interval(false, false).as_secs(), 10);
    }
    #[test]
    fn native_events_cover_atomic_save_rename_delete_and_git_refs() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let (tx, rx) = mpsc::sync_channel(128);
        let overflow = Arc::new(AtomicBool::new(false));
        let mut watcher = create_watcher(tx, overflow.clone()).unwrap();
        let root = dir.path().canonicalize().unwrap();
        watcher.watch(&root, RecursiveMode::Recursive).unwrap();
        let temp = root.join("temporary");
        let final_path = root.join("final.txt");
        std::fs::write(&temp, "first").unwrap();
        std::fs::rename(&temp, &final_path).unwrap();
        std::fs::remove_file(&final_path).unwrap();
        let refs = repo.path().join("refs/heads");
        std::fs::create_dir_all(&refs).unwrap();
        std::fs::write(
            refs.join("test"),
            "0000000000000000000000000000000000000000\n",
        )
        .unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut file = false;
        let mut reference = false;
        while Instant::now() < deadline && !(file && reference) {
            if let Ok(Ok(event)) = rx.recv_timeout(Duration::from_millis(100)) {
                file |= event.paths.iter().any(|p| p.ends_with("final.txt"));
                reference |= event.paths.iter().any(|p| p.ends_with("refs/heads/test"));
            }
        }
        assert!(file && reference);
        assert!(!overflow.load(Ordering::Relaxed));
        watcher.unwatch(&root).unwrap();
    }
    #[test]
    fn linked_worktree_roots_are_deduplicated_and_shared_refs_reach_both() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("main");
        let repo = Repository::init(&main).unwrap();
        let tree = repo
            .find_tree(repo.treebuilder(None).unwrap().write().unwrap())
            .unwrap();
        let sig = git2::Signature::now("a", "a@example.com").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "root", &tree, &[])
            .unwrap();
        repo.worktree("linked", &dir.path().join("linked"), None)
            .unwrap();
        let mut workspaces = HashMap::new();
        workspaces.insert(
            "main".into(),
            WorkspaceWatch::open(main.to_str().unwrap()).unwrap(),
        );
        workspaces.insert(
            "linked".into(),
            WorkspaceWatch::open(dir.path().join("linked").to_str().unwrap()).unwrap(),
        );
        assert_eq!(roots(&workspaces).len(), 2);
        let shared_ref = workspaces["main"].git.join("refs/heads/new");
        assert!(workspaces.values_mut().all(|watch| watch.relevant(&shared_ref)));
        let private_head = workspaces["linked"].git.join("HEAD");
        assert!(workspaces.get_mut("linked").unwrap().relevant(&private_head));
        workspaces.remove("linked");
        assert_eq!(roots(&workspaces).len(), 1);
    }
    #[test]
    #[ignore = "60-second native watcher performance measurement"]
    fn idle_minute_scan_counts() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        for i in 0..2000 {
            std::fs::write(dir.path().join(format!("file-{i}.txt")), "content\n").unwrap();
        }
        let root = dir.path().canonicalize().unwrap();
        let (tx, rx) = mpsc::sync_channel(4096);
        let overflow = Arc::new(AtomicBool::new(false));
        let mut watcher = create_watcher(tx, overflow.clone()).unwrap();
        watcher.watch(&root, RecursiveMode::Recursive).unwrap();
        let start = Instant::now();
        let mut old_last = start;
        let mut new_last = start;
        let mut old_count = 0;
        let mut new_count = 1;
        let mut old_time = Duration::ZERO;
        let initial = Instant::now();
        fingerprint(&repo);
        let mut new_time = initial.elapsed();
        let mut changes = 0;
        while start.elapsed() < Duration::from_secs(60) {
            if let Ok(Ok(event)) = rx.recv_timeout(Duration::from_millis(100)) {
                if !matches!(event.kind, EventKind::Access(_)) {
                    changes += 1;
                }
            }
            let now = Instant::now();
            if now.duration_since(old_last) >= interval(false, true) {
                let scan = Instant::now();
                fingerprint(&repo);
                old_time += scan.elapsed();
                old_last = now;
                old_count += 1;
            }
            if now.duration_since(new_last) >= interval(true, true) {
                let scan = Instant::now();
                fingerprint(&repo);
                new_time += scan.elapsed();
                new_last = now;
                new_count += 1;
            }
        }
        assert!(old_count >= 35);
        assert!(new_count <= 3);
        assert_eq!(changes, 0);
        assert!(!overflow.load(Ordering::Relaxed));
        eprintln!(
            "IDLE_SAMPLE files=2000 seconds=60 legacy_scans={old_count} optimized_scans={new_count} legacy_scan_time={old_time:?} optimized_scan_time={new_time:?} native_changes={changes}"
        );
    }
}
