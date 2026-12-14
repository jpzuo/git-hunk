/**
 * 资源管理器的操作规则（纯函数，便于单测）。
 *
 * 这些规则照抄 VS Code 的 `ExplorerController` 与 `ResourceSet` 语义：
 * - 新建/粘贴的落点由"焦点条目"推导：目录 → 目录内部，文件 → 其父目录，空白 → 根；
 * - 重名复制生成 `名称 (1).ext` 风格的新名字；
 * - 文件名主干用于内联编辑框的默认选中范围（不含扩展名，`a.b.txt` 只选 `a.b`）。
 */

import type { FileEntry } from "../types";

/** Windows 不允许的字符；同时覆盖 `:`（NTFS 数据流）与路径分隔符。 */
const ILLEGAL_CHARS = /[\\/:*?"<>|]/;
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/** 父目录的相对路径（根目录返回空串）。 */
export function parentPath(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

export function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** 内联编辑框默认选中的范围：文件名主干，不含扩展名。 */
export function stemLength(name: string): number {
  const index = name.lastIndexOf(".");
  return index > 0 ? index : name.length;
}

export interface NameCheck {
  ok: boolean;
  reason?: string;
}

/** 校验用户输入的名称（单个路径段）。`siblings` 用于重名检查，`ignore` 用于重命名自身。 */
export function validateName(name: string, siblings: string[] = [], ignore?: string): NameCheck {
  if (!name.trim()) return { ok: false, reason: "名称不能为空" };
  if (name === "." || name === "..") return { ok: false, reason: "名称不能是 . 或 .." };
  if (ILLEGAL_CHARS.test(name)) {
    return { ok: false, reason: '名称不能包含下列字符: \\ / : * ? " < > |' };
  }
  if (/[\u0000-\u001f]/.test(name)) return { ok: false, reason: "名称不能包含控制字符" };
  if (/[. ]$/.test(name)) return { ok: false, reason: "名称不能以空格或点结尾" };
  if (RESERVED_NAMES.test(name.split(".")[0])) {
    return { ok: false, reason: `"${name}" 是系统保留名称` };
  }
  if (name.toLowerCase() === ".git") return { ok: false, reason: "不允许创建 .git" };
  if (ignore !== undefined && name === ignore) return { ok: true };
  const lower = name.toLowerCase();
  if (siblings.some((sibling) => sibling.toLowerCase() === lower)) {
    return { ok: false, reason: "同名文件或文件夹已存在" };
  }
  return { ok: true };
}

/**
 * 在已存在的名字集合中为 `name` 找一个不冲突的名字：
 * `a.txt` → `a (1).txt`，`Makefile` → `Makefile (1)`。
 */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const existing = new Set(Array.from(taken, (value) => value.toLowerCase()));
  if (!existing.has(name.toLowerCase())) return name;
  const index = name.lastIndexOf(".");
  const stem = index > 0 ? name.slice(0, index) : name;
  const ext = index > 0 ? name.slice(index) : "";
  for (let suffix = 1; suffix < 10_000; suffix++) {
    const candidate = `${stem} (${suffix})${ext}`;
    if (!existing.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem} (copy)${ext}`;
}

/**
 * 新建/粘贴的目标目录：选中条目是文件夹 → 进入文件夹；
 * 选中条目是文件 → 落到其父目录；没有选中或选中多项 → 根目录。
 */
export function destinationDir(entries: FileEntry[]): string {
  if (entries.length !== 1) return "";
  const only = entries[0];
  return only.is_dir ? only.path : parentPath(only.path);
}

/** 拖放落点：文件夹行 → 进入该文件夹；文件行 → 其父目录；空白 → 根。 */
export function dropDirectory(entry: FileEntry | null): string {
  if (!entry) return "";
  return entry.is_dir ? entry.path : parentPath(entry.path);
}

/** 判断 `path` 是否位于 `ancestor` 内部（或相等）。 */
export function isInside(path: string, ancestor: string): boolean {
  if (!ancestor) return true;
  return path === ancestor || path.startsWith(`${ancestor}/`);
}

/** 全部来源都已位于目标目录：移动是空操作（VS Code 同样直接忽略）。 */
export function isSameDirectoryMove(paths: string[], destDir: string): boolean {
  const dest = normalizePath(destDir);
  return paths.length > 0 && paths.every((path) => parentPath(normalizePath(path)) === dest);
}

/** 目标目录是来源自身或其子目录：不允许移动/复制。 */
export function isInvalidMoveTarget(paths: string[], destDir: string): boolean {
  const dest = normalizePath(destDir);
  return paths.some((path) => isInside(dest, normalizePath(path)));
}

/**
 * 目标目录中是否已存在与来源同名的条目（大小写不敏感）。
 * 同目录的条目不算冲突：那属于"原地移动"，会被后端直接跳过。
 */
export function hasNameConflict(
  paths: string[],
  destDir: string,
  siblingNames: Iterable<string>,
): boolean {
  const dest = normalizePath(destDir);
  const taken = new Set(Array.from(siblingNames, (name) => name.toLowerCase()));
  return paths.some((path) => {
    const source = normalizePath(path);
    if (parentPath(source) === dest) return false;
    return taken.has(baseName(source).toLowerCase());
  });
}

/** 内部拖动/剪贴板的相对路径 → `rel:` 来源标识（与后端约定一致）。 */
export function toSourceToken(path: string): string {
  return `rel:${normalizePath(path)}`;
}

/** 外部绝对路径 → `abs:` 来源标识。 */
export function toAbsoluteToken(path: string): string {
  return `abs:${path}`;
}
