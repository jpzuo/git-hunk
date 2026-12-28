import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronUp, Folder, FolderOpen, Save, X } from "lucide-react";
import type { RepositoryApi } from "../api";
import type { FileEntry } from "../types";

export interface SaveAsDialogProps {
  workspace: string;
  api: RepositoryApi;
  initialName: string;
  onClose: () => void;
  /** 返回 exists 表示目标已存在且用户尚未确认覆盖。 */
  onSave: (targetPath: string, overwrite: boolean) => Promise<"saved" | "exists">;
}

function normalizeDirectory(raw: string): { value: string } | { error: string } {
  const normalized = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized) return { value: "" };
  if (/^[a-z]:/i.test(normalized) || normalized.startsWith("//")) {
    return { error: "请填写当前工作区内的相对目录，例如 src/components" };
  }
  const parts: string[] = [];
  for (const segment of normalized.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === ".." || segment.includes(":")) return { error: "保存目录不能包含上级目录或非法字符" };
    if (segment.replace(/[. ]+$/g, "").toLowerCase() === ".git") return { error: ".git 目录不可作为保存位置" };
    parts.push(segment);
  }
  return { value: parts.join("/") };
}

function validateFileName(raw: string): { value: string } | { error: string } {
  const value = raw.trim();
  if (!value) return { error: "请输入文件名" };
  if (value === "." || value === ".." || /[\\/:*?"<>|\0]/.test(value) || value.includes("/")) {
    return { error: "文件名不能包含路径分隔符或 : * ? \" < > | 等字符" };
  }
  if (value.replace(/[. ]+$/g, "").toLowerCase() === ".git") return { error: ".git 不是可保存的文件名" };
  return { value };
}

/**
 * 临时文件的另存位置选择器：可浏览并输入工作区内的目标目录，再指定文件名。
 * 真正的覆盖策略和文档迁移由调用方通过 onSave 完成。
 */
export function SaveAsDialog({ workspace, api, initialName, onClose, onSave }: SaveAsDialogProps) {
  const [directory, setDirectory] = useState("");
  const [directoryInput, setDirectoryInput] = useState("");
  const [fileName, setFileName] = useState(initialName);
  const [folders, setFolders] = useState<FileEntry[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [foldersError, setFoldersError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const requestRef = useRef(0);
  const aliveRef = useRef(true);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const normalizedDirectory = useMemo(() => normalizeDirectory(directoryInput), [directoryInput]);

  useEffect(() => {
    const request = ++requestRef.current;
    setFoldersLoading(true);
    setFoldersError(null);
    void api.readDir(directory || undefined).then((entries) => {
      if (request !== requestRef.current || !api.isCurrent()) return;
      setFolders(entries.filter((entry) => entry.is_dir).sort((a, b) => a.name.localeCompare(b.name)));
    }).catch((cause) => {
      if (request !== requestRef.current || !api.isCurrent()) return;
      setFolders([]);
      setFoldersError(String(cause));
    }).finally(() => {
      if (request === requestRef.current) setFoldersLoading(false);
    });
    return () => { requestRef.current++; };
  }, [api, directory]);

  useEffect(() => {
    aliveRef.current = true;
    nameInputRef.current?.focus();
    nameInputRef.current?.select();
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    setConflict(false);
    setError(null);
  }, [directoryInput, fileName]);

  const previewPath = normalizedDirectory && "value" in normalizedDirectory
    ? [normalizedDirectory.value, fileName.trim()].filter(Boolean).join("/")
    : fileName.trim();

  const selectFolder = useCallback((entry: FileEntry) => {
    setDirectory(entry.path);
    setDirectoryInput(entry.path);
  }, []);

  const goUp = useCallback(() => {
    const current = "value" in normalizedDirectory ? normalizedDirectory.value : directory;
    const parent = current.split("/").slice(0, -1).join("/");
    setDirectory(parent);
    setDirectoryInput(parent);
  }, [directory, normalizedDirectory]);

  const submit = useCallback(async (overwrite = false) => {
    if (saving) return;
    const dir = normalizeDirectory(directoryInput);
    if ("error" in dir) { setError(dir.error); return; }
    const name = validateFileName(fileName);
    if ("error" in name) { setError(name.error); return; }
    if (dir.value.split("/").filter(Boolean).join("/") !== directory) {
      // 用户手动输入了不同的目录：先同步选中目录并准备文件夹视图。
      setDirectory(dir.value);
    }
    const targetPath = dir.value ? `${dir.value}/${name.value}` : name.value;
    setSaving(true);
    setError(null);
    try {
      const result = await onSave(targetPath, overwrite);
      if (result === "exists" && aliveRef.current) setConflict(true);
    } catch (cause) {
      setConflict(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (aliveRef.current) setSaving(false);
    }
  }, [directory, directoryInput, fileName, onSave, saving]);

  return (
    <div
      className="modal-backdrop fixed inset-0 z-[1000] flex items-center justify-center bg-vsc-backdrop-strong p-5"
      role="dialog"
      aria-modal="true"
      aria-label="另存为"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!saving) onClose();
        }
      }}
    >
      <div className="flex w-full max-w-[520px] flex-col overflow-hidden rounded-[16px] border border-vsc-border-strong bg-vsc-elevated text-vsc-fg shadow-vsc-dialog">
        <div className="flex h-[44px] shrink-0 items-center justify-between border-b border-vsc-border px-4">
          <div className="flex items-center gap-2 text-[13px] font-medium">
            <Save size={14} className="text-vsc-fg-muted" />
            <span>另存临时文件</span>
          </div>
          <button
            type="button"
            aria-label="关闭另存为"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright"
            disabled={saving}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex flex-col gap-3 p-4">
          <div className="rounded-xl border border-vsc-border bg-vsc-inset px-3 py-2 text-[11.5px] text-vsc-fg-muted">
            <div className="text-[10.5px] uppercase tracking-wide text-vsc-fg-dim">保存到工作区</div>
            <div className="mt-1 break-all font-mono text-[11px] text-vsc-fg" title={workspace}>{workspace}</div>
          </div>

          <div>
            <label htmlFor="save-as-directory" className="mb-1.5 block text-[11.5px] font-medium text-vsc-fg">
              保存位置（工作区相对目录）
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                title="上一级目录"
                aria-label="上一级目录"
                disabled={!directory || saving}
                className="flex h-[28px] w-[28px] shrink-0 cursor-pointer items-center justify-center rounded-lg border border-vsc-border bg-vsc-input text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright disabled:cursor-default disabled:opacity-40"
                onClick={goUp}
              >
                <ChevronUp size={13} />
              </button>
              <div className="flex h-[28px] min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-vsc-border-strong bg-vsc-input px-2 focus-within:border-vsc-accent">
                <FolderOpen size={12} className="shrink-0 text-vsc-fg-dim" />
                <input
                  id="save-as-directory"
                  type="text"
                  value={directoryInput}
                  onChange={(event) => setDirectoryInput(event.target.value)}
                  placeholder="工作区根目录（可输入 src/components 等子目录）"
                  className="min-w-0 flex-1 border-none bg-transparent text-[12px] text-vsc-fg placeholder:text-vsc-fg-dim focus:outline-none"
                  disabled={saving}
                />
              </div>
            </div>
            <div className="mt-1 text-[10.5px] text-vsc-fg-dim">留空保存到根目录，或从下面选择文件夹：</div>
            <div className="mt-1.5 max-h-[116px] overflow-y-auto rounded-lg border border-vsc-border bg-vsc-inset p-1" aria-label="可保存的文件夹">
              {foldersLoading ? (
                <div className="px-2 py-2 text-[11px] text-vsc-fg-dim">正在读取文件夹…</div>
              ) : foldersError ? (
                <div className="px-2 py-2 text-[11px] text-vsc-danger-fg">读取文件夹失败，可直接输入目录</div>
              ) : folders.length === 0 ? (
                <div className="px-2 py-2 text-[11px] text-vsc-fg-dim">当前目录没有子文件夹</div>
              ) : (
                <>
                  {directory && (
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-2 rounded-md border-none bg-transparent px-2 py-1 text-left text-[11.5px] text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg-bright"
                      onClick={goUp}
                    >
                      <ChevronUp size={12} /> 返回上一级
                    </button>
                  )}
                  {folders.map((folder) => (
                    <button
                      key={folder.path}
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-2 rounded-md border-none bg-transparent px-2 py-1 text-left text-[11.5px] text-vsc-fg hover:bg-vsc-hover hover:text-vsc-fg-bright"
                      onClick={() => selectFolder(folder)}
                    >
                      <Folder size={12} className="shrink-0 text-vsc-fg-dim" />
                      <span className="truncate">{folder.name}</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="save-as-filename" className="mb-1.5 block text-[11.5px] font-medium text-vsc-fg">
              文件名
            </label>
            <input
              id="save-as-filename"
              ref={nameInputRef}
              type="text"
              value={fileName}
              onChange={(event) => setFileName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void submit(conflict);
                }
              }}
              placeholder="例如 notes.ts"
              className="h-[30px] w-full rounded-lg border border-vsc-border-strong bg-vsc-input px-2 text-[12px] text-vsc-fg placeholder:text-vsc-fg-dim focus:border-vsc-accent focus:outline-none"
              disabled={saving}
            />
          </div>

          <div className="rounded-lg bg-vsc-inset px-2.5 py-1.5 text-[11px] text-vsc-fg-muted">
            将保存到：
            <span className="ml-1 break-all font-mono text-vsc-fg" data-save-target>
              {previewPath || "（请输入文件名）"}
            </span>
          </div>

          {conflict && (
            <div role="alert" className="rounded-lg border border-vsc-warning/40 bg-vsc-warning-soft px-2.5 py-2 text-[11.5px] text-vsc-warning-fg">
              目标文件已存在。再次点击“覆盖保存”将替换该文件，原内容无法从应用内恢复。
            </div>
          )}
          {error && (
            <div role="alert" className="rounded-lg border border-vsc-danger/40 bg-vsc-danger-soft px-2.5 py-2 text-[11.5px] text-vsc-danger-fg">
              {error}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-vsc-border px-4 py-3">
          <button
            type="button"
            className="h-[28px] cursor-pointer rounded-lg border border-vsc-border bg-transparent px-3 text-[12px] text-vsc-fg hover:bg-vsc-hover disabled:cursor-wait disabled:opacity-60"
            disabled={saving}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-lg border-none bg-vsc-accent px-3 text-[12px] font-medium text-vsc-fg-on-accent hover:bg-vsc-accent-hover disabled:cursor-wait disabled:opacity-60"
            disabled={saving || !fileName.trim()}
            onClick={() => void submit(conflict)}
          >
            <Save size={12} />
            <span>{saving ? "正在保存…" : conflict ? "覆盖保存" : "保存"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
