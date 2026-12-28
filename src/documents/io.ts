import { invoke } from "@tauri-apps/api/core";
export interface DiskDocument { path: string; content: string | null; version: string; exists: boolean; read_only_reason: string | null }
export interface SaveResult { saved: boolean; document: DiskDocument }
export interface SaveAsResult { saved: boolean; conflict: "exists" | "changed" | null; document: DiskDocument }
export const documentIO = {
  read: (workspace: string, path: string) => invoke<DiskDocument>("repo_read_text_document", { workspace, path }),
  save: (workspace: string, path: string, content: string, expectedVersion: string, recreate = false) =>
    invoke<SaveResult>("repo_save_text_document", { workspace, path, content, expectedVersion, recreate }),
  /** 另存到工作区相对路径；`overwrite` 为 false 时目标存在会返回 conflict:"exists" 而不是写入。 */
  saveAs: (workspace: string, path: string, content: string, overwrite = false) =>
    invoke<SaveAsResult>("repo_save_text_document_as", { workspace, path, content, overwrite }),
};
