import { useCallback, useRef, useState, type SetStateAction } from "react";
import type { RepositoryApi } from "../api";

function useRepositoryList<T>(
  api: RepositoryApi,
  fetch: (client: RepositoryApi) => Promise<T[]>,
  onError: (error: unknown) => void,
) {
  const [items, setRawItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);
  const loaded = useRef<{ client: RepositoryApi; value: T[] } | null>(null);
  const pending = useRef<{ client: RepositoryApi; promise: Promise<T[]> } | null>(null);
  const invalidate = useCallback(() => {
    sequence.current++; loaded.current = null; pending.current = null; setLoading(false);
  }, []);
  const setItems = useCallback((value: SetStateAction<T[]>) => { invalidate(); setRawItems(value); }, [invalidate]);
  // Explicit reloads after writes always start a new request.
  const load = useCallback(() => {
    const request = ++sequence.current;
    setLoading(true);
    const current = { client: api, promise: (async () => {
      try {
        const result = await fetch(api);
        if (api.isCurrent() && request === sequence.current) {
          loaded.current = { client: api, value: result }; setRawItems(result);
        }
        return result;
      } catch (error) {
        if (api.isCurrent() && request === sequence.current) onError(error);
        return [];
      } finally {
        if (api.isCurrent() && request === sequence.current) setLoading(false);
      }
    })() };
    pending.current = current;
    void current.promise.finally(() => { if (pending.current === current) pending.current = null; });
    return current.promise;
  }, [api, fetch, onError]);
  const ensure = useCallback(() => {
    if (loaded.current?.client === api) return Promise.resolve(loaded.current.value);
    if (pending.current?.client === api) return pending.current.promise;
    return load();
  }, [api, load]);
  return { items, setItems, loading, load, ensure, invalidate, loaded: loaded.current?.client === api };
}

const branches = (api: RepositoryApi) => api.branches();
const stashes = (api: RepositoryApi) => api.stashes();
const tags = (api: RepositoryApi) => api.tags();
const scripts = (api: RepositoryApi) => api.discoverScripts();

export function useRepositoryLists(
  api: RepositoryApi,
  onError: (error: unknown) => void,
) {
  const branchList = useRepositoryList(api, branches, onError);
  const stashList = useRepositoryList(api, stashes, onError);
  const tagList = useRepositoryList(api, tags, onError);
  const scriptList = useRepositoryList(api, scripts, onError);
  const invalidateLists = useCallback(() => {
    branchList.invalidate(); stashList.invalidate(); tagList.invalidate(); scriptList.invalidate();
  }, [branchList.invalidate, stashList.invalidate, tagList.invalidate, scriptList.invalidate]);
  return {
    invalidateLists,
    ensureBranches: branchList.ensure,
    ensureStashes: stashList.ensure,
    ensureTags: tagList.ensure,
    ensureScripts: scriptList.ensure,
    branches: branchList.items,
    setBranches: branchList.setItems,
    branchesLoading: branchList.loading,
    loadBranches: branchList.load,
    stashes: stashList.items,
    setStashes: stashList.setItems,
    stashesLoading: stashList.loading,
    stashesLoaded: stashList.loaded,
    loadStashes: stashList.load,
    tags: tagList.items,
    setTags: tagList.setItems,
    tagsLoading: tagList.loading,
    loadTags: tagList.load,
    scriptGroups: scriptList.items,
    setScriptGroups: scriptList.setItems,
    scriptsLoading: scriptList.loading,
    loadScripts: scriptList.load,
  };
}
