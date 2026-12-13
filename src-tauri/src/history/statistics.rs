use std::cell::Cell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use git2::{Commit, Repository};

use super::{build_ref_map, commit_matches_query, paging};
use crate::error::{AppError, AppResult};
use crate::model::AuthorStats;
use serde::Serialize;

const LINE_STATS_CACHE_CAPACITY: usize = 2048;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct LineStatsKey {
    repo: PathBuf,
    commit: git2::Oid,
    parent: Option<git2::Oid>,
}

type Counts = (usize, usize);
#[derive(Default)]
struct CacheState {
    values: HashMap<LineStatsKey, (Counts, u64)>,
    ages: BTreeMap<u64, LineStatsKey>,
    pending: HashSet<LineStatsKey>,
    clock: u64,
}
struct LineStatsCache {
    state: Mutex<CacheState>,
    ready: Condvar,
    capacity: usize,
}
#[derive(Default, Debug)]
struct QueryMetrics {
    visited: usize,
    calculations: usize,
    hits: usize,
    traversal: Duration,
    metadata: Duration,
    trees: Duration,
    renames: Duration,
    lines: Duration,
    cache_wait: Duration,
    slowest: Vec<(git2::Oid, Duration)>,
}
fn check_cancelled(cancelled: &impl Fn() -> bool) -> AppResult<()> {
    if cancelled() {
        Err(AppError::State("已取消提交统计".into()))
    } else {
        Ok(())
    }
}
impl LineStatsCache {
    fn new(capacity: usize) -> Self {
        Self {
            state: Mutex::new(CacheState::default()),
            ready: Condvar::new(),
            capacity,
        }
    }
    fn snapshot(&self, repo: &Path) -> AppResult<HashMap<LineStatsKey, Counts>> {
        let state = self
            .state
            .lock()
            .map_err(|_| AppError::State("statistics cache poisoned".into()))?;
        Ok(state
            .values
            .iter()
            .filter(|(key, _)| key.repo == repo)
            .map(|(key, (value, _))| (key.clone(), *value))
            .collect())
    }
    fn insert(&self, state: &mut CacheState, key: LineStatsKey, value: Counts) {
        if let Some((_, age)) = state.values.remove(&key) {
            state.ages.remove(&age);
        }
        state.clock += 1;
        let age = state.clock;
        state.ages.insert(age, key.clone());
        state.values.insert(key, (value, age));
        while state.values.len() > self.capacity {
            if let Some((_, oldest)) = state.ages.pop_first() {
                state.values.remove(&oldest);
            }
        }
    }
    fn counts(
        &self,
        key: LineStatsKey,
        snapshot: &HashMap<LineStatsKey, Counts>,
        cancelled: &impl Fn() -> bool,
        metrics: &mut QueryMetrics,
        compute: impl FnOnce() -> AppResult<Counts>,
    ) -> AppResult<Counts> {
        check_cancelled(cancelled)?;
        if let Some(value) = snapshot.get(&key) {
            let mut state = self
                .state
                .lock()
                .map_err(|_| AppError::State("statistics cache poisoned".into()))?;
            self.insert(&mut state, key, *value);
            metrics.hits += 1;
            return Ok(*value);
        }
        let mut state = self
            .state
            .lock()
            .map_err(|_| AppError::State("statistics cache poisoned".into()))?;
        let wait_started = Instant::now();
        loop {
            check_cancelled(cancelled)?;
            if let Some((value, _)) = state.values.get(&key).copied() {
                self.insert(&mut state, key, value);
                metrics.hits += 1;
                return Ok(value);
            }
            if !state.pending.contains(&key) {
                state.pending.insert(key.clone());
                break;
            }
            state = self
                .ready
                .wait_timeout(state, Duration::from_millis(20))
                .map_err(|_| AppError::State("statistics cache poisoned".into()))?
                .0;
        }
        metrics.cache_wait += wait_started.elapsed();
        drop(state);
        // Never hold the mutex during Git I/O; release waiters on failure and cancellation.
        let result = check_cancelled(cancelled).and_then(|_| {
            metrics.calculations += 1;
            compute()
        });
        let mut state = self
            .state
            .lock()
            .map_err(|_| AppError::State("statistics cache poisoned".into()))?;
        state.pending.remove(&key);
        if let Ok(value) = result.as_ref() {
            self.insert(&mut state, key, *value);
        }
        self.ready.notify_all();
        drop(state);
        check_cancelled(cancelled)?;
        result
    }
}

