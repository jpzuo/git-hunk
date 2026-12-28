//! Disk-backed, workspace-scoped content search. Only file summaries live in memory.
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};

use crate::content_search::{self, ContentSearchOptions, LineContentMatch, ScanMessage};
use crate::error::{AppError, AppResult};
use serde::Serialize;

#[derive(Clone, Serialize, Default)]
pub struct Progress {
    pub search_id: String,
    pub version: u64,
    pub state: String,
    pub searched_files: usize,
    pub total_files: usize,
    pub total_matches: usize,
    pub skipped_binary: usize,
    pub skipped_encoding: usize,
    pub failed_files: usize,
    pub error: Option<String>,
}
#[derive(Clone, Serialize)]
pub struct FileSummary {
    pub id: usize,
    pub path: String,
    pub name: String,
    pub is_markdown: bool,
    pub is_image: bool,
    pub match_count: usize,
    pub record_count: usize,
    pub version: u64,
}
#[derive(Clone, Serialize, serde::Deserialize)]
pub struct SearchIssue {
    pub path: String,
    pub reason: String,
}
struct Store {
    progress: Progress,
    files: Vec<FileSummary>,
    issue_count: usize,
}
/// Owned by the single writer thread. I/O never holds the shared summary lock.
struct ResultWriter {
    data: File,
    issues: File,
    ids: HashMap<String, usize>,
    offset: u64,
}
pub struct SearchTask {
    pub workspace: String,
    cancelled: AtomicBool,
    dir: tempfile::TempDir,
    store: Mutex<Store>,
}
/// Fetch one index block and preserve read-ahead across adjacent records.
fn read_match_page(
    index: &mut impl Read,
    data: &mut (impl BufRead + Seek),
    count: usize,
) -> AppResult<Vec<LineContentMatch>> {
    let mut offsets = vec![0u8; count * 8];
    index.read_exact(&mut offsets)?;
    let mut records = Vec::with_capacity(count);
    let mut position = None;
    let mut line = String::new();
    for bytes in offsets.chunks_exact(8) {
        let offset = u64::from_le_bytes(bytes.try_into().unwrap());
        if position != Some(offset) {
            data.seek(SeekFrom::Start(offset))?;
        }
        line.clear();
        let read = data.read_line(&mut line)?;
        position = Some(offset + read as u64);
        records.push(serde_json::from_str(&line).map_err(|e| AppError::State(e.to_string()))?);
    }
    Ok(records)
}

