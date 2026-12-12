import { invoke } from "@tauri-apps/api/core";
export interface DiskDocument { path: string; content: string | null; version: string; exists: boolean; read_only_reason: string | null }
export const documentIO = {
  read: (workspace: string, path: string) => invoke<DiskDocument>("repo_read_text_document", { workspace, path }),
  save: (workspace: string, path: string, content: string, expectedVersion: string, recreate = false) =>
    invoke<{ saved: boolean; document: DiskDocument }>("repo_save_text_document", { workspace, path, content, expectedVersion, recreate }),
};