#[derive(Clone, Serialize)]
pub(crate) struct StatisticsProgress {
    pub request_id: String,
    pub sequence: u64,
    pub state: String,
    pub scanned: usize,
    pub total: Option<usize>,
    pub completed: usize,
    pub rows: Vec<AuthorStats>,
    pub error: Option<String>,
}

struct WorkItem {
    oid: git2::Oid,
    author: String,
}

fn statistics_with_cache(
    repo: &Repository,
    branch: &str,
    query: &str,
    since: Option<i64>,
    until: Option<i64>,
    cancelled: impl Fn() -> bool,
    cache: &LineStatsCache,
    metrics: &mut QueryMetrics,
) -> AppResult<Vec<AuthorStats>> {
    stream_with_cache(
        repo,
        branch,
        query,
        since,
        until,
        "test".into(),
        cancelled,
        cache,
        metrics,
        |_| {},
    )
}

pub(crate) fn stream_statistics(
    repo: &Repository,
    branch: &str,
    query: &str,
    since: Option<i64>,
    until: Option<i64>,
    request_id: String,
    cancelled: impl Fn() -> bool,
    mut publish: impl FnMut(StatisticsProgress),
) -> AppResult<Vec<AuthorStats>> {
    static CACHE: OnceLock<LineStatsCache> = OnceLock::new();
    stream_with_cache(
        repo,
        branch,
        query,
        since,
        until,
        request_id,
        cancelled,
        CACHE.get_or_init(|| LineStatsCache::new(LINE_STATS_CACHE_CAPACITY)),
        &mut QueryMetrics::default(),
        &mut publish,
    )
}

pub(crate) fn commit_statistics(
    repo: &Repository,
    branch: &str,
    query: &str,
    since: Option<i64>,
    until: Option<i64>,
    cancelled: impl Fn() -> bool,
) -> AppResult<Vec<AuthorStats>> {
    static CACHE: OnceLock<LineStatsCache> = OnceLock::new();
    statistics_with_cache(
        repo,
        branch,
        query,
        since,
        until,
        cancelled,
        CACHE.get_or_init(|| LineStatsCache::new(LINE_STATS_CACHE_CAPACITY)),
        &mut QueryMetrics::default(),
    )
}

