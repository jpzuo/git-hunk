import { useCallback, useRef, useState } from "react";
import type { RepositoryApi } from "../api";

function useRepositoryList<T>(
  api: RepositoryApi,
  fetch: (client: RepositoryApi) => Promise<T[]>,
  onError: (error: unknown) => void,
) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    setLoading(true);
    try {
      const result = await fetch(api);
      if (api.isCurrent() && request === sequence.current) setItems(result);
      return result;
    } catch (error) {
      if (api.isCurrent() && request === sequence.current) onError(error);
      return [];
    } finally {
      if (api.isCurrent() && request === sequence.current) setLoading(false);
    }
  }, [api, fetch, onError]);
  return { items, setItems, loading, load };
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
  return {
    branches: branchList.items,
    setBranches: branchList.setItems,
    branchesLoading: branchList.loading,
    loadBranches: branchList.load,
    stashes: stashList.items,
    setStashes: stashList.setItems,
    stashesLoading: stashList.loading,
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
