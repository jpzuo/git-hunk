import { useCallback, useEffect, useRef, useState } from "react";
import type { RepositoryApi } from "../api";
import type { ContentSearchFile, ContentSearchOptions, ContentSearchProgress } from "../types";

/** A search owns its result files until clear, replacement or unmount. */
export function useContentSearch(api: RepositoryApi) {
  const [progress, setProgress] = useState<ContentSearchProgress | null>(null);
  const [files, setFiles] = useState<ContentSearchFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const generation = useRef(0);
  const current = useRef<{ id: string | null; stop: boolean; api: RepositoryApi; publishTimer: number | null } | null>(null);

  const clear = useCallback(() => {
    generation.current++;
    const old = current.current;
    current.current = null;
    if (old?.publishTimer != null) window.clearTimeout(old.publishTimer);
    if (old?.id) void old.api.releaseContentSearch(old.id).catch(() => {});
    setProgress(null);
    setFiles([]);
    setError(null);
    setStarting(false);
  }, []);

  useEffect(() => {
    setProgress(null); setFiles([]); setError(null); setStarting(false);
    return () => {
      generation.current++;
      const old = current.current;
      current.current = null;
      if (old?.publishTimer != null) window.clearTimeout(old.publishTimer);
      if (old?.id) void old.api.releaseContentSearch(old.id).catch(() => {});
    };
  }, [api]);

  const start = useCallback(async (options: ContentSearchOptions) => {
    clear();
    const seq = generation.current;
    const task = { id: null as string | null, stop: false, api, publishTimer: null as number | null };
    current.current = task;
    setStarting(true);
    let wanted: ContentSearchProgress | null = null;
    let reading = false;
    let readVersion = 0;
    const metadata = new Map<number, ContentSearchFile>();
    let dirty = false;
    let published = false;
    let finished = false;
    let publishedAt = 0;
    const publish = () => {
      if (task.publishTimer !== null) { window.clearTimeout(task.publishTimer); task.publishTimer = null; }
      if (seq !== generation.current || !dirty) return;
      setFiles(Array.from(metadata.values()));
      dirty = false;
      published = true;
      publishedAt = performance.now();
    };
    const schedulePublish = (lastPage: boolean) => {
      if (!dirty) return;
      if ((!published && metadata.size > 0) || (finished && lastPage)) { publish(); return; }
      if (task.publishTimer === null) task.publishTimer = window.setTimeout(publish, Math.max(0, 200 - (performance.now() - publishedAt)));
    };
    // Compact file metadata is retained for layout/navigation; match pages live in
    // the virtual list's bounded cache. Only one metadata refresh runs at a time.
    const refreshFiles = async () => {
      if (reading) return;
      reading = true;
      try {
        while (wanted && seq === generation.current) {
          const snapshot = wanted;
          wanted = null;
          let offset = 0;
          for (;;) {
            const page = await api.contentSearchFiles(snapshot.search_id, offset, 128, readVersion);
            if (seq !== generation.current) return;
            for (const file of page) {
              if (file.record_count === 0) dirty = metadata.delete(file.id) || dirty;
              else {
                const old = metadata.get(file.id);
                if (!old || old.record_count !== file.record_count || old.match_count !== file.match_count) {
                  metadata.set(file.id, file);
                  dirty = true;
                }
              }
            }
            schedulePublish(false);
            if (page.length < 128) break;
            offset = page[page.length - 1].id + 1;
          }
          readVersion = snapshot.version;
          schedulePublish(true);
        }
      } catch (error) {
        if (seq === generation.current) setError(String(error));
      } finally { reading = false; }
    };
    try {
      const id = await api.startContentSearch(options, event => {
        if (seq !== generation.current || !api.isCurrent()) return;
        task.id = event.search_id;
        if (event.state !== "running") { finished = true; publish(); }
        if (task.stop && event.state === "running") void api.cancelContentSearch(event.search_id).catch(() => {});
        setProgress(old => old && old.version > event.version ? old : event);
        setStarting(false);
        if (event.error) setError(event.error);
        wanted = event;
        void refreshFiles();
      });
      task.id = id;
      if (seq !== generation.current) {
        await api.releaseContentSearch(id);
      } else if (task.stop) {
        await api.cancelContentSearch(id);
      }
    } catch (error) {
      if (seq === generation.current) { setError(String(error)); setStarting(false); }
    }
  }, [api, clear]);

  const stop = useCallback(() => {
    const task = current.current;
    if (!task) return;
    task.stop = true;
    const seq = generation.current;
    if (task.id) void task.api.cancelContentSearch(task.id).catch(error => { if (seq === generation.current) setError(String(error)); });
  }, []);

  return { progress, files, error, loading: starting || progress?.state === "running", start, stop, clear };
}