fn stream_with_cache(
    repo: &Repository,
    branch: &str,
    query: &str,
    since: Option<i64>,
    until: Option<i64>,
    request_id: String,
    cancelled: impl Fn() -> bool,
    cache: &LineStatsCache,
    metrics: &mut QueryMetrics,
    mut publish: impl FnMut(StatisticsProgress),
) -> AppResult<Vec<AuthorStats>> {
    if matches!((since, until), (Some(start), Some(end)) if start >= end) {
        return Err(AppError::State("无效的统计时间范围".into()));
    }
    check_cancelled(&cancelled)?;
    let identity = repo.path().canonicalize()?;
    let snapshot = cache.snapshot(&identity)?;
    let query = query.trim().to_lowercase();
    let started = Instant::now();
    let refs = if query.is_empty() {
        HashMap::new()
    } else {
        build_ref_map(repo)?
    };
    let mut authors = HashMap::new();
    let mut work = Vec::new();
    let mut sequence = 0;
    let mut last_progress = Instant::now();
    for oid in paging::walk(repo, branch.trim())? {
        if cancelled() {
            return Err(AppError::State("已取消提交统计".into()));
        }
        metrics.visited += 1;
        let metadata_started = Instant::now();
        let commit = repo.find_commit(oid?)?;
        metrics.metadata += metadata_started.elapsed();
        if last_progress.elapsed() >= Duration::from_millis(150) {
            sequence += 1;
            publish(StatisticsProgress {
                request_id: request_id.clone(),
                sequence,
                state: "scanning".into(),
                scanned: metrics.visited,
                total: None,
                completed: 0,
                rows: Vec::new(),
                error: None,
            });
            check_cancelled(&cancelled)?;
            last_progress = Instant::now();
        }
        let time = commit.time().seconds();
        // 拓扑顺序不保证时间单调，不能在遇到较早的提交时停止。
        if since.is_some_and(|start| time < start) || until.is_some_and(|end| time >= end) {
            continue;
        }
        if !query.is_empty() {
            let id = commit.id().to_string();
            let decorations = refs.get(&id).map(Vec::as_slice).unwrap_or_default();
            if !commit_matches_query(&commit, &id, decorations, &query) {
                continue;
            }
        }

        let author = commit.author();
        let name = author.name().unwrap_or("(unknown)");
        let email = author.email().unwrap_or("").trim().to_lowercase();
        let key = if email.is_empty() {
            format!("name:{name}")
        } else {
            format!("email:{email}")
        };
        let row = authors.entry(key.clone()).or_insert_with(|| AuthorStats {
            name: name.to_owned(),
            email,
            ..Default::default()
        });
        row.commits += 1;
        if commit.parent_count() <= 1 {
            row.line_commits_total += 1;
            work.push(WorkItem {
                oid: commit.id(),
                author: key,
            });
        }
    }
    let mut rows: Vec<_> = authors.into_values().collect();
    rows.sort_by(|a, b| {
        b.commits
            .cmp(&a.commits)
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.email.cmp(&b.email))
    });
    metrics.traversal = started.elapsed();
    sequence += 1;
    publish(StatisticsProgress {
        request_id: request_id.clone(),
        sequence,
        state: "lines".into(),
        scanned: metrics.visited,
        total: Some(work.len()),
        completed: 0,
        rows: rows.clone(),
        error: None,
    });
    check_cancelled(&cancelled)?;
    let mut row_indices = HashMap::new();
    for (index, row) in rows.iter().enumerate() {
        row_indices.insert(author_key(row), index);
    }
    let mut next_publish = Instant::now();
    for (completed, item) in work.iter().enumerate() {
        if cancelled() {
            return Err(AppError::State("已取消提交统计".into()));
        }
        let commit = repo.find_commit(item.oid)?;
        let cache_started = Instant::now();
        let line_started = Instant::now();
        let profile = Cell::new(DiffTiming::default());
        let calculations_before = metrics.calculations;
        let (added, deleted) = cache.counts(
            LineStatsKey {
                repo: identity.clone(),
                commit: item.oid,
                parent: commit.parent_id(0).ok(),
            },
            &snapshot,
            &cancelled,
            metrics,
            || {
                let (counts, timing) = line_counts_profiled(repo, &commit)?;
                profile.set(timing);
                Ok(counts)
            },
        )?;
        let line_elapsed = line_started.elapsed();
        metrics.lines += line_elapsed;
        if metrics.calculations > calculations_before {
            let mut slowest = metrics.slowest.clone();
            slowest.push((item.oid, line_elapsed));
            slowest.sort_by_key(|(_, duration)| std::cmp::Reverse(*duration));
            slowest.truncate(10);
            metrics.slowest = slowest;
        }
        let timing = profile.get();
        metrics.trees += timing.trees;
        metrics.renames += timing.renames;
        metrics.cache_wait += cache_started.elapsed().saturating_sub(line_elapsed);
        let index = *row_indices
            .get(&item.author)
            .expect("work author belongs to rows");
        rows[index].additions += added;
        rows[index].deletions += deleted;
        rows[index].line_commits_done += 1;
        if next_publish.elapsed() >= Duration::from_millis(150) || completed + 1 == work.len() {
            sequence += 1;
            publish(StatisticsProgress {
                request_id: request_id.clone(),
                sequence,
                state: if completed + 1 == work.len() {
                    "complete"
                } else {
                    "lines"
                }
                .into(),
                scanned: metrics.visited,
                total: Some(work.len()),
                completed: completed + 1,
                rows: rows.clone(),
                error: None,
            });
            check_cancelled(&cancelled)?;
            next_publish = Instant::now();
        }
    }
    if work.is_empty() {
        sequence += 1;
        publish(StatisticsProgress {
            request_id,
            sequence,
            state: "complete".into(),
            scanned: metrics.visited,
            total: Some(0),
            completed: 0,
            rows: rows.clone(),
            error: None,
        });
    }
    if !metrics.slowest.is_empty() {
        eprintln!(
            "commit statistics profile visited={} diff={} cache_hits={} traversal={:?} metadata={:?} trees={:?} renames={:?} lines={:?} cache_wait={:?} slowest={:?}",
            metrics.visited,
            metrics.calculations,
            metrics.hits,
            metrics.traversal,
            metrics.metadata,
            metrics.trees,
            metrics.renames,
            metrics.lines,
            metrics.cache_wait,
            metrics.slowest
        );
    }
    Ok(rows)
}

