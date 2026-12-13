use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::error::{AppError, AppResult};

#[derive(Default)]
struct Job {
    workspace: String,
    cancelled: Arc<AtomicBool>,
}

#[derive(Default)]
pub(crate) struct StatisticsJobs {
    sequence: AtomicU64,
    jobs: Mutex<HashMap<String, Job>>,
    active: Mutex<HashMap<String, String>>,
}

impl StatisticsJobs {
    pub(crate) fn start(&self, workspace: &str) -> AppResult<(String, Arc<AtomicBool>)> {
        let id = format!(
            "stats-{}",
            self.sequence.fetch_add(1, Ordering::Relaxed) + 1
        );
        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| AppError::State("statistics jobs poisoned".into()))?;
        let mut active = self
            .active
            .lock()
            .map_err(|_| AppError::State("statistics jobs poisoned".into()))?;
        if let Some(previous) = active.remove(workspace) {
            if let Some(job) = jobs.remove(&previous) {
                job.cancelled.store(true, Ordering::SeqCst);
            }
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        jobs.insert(
            id.clone(),
            Job {
                workspace: workspace.to_owned(),
                cancelled: cancelled.clone(),
            },
        );
        active.insert(workspace.to_owned(), id.clone());
        Ok((id, cancelled))
    }

    pub(crate) fn cancel(&self, workspace: &str, request_id: &str) -> AppResult<()> {
        let jobs = self
            .jobs
            .lock()
            .map_err(|_| AppError::State("statistics jobs poisoned".into()))?;
        if let Some(job) = jobs
            .get(request_id)
            .filter(|job| job.workspace == workspace)
        {
            job.cancelled.store(true, Ordering::SeqCst);
        }
        Ok(())
    }

    pub(crate) fn cancel_workspace(&self, workspace: &str) -> AppResult<()> {
        let active = self
            .active
            .lock()
            .map_err(|_| AppError::State("statistics jobs poisoned".into()))?;
        let id = active.get(workspace).cloned();
        drop(active);
        if let Some(id) = id {
            self.cancel(workspace, &id)?;
        }
        Ok(())
    }

    pub(crate) fn finish(&self, workspace: &str, request_id: &str) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(request_id);
        }
        if let Ok(mut active) = self.active.lock() {
            if active.get(workspace).is_some_and(|id| id == request_id) {
                active.remove(workspace);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replacing_or_cancelling_a_job_only_targets_its_identifier() {
        let jobs = StatisticsJobs::default();
        let (old, old_cancel) = jobs.start("repo").unwrap();
        let (current, current_cancel) = jobs.start("repo").unwrap();
        assert!(old_cancel.load(Ordering::SeqCst));
        jobs.cancel("repo", &old).unwrap();
        assert!(!current_cancel.load(Ordering::SeqCst));
        jobs.cancel("other", &current).unwrap();
        assert!(!current_cancel.load(Ordering::SeqCst));
        jobs.cancel("repo", &current).unwrap();
        assert!(current_cancel.load(Ordering::SeqCst));
        jobs.finish("repo", &old);
        let (next, _) = jobs.start("repo").unwrap();
        assert_ne!(next, current);
    }
}
