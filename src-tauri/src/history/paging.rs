//! Incremental history readers. Each worker owns its Repository and Revwalk,
//! preserving traversal and lane state between pages without self references.

use std::collections::VecDeque;
use std::hash::{Hash, Hasher};
use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, AtomicUsize, Ordering},
    mpsc,
};
use std::time::Duration;

use super::{
    CommitNode, assign_lanes_continuing, build_graph_commit, build_ref_map, commit_matches_query,
};
use crate::{
    error::{AppError, AppResult},
    model::{CommitPage, GraphCommit},
};
use git2::{Repository, Revwalk, Sort};

struct Request {
    skip: usize,
    limit: usize,
    cancelled: Arc<AtomicBool>,
    reply: mpsc::SyncSender<AppResult<CommitPage>>,
}
struct Reader {
    key: String,
    path: std::path::PathBuf,
    sender: Option<mpsc::Sender<Request>>,
    stopped: Arc<AtomicBool>,
    #[cfg_attr(not(test), allow(dead_code))]
    visited: Arc<AtomicUsize>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Drop for Reader {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Relaxed);
        self.sender.take();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
type Readers = VecDeque<Reader>;
static READERS: OnceLock<Mutex<Readers>> = OnceLock::new();
const MAX_READERS: usize = 8;
const MAX_CACHED_COMMITS: usize = 4096;

pub(super) fn walk<'a>(repo: &'a Repository, branch: &str) -> AppResult<Revwalk<'a>> {
    let mut walk = repo.revwalk()?;
    walk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)?;
    match branch {
        "HEAD" | "" => {
            let _ = walk.push_head();
        }
        "__ALL__" => {
            let _ = walk.push_glob("refs/heads/*");
            let _ = walk.push_glob("refs/remotes/*");
            let _ = walk.push_head();
        }
        target => walk.push(repo.revparse_single(target)?.peel_to_commit()?.id())?,
    }
    Ok(walk)
}

fn signature(repo: &Repository, branch: &str, query: &str) -> AppResult<String> {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    repo.path().hash(&mut hash);
    branch.hash(&mut hash);
    query.hash(&mut hash);
    for reference in repo.references()? {
        let reference = reference?;
        reference.name().hash(&mut hash);
        reference.target().hash(&mut hash);
        reference.symbolic_target().hash(&mut hash);
    }
    repo.head()
        .ok()
        .and_then(|head| head.target())
        .hash(&mut hash);
    Ok(format!("{:016x}", hash.finish()))
}

fn worker(
    path: std::path::PathBuf,
    branch: String,
    query: String,
    rx: mpsc::Receiver<Request>,
    stopped: Arc<AtomicBool>,
    visited: Arc<AtomicUsize>,
) {
    let result = (|| -> AppResult<()> {
        let repo = Repository::open(path)?;
        let refs = build_ref_map(&repo)?;
        let head = repo
            .head()
            .ok()
            .and_then(|head| head.target())
            .map(|oid| oid.to_string());
        let mut walk = walk(&repo, &branch)?;
        let mut active = Vec::new();
        let mut buffer: VecDeque<GraphCommit> = VecDeque::new();
        let mut base = 0usize;
        let mut exhausted = false;
        while let Ok(request) = rx.recv_timeout(Duration::from_secs(60)) {
            let page = (|| -> AppResult<CommitPage> {
                if request.skip < base {
                    walk.reset()?;
                    // Recreate traversal only for a backwards jump outside the bounded cache.
                    walk = self::walk(&repo, &branch)?;
                    active.clear();
                    buffer.clear();
                    base = 0;
                    exhausted = false;
                }
                let end = request.skip.saturating_add(request.limit);
                while base + buffer.len() <= end && !exhausted {
                    if request.cancelled.load(Ordering::Relaxed) || stopped.load(Ordering::Relaxed)
                    {
                        break;
                    }
                    let Some(oid) = walk.next() else {
                        exhausted = true;
                        break;
                    };
                    visited.fetch_add(1, Ordering::Relaxed);
                    let oid = oid?;
                    let commit = repo.find_commit(oid)?;
                    let oid_string = oid.to_string();
                    let decorations = refs.get(&oid_string).map(Vec::as_slice).unwrap_or(&[]);
                    if !query.is_empty()
                        && !commit_matches_query(&commit, &oid_string, decorations, &query)
                    {
                        continue;
                    }
                    let parents: Vec<String> =
                        commit.parent_ids().map(|oid| oid.to_string()).collect();
                    let assignment = if query.is_empty() {
                        Some(
                            assign_lanes_continuing(
                                &[CommitNode {
                                    oid: oid_string.clone(),
                                    parents: parents.clone(),
                                }],
                                &mut active,
                            )
                            .remove(0),
                        )
                    } else {
                        None
                    };
                    let (lane, segments, merges) = assignment
                        .map(|lane| (lane.lane, lane.segments, lane.merge_lanes))
                        .unwrap_or_default();
                    buffer.push_back(build_graph_commit(
                        &commit,
                        oid_string,
                        parents,
                        lane,
                        segments,
                        merges,
                        &refs,
                        head.as_deref(),
                    ));
                    if buffer.len() > MAX_CACHED_COMMITS {
                        buffer.pop_front();
                        base += 1;
                    }
                }
                if request.cancelled.load(Ordering::Relaxed) || stopped.load(Ordering::Relaxed) {
                    return Ok(CommitPage {
                        commits: Vec::new(),
                        lane_count: 1,
                        has_more: false,
                    });
                }
                let commits: Vec<_> = buffer
                    .iter()
                    .skip(request.skip.saturating_sub(base))
                    .take(request.limit)
                    .cloned()
                    .collect();
                let lane_count = commits
                    .iter()
                    .flat_map(|commit| {
                        std::iter::once(commit.lane).chain(
                            commit
                                .segments
                                .iter()
                                .flat_map(|segment| [segment.from_lane, segment.to_lane]),
                        )
                    })
                    .max()
                    .unwrap_or(0)
                    + 1;
                Ok(CommitPage {
                    commits,
                    lane_count,
                    has_more: base + buffer.len() > end || !exhausted,
                })
            })();
            let _ = request.reply.send(page);
            if stopped.load(Ordering::Relaxed) {
                break;
            }
        }
        Ok(())
    })();
    if let Err(error) = result {
        eprintln!("history reader: {error}");
    }
}

