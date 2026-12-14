import { describe, expect, it } from "vitest";
import {
  baseName,
  destinationDir,
  dropDirectory,
  hasNameConflict,
  isInside,
  isInvalidMoveTarget,
  isSameDirectoryMove,
  joinPath,
  parentPath,
  stemLength,
  toAbsoluteToken,
  toSourceToken,
  uniqueName,
  validateName,
} from "../explorerActions";
import type { FileEntry } from "../../types";

const entry = (path: string, is_dir = false): FileEntry => ({
  name: baseName(path),
  path,
  is_dir,
  is_markdown: false,
  is_image: false,
  size: 0,
});

describe("explorer path helpers", () => {
  it("derives parents, names and stems", () => {
    expect(parentPath("a/b/c.txt")).toBe("a/b");
    expect(parentPath("c.txt")).toBe("");
    expect(joinPath("", "c.txt")).toBe("c.txt");
    expect(joinPath("a/b", "c.txt")).toBe("a/b/c.txt");
    expect(baseName("a/b/c.txt")).toBe("c.txt");
    expect(stemLength("c.txt")).toBe(1);
    expect(stemLength("a.b.txt")).toBe(3);
    expect(stemLength("Makefile")).toBe(8);
    expect(stemLength(".gitignore")).toBe(10);
  });

  it("validates names using Windows rules", () => {
    expect(validateName("ok.txt").ok).toBe(true);
    expect(validateName("子目录 名称").ok).toBe(true);
    expect(validateName(".gitignore").ok).toBe(true);
    expect(validateName("").reason).toContain("不能为空");
    expect(validateName("   ").reason).toContain("不能为空");
    expect(validateName("..").ok).toBe(false);
    expect(validateName("a/b").ok).toBe(false);
    expect(validateName("a\\b").ok).toBe(false);
    expect(validateName("a:b").ok).toBe(false);
    expect(validateName("con").reason).toContain("保留");
    expect(validateName("nul.txt").ok).toBe(false);
    expect(validateName("trail.").reason).toContain("空格或点");
    expect(validateName("end ").ok).toBe(false);
    expect(validateName(".git").ok).toBe(false);
    expect(validateName("existing.txt", ["Existing.TXT"]).ok).toBe(false);
    // 重命名自身不算冲突。
    expect(validateName("existing.txt", ["existing.txt"], "existing.txt").ok).toBe(true);
  });

  it("generates VS Code style duplicate names", () => {
    expect(uniqueName("a.txt", [])).toBe("a.txt");
    expect(uniqueName("a.txt", ["a.txt"])).toBe("a (1).txt");
    expect(uniqueName("a.txt", ["a.txt", "a (1).txt"])).toBe("a (2).txt");
    expect(uniqueName("Makefile", ["makefile"])).toBe("Makefile (1)");
  });

  it("derives create and drop targets", () => {
    expect(destinationDir([])).toBe("");
    expect(destinationDir([entry("src", true)])).toBe("src");
    expect(destinationDir([entry("src/a.ts")])).toBe("src");
    expect(destinationDir([entry("src"), entry("b.ts")])).toBe("");
    expect(dropDirectory(null)).toBe("");
    expect(dropDirectory(entry("src", true))).toBe("src");
    expect(dropDirectory(entry("src/a.ts"))).toBe("src");
    expect(isInside("src/a.ts", "src")).toBe(true);
    expect(isInside("src", "src")).toBe(true);
    expect(isInside("srcx", "src")).toBe(false);
    expect(isInside("a", "")).toBe(true);
  });

  it("builds backend source tokens", () => {
    expect(toSourceToken("src\\a.ts")).toBe("rel:src/a.ts");
    expect(toAbsoluteToken("C:\\tmp\\a.ts")).toBe("abs:C:\\tmp\\a.ts");
  });

  it("rejects self/nested moves and detects no-op moves", () => {
    expect(isInvalidMoveTarget(["src"], "src")).toBe(true);
    expect(isInvalidMoveTarget(["src"], "src/nested")).toBe(true);
    expect(isInvalidMoveTarget(["src/a.ts"], "src")).toBe(false);
    expect(isInvalidMoveTarget(["src"], "srcx")).toBe(false);
    expect(isInvalidMoveTarget(["src"], "")).toBe(false);

    expect(isSameDirectoryMove(["src/a.ts"], "src")).toBe(true);
    expect(isSameDirectoryMove(["src/a.ts"], "")).toBe(false);
    expect(isSameDirectoryMove([], "")).toBe(false);
  });

  it("detects name conflicts in the destination directory", () => {
    expect(hasNameConflict(["file.ts"], "src", ["main.rs"])).toBe(false);
    expect(hasNameConflict(["file.ts"], "src", ["File.TS"])).toBe(true);
    // 原地移动不算冲突。
    expect(hasNameConflict(["src/file.ts"], "src", ["file.ts"])).toBe(false);
  });
});