impl SearchTask {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }
    pub fn progress(&self) -> Progress {
        self.store.lock().unwrap().progress.clone()
    }
    pub fn files(&self, offset: usize, limit: usize, since_version: u64) -> Vec<FileSummary> {
        self.store
            .lock()
            .unwrap()
            .files
            .iter()
            .skip(offset)
            .filter(|file| file.version > since_version)
            .take(limit.min(256))
            .cloned()
            .collect()
    }
    pub fn matches(
        &self,
        id: usize,
        offset: usize,
        limit: usize,
    ) -> AppResult<Vec<LineContentMatch>> {
        let count = self
            .store
            .lock()
            .unwrap()
            .files
            .get(id)
            .ok_or_else(|| AppError::State("unknown search file".into()))?
            .record_count;
        if offset >= count {
            return Ok(vec![]);
        }
        let mut index = File::open(self.dir.path().join(format!("{id}.idx")))?;
        index.seek(SeekFrom::Start((offset * 8) as u64))?;
        let mut data = BufReader::new(File::open(self.dir.path().join("results"))?);
        read_match_page(&mut index, &mut data, (count - offset).min(limit.min(256)))
    }
    pub fn issues(&self, offset: usize, limit: usize) -> AppResult<Vec<SearchIssue>> {
        let count = self.store.lock().unwrap().issue_count;
        let reader = BufReader::new(File::open(self.dir.path().join("issues"))?);
        reader
            .lines()
            .take(count)
            .skip(offset)
            .take(limit.min(256))
            .map(|line| serde_json::from_str(&line?).map_err(|e| AppError::State(e.to_string())))
            .collect()
    }
    fn run(
        self: Arc<Self>,
        root: PathBuf,
        opts: ContentSearchOptions,
        notify: &(impl Fn(Progress) + Send),
        mut writer: ResultWriter,
    ) -> Progress {
        notify(self.progress());
        let (tx, rx) = mpsc::sync_channel(16);
        let mut failure = None;
        std::thread::scope(|scope| {
            let producer = self.clone();
            let scan = scope.spawn(move || {
                content_search::scan(
                    &root,
                    &opts,
                    || producer.cancelled.load(Ordering::Relaxed),
                    |message| {
                        let mut message = message;
                        loop {
                            match tx.try_send(message) {
                                Ok(()) => return true,
                                Err(mpsc::TrySendError::Disconnected(_)) => return false,
                                Err(mpsc::TrySendError::Full(value)) => {
                                    if producer.cancelled.load(Ordering::Relaxed) {
                                        return false;
                                    }
                                    message = value;
                                    std::thread::park_timeout(Duration::from_millis(2));
                                }
                            }
                        }
                    },
                )
            });
            // Timeout lets the writer publish progress even for sparse matches.
            let mut last = Instant::now();
            loop {
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(message) => {
                        if let Err(error) = writer.commit(&self, message) {
                            failure = Some(error.to_string());
                            self.cancel();
                            break;
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
                if last.elapsed() >= Duration::from_millis(100) {
                    notify(self.progress());
                    last = Instant::now();
                }
            }
            drop(rx);
            if let Err(error) = scan.join().expect("search worker panicked") {
                failure = Some(error.to_string());
            }
        });
        let final_progress = {
            let mut store = self.store.lock().unwrap();
            store.progress.state = if failure.is_some() {
                "failed"
            } else if self.cancelled.load(Ordering::Relaxed) {
                "stopped"
            } else if store.progress.failed_files > 0 || store.progress.skipped_encoding > 0 {
                "partial"
            } else {
                "completed"
            }
            .into();
            store.progress.error = failure;
            store.progress.version += 1;
            store.progress.clone()
        };
        final_progress
    }
}

impl ResultWriter {
    fn commit(&mut self, task: &SearchTask, message: ScanMessage) -> AppResult<()> {
        match message {
            ScanMessage::Batch {
                path,
                records,
                hits,
            } => {
                let existing = self.ids.get(&path).copied();
                let id = existing.unwrap_or(self.ids.len());
                let count = records.len();
                let mut buffer = Vec::new();
                let mut offsets = Vec::with_capacity(count * 8);
                for record in records {
                    offsets.extend_from_slice(&(self.offset + buffer.len() as u64).to_le_bytes());
                    serde_json::to_writer(&mut buffer, &record)
                        .map_err(|e| AppError::State(e.to_string()))?;
                    buffer.push(b'\n');
                }
                self.data.write_all(&buffer)?;
                self.offset += buffer.len() as u64;
                let mut index = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(task.dir.path().join(format!("{id}.idx")))?;
                index.write_all(&offsets)?;
                let new_file = if existing.is_none() {
                    let name = Path::new(&path)
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned();
                    let ext = Path::new(&name)
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("");
                    let summary = FileSummary {
                        id,
                        path: path.clone(),
                        name: name.clone(),
                        is_markdown: crate::commands::is_markdown_extension(ext),
                        is_image: crate::commands::is_image_extension(ext),
                        match_count: 0,
                        record_count: 0,
                        version: 0,
                    };
                    self.ids.insert(path, id);
                    Some(summary)
                } else {
                    None
                };
                // Both writes succeeded. Only now make the records readable.
                let mut store = task.store.lock().unwrap();
                if let Some(file) = new_file {
                    store.files.push(file);
                    store.progress.total_files += 1;
                }
                store.files[id].record_count += count;
                store.files[id].match_count += hits;
                store.files[id].version = store.progress.version + 1;
                store.progress.total_matches += hits;
                store.progress.version += 1;
            }
            ScanMessage::FileDone => {
                let mut store = task.store.lock().unwrap();
                store.progress.searched_files += 1;
                store.progress.version += 1;
            }
            ScanMessage::Skipped { kind, path, reason } => {
                if kind != "binary" {
                    serde_json::to_writer(
                        &mut self.issues,
                        &SearchIssue {
                            path: path.clone(),
                            reason,
                        },
                    )
                    .map_err(|e| AppError::State(e.to_string()))?;
                    self.issues.write_all(b"\n")?;
                }
                let mut store = task.store.lock().unwrap();
                if matches!(kind.as_str(), "binary" | "encoding") {
                    if let Some(&id) = self.ids.get(&path) {
                        store.progress.total_matches -= store.files[id].match_count;
                        store.progress.total_files -= 1;
                        store.files[id].match_count = 0;
                        store.files[id].record_count = 0;
                        store.files[id].version = store.progress.version + 1;
                    }
                }
                match kind.as_str() {
                    "binary" => store.progress.skipped_binary += 1,
                    "encoding" => store.progress.skipped_encoding += 1,
                    _ => store.progress.failed_files += 1,
                }
                if kind != "binary" {
                    store.issue_count += 1;
                }
                store.progress.version += 1;
            }
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct SearchSessions {
    next: AtomicU64,
    tasks: Mutex<HashMap<String, Arc<SearchTask>>>,
    cache_root: Mutex<Option<(PathBuf, bool)>>,
}
impl SearchSessions {
    /// Defer old-result cleanup until the first search, keeping startup light.
    pub fn configure_cache(&self, root: PathBuf) {
        *self.cache_root.lock().unwrap() = Some((root, false));
    }
    pub fn start(
        &self,
        workspace: &str,
        root: PathBuf,
        options: ContentSearchOptions,
        notify: impl Fn(Progress) + Send + 'static,
    ) -> AppResult<String> {
        content_search::validate_options(&options)?;
        let id = self.next.fetch_add(1, Ordering::Relaxed).to_string();
        let dir = {
            let mut cache = self.cache_root.lock().unwrap();
            match cache.as_mut() {
                Some((root, prepared)) => {
                    if !*prepared {
                        if root.exists() {
                            std::fs::remove_dir_all(&root)?;
                        }
                        std::fs::create_dir_all(&root)?;
                        *prepared = true;
                    }
                    tempfile::Builder::new()
                        .prefix("search-")
                        .tempdir_in(root)?
                }
                None => tempfile::Builder::new()
                    .prefix("git-hunk-search-")
                    .tempdir()?,
            }
        };
        let data = File::create(dir.path().join("results"))?;
        let issues = File::create(dir.path().join("issues"))?;
        let task = Arc::new(SearchTask {
            workspace: crate::catalog::normalize_path(workspace),
            cancelled: AtomicBool::new(false),
            dir,
            store: Mutex::new(Store {
                progress: Progress {
                    search_id: id.clone(),
                    state: "running".into(),
                    ..Progress::default()
                },
                files: vec![],
                issue_count: 0,
            }),
        });
        let mut tasks = self.tasks.lock().unwrap();
        tasks.retain(|_, old| {
            if old.workspace == task.workspace {
                old.cancel();
                false
            } else {
                true
            }
        });
        tasks.insert(id.clone(), task.clone());
        let writer = ResultWriter {
            data,
            issues,
            ids: HashMap::new(),
            offset: 0,
        };
        std::thread::spawn(move || {
            // 完成通知要等 worker 释放对任务的最后一个引用后再发；
            // 否则调用方收到 completed 时临时目录可能仍被本线程持有。
            let final_progress = task.run(root, options, &notify, writer);
            notify(final_progress);
        });
        Ok(id)
    }
    pub fn get(&self, workspace: &str, id: &str) -> AppResult<Arc<SearchTask>> {
        self.tasks
            .lock()
            .unwrap()
            .get(id)
            .filter(|task| task.workspace == crate::catalog::normalize_path(workspace))
            .cloned()
            .ok_or_else(|| AppError::State("search has been released".into()))
    }
    pub fn release(&self, workspace: &str, id: &str) {
        let mut tasks = self.tasks.lock().unwrap();
        if tasks
            .get(id)
            .is_some_and(|t| t.workspace == crate::catalog::normalize_path(workspace))
        {
            if let Some(task) = tasks.remove(id) {
                task.cancel();
            }
        }
    }
    pub fn close_workspace(&self, workspace: &str) {
        let mut tasks = self.tasks.lock().unwrap();
        tasks.retain(|_, task| {
            if task.workspace == crate::catalog::normalize_path(workspace) {
                task.cancel();
                false
            } else {
                true
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn options() -> ContentSearchOptions {
        ContentSearchOptions {
            query: "needle".into(),
            case_sensitive: false,
            whole_word: false,
            use_regex: false,
            include_pattern: None,
            exclude_pattern: None,
            use_ignore_files: true,
        }
    }
    #[test]
    fn search_writer_does_not_publish_a_batch_with_a_failed_index_write() {
        let dir = tempfile::tempdir().unwrap();
        let data = File::create(dir.path().join("results")).unwrap();
        let issues = File::create(dir.path().join("issues")).unwrap();
        let task = SearchTask {
            workspace: "test".into(),
            cancelled: AtomicBool::new(false),
            dir,
            store: Mutex::new(Store {
                progress: Progress::default(),
                files: vec![],
                issue_count: 0,
            }),
        };
        let mut writer = ResultWriter {
            data,
            issues,
            ids: HashMap::new(),
            offset: 0,
        };
        let batch = |path: &str| ScanMessage::Batch {
            path: path.into(),
            hits: 1,
            records: vec![LineContentMatch {
                line_number: 1,
                column: 1,
                line_text: "needle".into(),
                truncated_left: false,
                truncated_right: false,
                ranges: vec![],
            }],
        };
        writer.commit(&task, batch("first.txt")).unwrap();
        let committed = task.progress();
        let length = writer.data.metadata().unwrap().len();
        // Data append succeeds, but the next file's index path is unusable.
        std::fs::create_dir(task.dir.path().join("1.idx")).unwrap();
        assert!(writer.commit(&task, batch("second.txt")).is_err());
        assert!(writer.data.metadata().unwrap().len() > length);
        assert_eq!(task.progress().total_matches, committed.total_matches);
        assert_eq!(task.progress().version, committed.version);
        assert_eq!(task.files(0, 128, 0).len(), 1);
        assert_eq!(task.matches(0, 0, 128).unwrap().len(), 1);
    }

    #[test]
    fn search_page_reads_contiguous_and_interleaved_records_with_fewer_seeks() {
        struct Counted<T> {
            inner: T,
            reads: usize,
            seeks: usize,
        }
        impl<T: Read> Read for Counted<T> {
            fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
                self.reads += 1;
                self.inner.read(bytes)
            }
        }
        impl<T: BufRead> BufRead for Counted<T> {
            fn fill_buf(&mut self) -> std::io::Result<&[u8]> {
                self.inner.fill_buf()
            }
            fn consume(&mut self, n: usize) {
                self.inner.consume(n);
            }
        }
        impl<T: Seek> Seek for Counted<T> {
            fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
                self.seeks += 1;
                self.inner.seek(pos)
            }
        }
        let root = tempfile::tempdir().unwrap();
        let mut data = File::create(root.path().join("results")).unwrap();
        let mut index_bytes = vec![];
        for i in 0..129 {
            if i == 64 {
                data.write_all(b"{\"other_file\":true}\n").unwrap();
            }
            let offset = data.stream_position().unwrap();
            index_bytes.extend_from_slice(&offset.to_le_bytes());
            let record = LineContentMatch {
                line_number: i + 1,
                column: 1,
                line_text: "needle".into(),
                truncated_left: false,
                truncated_right: false,
                ranges: vec![crate::content_search::MatchRange { start: 0, end: 6 }],
            };
            serde_json::to_writer(&mut data, &record).unwrap();
            data.write_all(b"\n").unwrap();
        }
        drop(data);
        // First 64 records are contiguous; the whole page has one interleaved gap.
        for (count, expected_seeks) in [(64, 1), (128, 2), (129, 2)] {
            let mut index = Counted {
                inner: std::io::Cursor::new(&index_bytes),
                reads: 0,
                seeks: 0,
            };
            let mut data = Counted {
                inner: BufReader::new(File::open(root.path().join("results")).unwrap()),
                reads: 0,
                seeks: 0,
            };
            let records = read_match_page(&mut index, &mut data, count).unwrap();
            assert_eq!(records.len(), count);
            assert_eq!(records.last().unwrap().line_number, count);
            assert_eq!(data.seeks, expected_seeks);
            assert_eq!(index.reads, 1);
        }
        let rounds = 100;
        let mut legacy_first_us = 0.;
        let start = Instant::now();
        for round in 0..rounds {
            let mut data = BufReader::new(File::open(root.path().join("results")).unwrap());
            let mut index = std::io::Cursor::new(&index_bytes);
            for _ in 0..128 {
                let mut bytes = [0u8; 8];
                index.read_exact(&mut bytes).unwrap();
                data.seek(SeekFrom::Start(u64::from_le_bytes(bytes)))
                    .unwrap();
                let mut line = String::new();
                data.read_line(&mut line).unwrap();
                let _: LineContentMatch = serde_json::from_str(&line).unwrap();
            }
            if round == 0 {
                legacy_first_us = start.elapsed().as_secs_f64() * 1_000_000.;
            }
        }
        let legacy_ms = start.elapsed().as_secs_f64() * 1000.;
        let mut optimized_first_us = 0.;
        let start = Instant::now();
        for round in 0..rounds {
            let mut data = BufReader::new(File::open(root.path().join("results")).unwrap());
            read_match_page(&mut std::io::Cursor::new(&index_bytes), &mut data, 128).unwrap();
            if round == 0 {
                optimized_first_us = start.elapsed().as_secs_f64() * 1_000_000.;
            }
        }
        eprintln!(
            "PAGE_SAMPLE rounds={rounds} page_size=128 legacy_ms={legacy_ms:.2} optimized_ms={:.2} legacy_first_page_us={legacy_first_us:.2} optimized_first_page_us={optimized_first_us:.2} seeks_per_page=128->2 index_reads_per_page=128->1",
            start.elapsed().as_secs_f64() * 1000.
        );
    }

    #[test]
    fn full_search_pages_cover_old_limits_large_text_dense_unicode_and_partial_files() {
        let root = tempfile::tempdir().unwrap();
        for i in 0..257 {
            std::fs::write(
                root.path().join(format!("file-{i}.txt")),
                "needle\n".repeat(12),
            )
            .unwrap();
        }
        let mut large = "x\n".repeat(1_100_000);
        large.push_str("needle at the very end\n");
        std::fs::write(root.path().join("large.txt"), large).unwrap();
        std::fs::write(
            root.path().join("dense.txt"),
            format!("中文😀 {}", "needle ".repeat(320)),
        )
        .unwrap();
        std::fs::write(root.path().join("unsupported.txt"), [0xff, 0xfe, b'x']).unwrap();
        // The 8KiB probe splits a UTF-8 character and, separately, CRLF.
        std::fs::write(
            root.path().join("prefix-utf8.txt"),
            format!("{}中needle\r\n", "x".repeat(8191)),
        )
        .unwrap();
        std::fs::write(
            root.path().join("prefix-crlf.txt"),
            format!("{}\r\nneedle", "x".repeat(8191)),
        )
        .unwrap();
        std::fs::write(root.path().join("empty.txt"), "").unwrap();
        let mut binary = "needle\n".repeat(2048).into_bytes();
        binary.push(0);
        std::fs::write(root.path().join("late-binary.dat"), binary).unwrap();
        let sessions = SearchSessions::default();
        let (tx, rx) = mpsc::channel();
        let started = Instant::now();
        let id = sessions
            .start("test", root.path().into(), options(), move |p| {
                if p.state != "running" {
                    tx.send(p).unwrap();
                }
            })
            .unwrap();
        let sample_task = sessions.get("test", &id).unwrap();
        let sampling = Arc::new(AtomicBool::new(true));
        let signal = sampling.clone();
        let sampler = std::thread::spawn(move || {
            let mut count = 0;
            let mut max_wait = Duration::ZERO;
            while signal.load(Ordering::Relaxed) {
                let start = Instant::now();
                sample_task.progress();
                max_wait = max_wait.max(start.elapsed());
                count += 1;
                std::thread::park_timeout(Duration::from_millis(1));
            }
            (count, max_wait)
        });
        let final_state = rx.recv_timeout(Duration::from_secs(30)).unwrap();
        sampling.store(false, Ordering::Relaxed);
        let (samples, max_wait) = sampler.join().unwrap();
        eprintln!(
            "SUMMARY_LOCK_SAMPLE samples={samples} max_wait_us={:.2}",
            max_wait.as_secs_f64() * 1_000_000.
        );

        assert_eq!(final_state.state, "partial");
        assert_eq!(final_state.total_files, 261);
        assert_eq!(final_state.total_matches, 257 * 12 + 1 + 320 + 2);
        assert_eq!(final_state.skipped_encoding, 1);
        assert_eq!(final_state.skipped_binary, 1);
        let task = sessions.get("test", &id).unwrap();
        let mut file_count = 0;
        for offset in (0..final_state.total_files).step_by(128) {
            for file in task.files(offset, 128, 0) {
                if file.record_count == 0 {
                    assert_eq!(file.path, "late-binary.dat");
                    assert_eq!(file.match_count, 0);
                    assert!(task.matches(file.id, 0, 128).unwrap().is_empty());
                    continue;
                }
                file_count += 1;
                let mut records = vec![];
                for offset in (0..file.record_count).step_by(128) {
                    records.extend(task.matches(file.id, offset, 128).unwrap());
                }
                assert_eq!(
                    records.iter().map(|r| r.ranges.len()).sum::<usize>(),
                    file.match_count
                );
                if file.path == "prefix-utf8.txt" {
                    assert_eq!(records[0].column, 8193);
                    assert_eq!(records[0].line_number, 1);
                }
                if file.path == "prefix-crlf.txt" {
                    assert_eq!(records[0].column, 1);
                    assert_eq!(records[0].line_number, 2);
                }
                if file.path == "large.txt" {
                    assert_eq!(records[0].line_number, 1_100_001);
                }
                if file.path == "dense.txt" {
                    assert!(records.last().unwrap().column > 2000);
                    assert_eq!(records[0].column, 6);
                    for record in records {
                        for range in record.ranges {
                            let text: Vec<_> = record.line_text.encode_utf16().collect();
                            assert_eq!(
                                String::from_utf16(&text[range.start..range.end]).unwrap(),
                                "needle"
                            );
                        }
                    }
                }
            }
        }
        assert_eq!(file_count, final_state.total_files);
        assert_eq!(task.issues(0, 20).unwrap()[0].path, "unsupported.txt");
        let bytes: u64 = std::fs::read_dir(task.dir.path())
            .unwrap()
            .map(|e| e.unwrap().metadata().unwrap().len())
            .sum();
        eprintln!(
            "FULL_SEARCH_SAMPLE elapsed_ms={:.2} matches={} temp_bytes={bytes}",
            started.elapsed().as_secs_f64() * 1000.,
            final_state.total_matches
        );
    }

    #[test]
    fn full_search_cancel_retains_pages_and_old_id_cannot_cancel_replacement() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("many.txt"), "needle\n".repeat(300_000)).unwrap();
        let sessions = SearchSessions::default();
        let (progress_tx, progress_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let mut_once = Mutex::new(Some(resume_rx));
        let id = sessions
            .start("test", root.path().into(), options(), move |p| {
                if p.state != "running" {
                    done_tx.send(p).unwrap();
                } else if p.total_matches > 0 {
                    if let Some(resume) = mut_once.lock().unwrap().take() {
                        progress_tx.send(p).unwrap();
                        resume.recv_timeout(Duration::from_secs(10)).unwrap();
                    }
                }
            })
            .unwrap();
        let progress = progress_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(progress.total_matches > 0);
        let old = sessions.get("test", &id).unwrap();
        let old_dir = old.dir.path().to_path_buf();
        let stopped_at = Instant::now();
        old.cancel();
        resume_tx.send(()).unwrap();
        let stopped = done_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        let cancel_ms = stopped_at.elapsed().as_secs_f64() * 1000.;
        assert_eq!(stopped.state, "stopped");
        assert!(stopped.total_matches >= progress.total_matches);
        assert!(!old.matches(0, 0, 128).unwrap().is_empty());
        let (tx, rx) = mpsc::channel();
        let mut next = options();
        next.query = "absent".into();
        let new_id = sessions
            .start("test", root.path().into(), next, move |p| {
                if p.state != "running" {
                    tx.send(p).unwrap();
                }
            })
            .unwrap();
        sessions.release("test", &id);
        assert!(sessions.get("test", &id).is_err());
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(10)).unwrap().state,
            "completed"
        );
        let new_task = sessions.get("test", &new_id).unwrap();
        let new_dir = new_task.dir.path().to_path_buf();
        sessions.close_workspace("test");
        drop(old);
        drop(new_task);
        assert!(!old_dir.exists());
        assert!(!new_dir.exists());
        eprintln!(
            "FULL_SEARCH_CANCEL_SAMPLE cancel_ms={:.2} partial_matches={}",
            cancel_ms, stopped.total_matches
        );
    }
}