pub(super) fn read_page(
    repo: &Repository,
    limit: usize,
    skip: usize,
    branch: Option<&str>,
    query: Option<&str>,
    mut should_cancel: impl FnMut() -> bool,
) -> AppResult<CommitPage> {
    if limit == 0 {
        return Ok(CommitPage {
            commits: Vec::new(),
            lane_count: 1,
            has_more: false,
        });
    }
    let limit = limit.min(500);
    let branch = branch
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("HEAD");
    let query = query.unwrap_or("").trim().to_lowercase();
    // Validate the scope synchronously so invalid refs return their original error.
    drop(walk(repo, branch)?);
    let key = signature(repo, branch, &query)?;
    let readers = READERS.get_or_init(|| Mutex::new(VecDeque::new()));
    let (tx, rx) = mpsc::sync_channel(1);
    let cancelled = Arc::new(AtomicBool::new(false));
    let request = Request {
        limit,
        skip,
        cancelled: cancelled.clone(),
        reply: tx,
    };
    {
        let mut readers = readers
            .lock()
            .map_err(|_| AppError::State("history readers poisoned".into()))?;
        let existing = readers
            .iter()
            .position(|reader| reader.key == key)
            .and_then(|index| readers.remove(index));
        let mut request = Some(request);
        if let Some(reader) = existing {
            match reader
                .sender
                .as_ref()
                .unwrap()
                .send(request.take().unwrap())
            {
                Ok(()) => readers.push_back(reader),
                Err(error) => request = Some(error.0),
            }
        }
        if let Some(request) = request {
            let (sender, receiver) = mpsc::channel();
            sender
                .send(request)
                .map_err(|_| AppError::State("history request failed".into()))?;
            let path = repo.path().to_path_buf();
            let branch = branch.to_string();
            let stopped = Arc::new(AtomicBool::new(false));
            let visited = Arc::new(AtomicUsize::new(0));
            let worker_path = path.clone();
            let worker_stopped = stopped.clone();
            let worker_visited = visited.clone();
            let thread = std::thread::spawn(move || {
                worker(
                    worker_path,
                    branch,
                    query,
                    receiver,
                    worker_stopped,
                    worker_visited,
                )
            });
            readers.push_back(Reader {
                key,
                path,
                sender: Some(sender),
                stopped,
                visited,
                thread: Some(thread),
            });
        }
        while readers.len() > MAX_READERS {
            readers.pop_front();
        }
    }
    loop {
        if should_cancel() {
            cancelled.store(true, Ordering::Relaxed);
            return Ok(CommitPage {
                commits: Vec::new(),
                lane_count: 1,
                has_more: false,
            });
        }
        match rx.recv_timeout(Duration::from_millis(20)) {
            Ok(page) => return page,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => return Err(AppError::State("history reader stopped".into())),
        }
    }
}

pub(super) fn close_readers(path: &std::path::Path) {
    if let Some(readers) = READERS.get() {
        if let Ok(mut readers) = readers.lock() {
            readers.retain(|reader| reader.path != path);
        }
    }
}

#[cfg(test)]
pub(super) fn visited(repo: &Repository) -> usize {
    READERS
        .get()
        .and_then(|readers| readers.lock().ok())
        .map(|readers| {
            readers
                .iter()
                .filter(|reader| reader.path == repo.path())
                .map(|reader| reader.visited.load(Ordering::Relaxed))
                .sum()
        })
        .unwrap_or(0)
}