fn author_key(row: &AuthorStats) -> String {
    if row.email.is_empty() {
        format!("name:{}", row.name)
    } else {
        format!("email:{}", row.email)
    }
}

#[derive(Clone, Copy, Default)]
struct DiffTiming {
    trees: Duration,
    renames: Duration,
}
fn line_counts_profiled(repo: &Repository, commit: &Commit<'_>) -> AppResult<(Counts, DiffTiming)> {
    let mut timing = DiffTiming::default();
    let started = Instant::now();
    let parent = match commit.parent_count() {
        0 => None,
        _ => Some(commit.parent(0)?.tree()?),
    };
    let tree = commit.tree()?;
    timing.trees = started.elapsed();
    let mut diff = repo.diff_tree_to_tree(parent.as_ref(), Some(&tree), None)?;
    if parent.is_some() {
        let started = Instant::now();
        let mut find = git2::DiffFindOptions::new();
        diff.find_similar(Some(find.renames(true).rename_threshold(50)))?;
        timing.renames = started.elapsed();
    }
    let stats = diff.stats()?;
    Ok(((stats.insertions(), stats.deletions()), timing))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc, Barrier,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    };
    use std::time::Instant;

    fn history(repo: &Repository, count: usize) {
        let mut parent = None;
        for i in 0..count {
            let blob = repo.blob(format!("line {i}\n").as_bytes()).unwrap();
            let mut builder = repo.treebuilder(None).unwrap();
            builder.insert("file.txt", blob, 0o100644).unwrap();
            let tree = repo.find_tree(builder.write().unwrap()).unwrap();
            let time = git2::Time::new(1_700_000_000 + i as i64 * 86400, 0);
            let sig = git2::Signature::new("author", "author@example.com", &time).unwrap();
            let parents: Vec<_> = parent
                .map(|oid| repo.find_commit(oid).unwrap())
                .into_iter()
                .collect();
            let refs: Vec<_> = parents.iter().collect();
            parent = Some(
                repo.commit(
                    Some("HEAD"),
                    &sig,
                    &sig,
                    &format!("commit {i}"),
                    &tree,
                    &refs,
                )
                .unwrap(),
            );
        }
    }
    fn run(
        repo: &Repository,
        cache: &LineStatsCache,
        since: Option<i64>,
    ) -> (Vec<AuthorStats>, QueryMetrics) {
        let mut metrics = QueryMetrics::default();
        let rows =
            statistics_with_cache(repo, "HEAD", "", since, None, || false, cache, &mut metrics)
                .unwrap();
        (rows, metrics)
    }

    #[test]
    fn stream_publishes_commit_counts_before_any_line_diff_then_final_author_totals() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let make = |message: &str, time: i64, parent: Option<git2::Oid>| {
            let blob = repo.blob(format!("{message}\n").as_bytes()).unwrap();
            let mut builder = repo.treebuilder(None).unwrap();
            builder.insert("file.txt", blob, 0o100644).unwrap();
            let tree = repo.find_tree(builder.write().unwrap()).unwrap();
            let when = git2::Time::new(1_700_000_000 + time, 0);
            let sig = git2::Signature::new("Dev", "dev@example.com", &when).unwrap();
            let parents: Vec<_> = parent
                .map(|oid| repo.find_commit(oid).unwrap())
                .into_iter()
                .collect();
            let refs: Vec<_> = parents.iter().collect();
            repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &refs)
                .unwrap()
        };
        let root = make("root", 1, None);
        make("next", 2, Some(root));
        let cache = LineStatsCache::new(8);
        let mut metrics = QueryMetrics::default();
        let mut events = Vec::new();
        let rows = stream_with_cache(
            &repo,
            "HEAD",
            "",
            None,
            None,
            "test-request".into(),
            || false,
            &cache,
            &mut metrics,
            |event| events.push(event),
        )
        .unwrap();
        assert_eq!(events.first().unwrap().state, "lines");
        assert_eq!(events.first().unwrap().total, Some(2));
        assert_eq!(
            events
                .first()
                .unwrap()
                .rows
                .iter()
                .map(|row| row.commits)
                .sum::<usize>(),
            2
        );
        assert_eq!(
            events
                .first()
                .unwrap()
                .rows
                .iter()
                .map(|row| row.additions + row.deletions)
                .sum::<usize>(),
            0
        );
        assert_eq!(events.last().unwrap().state, "complete");
        assert_eq!(events.last().unwrap().completed, 2);
        assert_eq!(
            events
                .last()
                .unwrap()
                .rows
                .iter()
                .map(|row| row.line_commits_done)
                .sum::<usize>(),
            2
        );
        assert_eq!(rows.iter().map(|row| row.commits).sum::<usize>(), 2);
    }
    fn equal(a: &[AuthorStats], b: &[AuthorStats]) {
        assert_eq!(
            serde_json::to_value(a).unwrap(),
            serde_json::to_value(b).unwrap()
        );
    }
    #[test]
    fn real_history_retains_snapshot_hits_beyond_capacity() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        history(&repo, 3000);
        let cache = LineStatsCache::new(2048);
        let since = |days: i64| Some(1_700_000_000 + (3000 - days) * 86400);
        for days in [7, 30] {
            let cold_range_cache = LineStatsCache::new(2048);
            let start = Instant::now();
            let (rows, counts) = run(&repo, &cold_range_cache, since(days));
            eprintln!(
                "statistics 3000 history {days}d cold: {:?} {counts:?}",
                start.elapsed()
            );
            assert_eq!(counts.visited, 3000);
            assert_eq!(counts.calculations, days as usize);
            let start = Instant::now();
            let (again, hits) = run(&repo, &cold_range_cache, since(days));
            eprintln!(
                "statistics 3000 history {days}d repeat: {:?} {hits:?}",
                start.elapsed()
            );
            equal(&rows, &again);
            assert_eq!(hits.hits, days as usize);
            assert_eq!(hits.calculations, 0);
        }
        let start = Instant::now();
        let (first, cold) = run(&repo, &cache, None);
        let cold_time = start.elapsed();
        let start = Instant::now();
        let (second, warm) = run(&repo, &cache, None);
        let warm_time = start.elapsed();
        let (baseline, _) = run(&repo, &LineStatsCache::new(0), None);
        equal(&first, &second);
        equal(&first, &baseline);
        assert_eq!(cold.visited, 3000);
        assert_eq!(cold.calculations, 3000);
        assert_eq!(warm.hits, 2048);
        assert_eq!(warm.calculations, 952);
        assert_eq!(cache.state.lock().unwrap().values.len(), 2048);
        eprintln!("statistics 3000: cold={cold_time:?} {cold:?}; repeat={warm_time:?} {warm:?}");

        let stream_cache = LineStatsCache::new(2048);
        let started = Instant::now();
        let mut first_counts = None;
        let mut final_rows = 0;
        let mut full = Duration::ZERO;
        let mut stream_metrics = QueryMetrics::default();
        let streamed = stream_with_cache(
            &repo,
            "HEAD",
            "",
            None,
            None,
            "bench".into(),
            || false,
            &stream_cache,
            &mut stream_metrics,
            |event| {
                if event.state == "lines" && first_counts.is_none() {
                    first_counts = Some(started.elapsed());
                    assert_eq!(
                        event.rows.iter().map(|row| row.commits).sum::<usize>(),
                        3000
                    );
                    assert_eq!(
                        event
                            .rows
                            .iter()
                            .map(|row| row.additions + row.deletions)
                            .sum::<usize>(),
                        0
                    );
                }
                if event.state == "complete" {
                    full = started.elapsed();
                    final_rows = event.rows.iter().map(|row| row.commits).sum();
                }
            },
        )
        .unwrap();
        assert_eq!(final_rows, 3000);
        equal(&streamed, &first);
        eprintln!(
            "statistics streamed 3000: first_commit_counts={:?} full={full:?} metrics={stream_metrics:?}",
            first_counts.unwrap()
        );
    }
    #[test]
    fn date_ranges_reuse_counts_and_repositories_do_not_share_entries() {
        let one = tempfile::tempdir().unwrap();
        let two = tempfile::tempdir().unwrap();
        let repo = Repository::init(one.path()).unwrap();
        let other = Repository::init(two.path()).unwrap();
        history(&repo, 100);
        history(&other, 100);
        assert_eq!(
            repo.head().unwrap().target(),
            other.head().unwrap().target()
        );
        let cache = LineStatsCache::new(2048);
        for days in [7, 30, 7] {
            let since = Some(1_700_000_000 + (100 - days) * 86400);
            let start = Instant::now();
            let (rows, metrics) = run(&repo, &cache, since);
            eprintln!("statistics {days}d: {:?} {metrics:?}", start.elapsed());
            assert_eq!(metrics.visited, 100);
            assert_eq!(
                metrics.calculations,
                if days == 30 {
                    23
                } else if metrics.hits == 7 {
                    0
                } else {
                    7
                }
            );
            let (baseline, _) = run(&repo, &LineStatsCache::new(0), since);
            equal(&rows, &baseline);
        }
        let (_, isolated) = run(&other, &cache, Some(1_700_000_000 + 93 * 86400));
        assert_eq!(isolated.calculations, 7);
        assert_eq!(isolated.hits, 0);
    }
    fn key() -> LineStatsKey {
        LineStatsKey {
            repo: PathBuf::from("repo"),
            commit: git2::Oid::zero(),
            parent: None,
        }
    }
    #[test]
    fn concurrent_requests_compute_once_and_errors_are_retryable() {
        let cache = Arc::new(LineStatsCache::new(4));
        let barrier = Arc::new(Barrier::new(4));
        let calculations = Arc::new(AtomicUsize::new(0));
        std::thread::scope(|scope| {
            for _ in 0..4 {
                let cache = cache.clone();
                let barrier = barrier.clone();
                let calculations = calculations.clone();
                scope.spawn(move || {
                    barrier.wait();
                    assert_eq!(
                        cache
                            .counts(
                                key(),
                                &HashMap::new(),
                                &|| false,
                                &mut QueryMetrics::default(),
                                || {
                                    calculations.fetch_add(1, Ordering::SeqCst);
                                    std::thread::sleep(Duration::from_millis(40));
                                    Ok((1, 2))
                                }
                            )
                            .unwrap(),
                        (1, 2)
                    );
                });
            }
        });
        assert_eq!(calculations.load(Ordering::SeqCst), 1);
        let cache = LineStatsCache::new(4);
        assert!(
            cache
                .counts(
                    key(),
                    &HashMap::new(),
                    &|| false,
                    &mut QueryMetrics::default(),
                    || Err(AppError::State("error".into()))
                )
                .is_err()
        );
        assert_eq!(
            cache
                .counts(
                    key(),
                    &HashMap::new(),
                    &|| false,
                    &mut QueryMetrics::default(),
                    || Ok((3, 4))
                )
                .unwrap(),
            (3, 4)
        );
    }
    #[test]
    fn waiting_query_can_cancel_without_cancelling_owner() {
        let cache = LineStatsCache::new(4);
        let started = Barrier::new(2);
        let release = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let owner = scope.spawn(|| {
                cache.counts(
                    key(),
                    &HashMap::new(),
                    &|| false,
                    &mut QueryMetrics::default(),
                    || {
                        started.wait();
                        while !release.load(Ordering::SeqCst) {
                            std::thread::yield_now();
                        }
                        Ok((2, 3))
                    },
                )
            });
            started.wait();
            let checks = AtomicUsize::new(0);
            let result = cache.counts(
                key(),
                &HashMap::new(),
                &|| checks.fetch_add(1, Ordering::SeqCst) >= 3,
                &mut QueryMetrics::default(),
                || panic!("duplicate computation"),
            );
            release.store(true, Ordering::SeqCst);
            assert!(result.is_err());
            assert_eq!(owner.join().unwrap().unwrap(), (2, 3));
        });
    }
}
