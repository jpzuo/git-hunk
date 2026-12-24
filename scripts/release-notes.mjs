#!/usr/bin/env node
/**
 * 从 Git 提交历史生成发版说明。
 *
 * 本仓库的发版由 main 推送自动触发，绝大多数提交并不经过 Pull Request；
 * GitHub 默认按 PR 生成的 "What's Changed" 因此长期停留在 v0.2.0 的旧 PR 列表。
 * 这里改为直接读取「上一个版本 → 本次发版源提交」之间的提交，按 Conventional
 * Commit 前缀分组，生成 Release 正文。`publish` 会把同一段文字写进
 * latest.json 的 notes，应用内的更新弹窗与更新提示条读到的就是它。
 *
 * 用法：
 *   node scripts/release-notes.mjs                    # 预览下一次发版说明
 *   node scripts/release-notes.mjs --tag v0.2.29      # 指定版本名（仅影响差异链接）
 *   node scripts/release-notes.mjs --released v0.2.28 # 输出某个已发布版本的说明
 *   node scripts/release-notes.mjs --write            # 重新生成 CHANGELOG.md
 */

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_REPOSITORY = "jpzuo/git-hunk";

/** 分组顺序即 Release 正文中的出现顺序。未知前缀统一落到「其他更新」。 */
export const SECTION_ORDER = ["新功能", "问题修复", "优化改进", "文档与维护", "其他更新"];

const TYPE_SECTIONS = new Map([
  ["feat", "新功能"],
  ["fix", "问题修复"],
  ["perf", "优化改进"],
  ["refactor", "优化改进"],
  ["style", "优化改进"],
  ["docs", "文档与维护"],
  ["test", "文档与维护"],
  ["ci", "文档与维护"],
  ["build", "文档与维护"],
  ["chore", "文档与维护"],
]);

// 仅接受纯版本标签，避免误把 `latest` 之类的标签算进版本序列。
const VERSION_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CONVENTIONAL_SUBJECT = /^([A-Za-z][\w-]*)(?:\(([^)]*)\))?!?:\s*(.+)$/;
const RELEASE_COMMIT = /^chore(?:\([^)]*\))?:\s*release\s+v\d/i;
// GitHub / Git 生成的合并提交没有单独价值：真正的改动已在各自分支提交里。
// 保留手写的 `merge: ...` 一类提交，避免漏掉一次合并本身的摘要。
// 注意只匹配 `Merge ` 开头（自动合并都是 `Merge branch ...` / `Merge pull request ...`），
// 不能用 `\b`：那样会把小写的 `merge: ...` 也当成自动合并过滤掉。
const AUTO_MERGE_SUBJECT = /^Merge\s/i;

function git(args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  }).trim();
}

/** 解析 `type(scope)!: description`；不符合约定时保留整条主题。 */
export function parseCommitSubject(subject) {
  const text = String(subject ?? "").trim();
  const match = CONVENTIONAL_SUBJECT.exec(text);
  if (!match) {
    return { type: "", scope: "", description: text, conventional: false };
  }
  return {
    type: match[1].toLowerCase(),
    scope: match[2] ?? "",
    description: match[3].trim(),
    conventional: true,
  };
}

/** `chore: release vX.Y.Z` 是发版流水线自己产生的版本提交，不进入更新说明。 */
export function isReleaseCommit(subject) {
  return RELEASE_COMMIT.test(String(subject ?? "").trim());
}

/**
 * 分组规则：先看描述里的明确动作（「修复…」即使前缀写成 feat 也归入修复），
 * 再按 Conventional Commit 类型归组，最后为中文直述式提交兜底。
 */
export function sectionForDescription({ type = "", description = "" }) {
  if (/^(?:修复|修正|解决)/.test(description)) return "问题修复";
  const byType = TYPE_SECTIONS.get(type);
  if (byType) return byType;
  if (/^(?:新增|增加|支持|加入|实现)/.test(description)) return "新功能";
  if (/^(?:优化|完善|改进|重构)/.test(description)) return "优化改进";
  return "其他更新";
}

export function sectionForSubject(subject) {
  const parsed = parseCommitSubject(subject);
  return sectionForDescription(parsed);
}

/**
 * 把原始提交列表转换为带分组与描述的条目。
 * 过滤自动合并提交与 release 提交；重复与空主题直接跳过。
 */
export function buildEntries(commits) {
  const entries = [];
  for (const commit of commits ?? []) {
    const subject = String(commit?.subject ?? "").trim();
    if (!subject) continue;
    if (AUTO_MERGE_SUBJECT.test(subject)) continue;
    if (isReleaseCommit(subject)) continue;
    const parsed = parseCommitSubject(subject);
    entries.push({
      hash: String(commit.hash ?? "").trim(),
      subject,
      ...parsed,
      section: sectionForDescription(parsed),
    });
  }
  return entries;
}

/**
 * 渲染一段 Release 正文（Markdown）。
 *
 * 第一行是给更新提示条用的纯文本摘要，之后按分组列条目，最后附完整差异链接。
 * 调用方保证 commits 已经限定在当前版本范围内。
 */
export function renderReleaseNotes(commits, options = {}) {
  const { tag = null, previousTag = null, repository = DEFAULT_REPOSITORY } = options;
  const entries = buildEntries(commits);
  if (entries.length === 0) return "本版更新：仅版本号变更。";

  // 摘要优先展示用户可感知的改动；只有维护类提交时退回全部条目。
  const userFacing = SECTION_ORDER
    .filter((section) => section !== "文档与维护")
    .flatMap((section) => entries.filter((entry) => entry.section === section));
  const summarySource = userFacing.length > 0 ? userFacing : entries;
  const summary = summarySource.slice(0, 3).map((entry) => entry.description).join(" · ");
  const suffix = summarySource.length > 3 ? " 等" : "";
  const lines = [`本版更新（${entries.length} 项）：${summary}${suffix}`, ""];

  for (const section of SECTION_ORDER) {
    const items = entries.filter((entry) => entry.section === section);
    if (items.length === 0) continue;
    lines.push(`### ${section}`);
    for (const item of items) {
      lines.push(`- ${item.description}${item.hash ? `（${item.hash}）` : ""}`);
    }
    lines.push("");
  }

  if (previousTag && tag) {
    const compareUrl = `https://github.com/${repository}/compare/${previousTag}...${tag}`;
    lines.push(`**完整差异**：[${previousTag}...${tag}](${compareUrl})`);
  }

  return lines.join("\n").trimEnd();
}

/** 全部正式版本标签，按版本号升序（v:refname 的版本排序，不是字典序）。 */
export function listVersionTags() {
  const raw = git(["tag", "--list", "v*", "--sort=v:refname"]);
  return raw.split("\n").map((line) => line.trim()).filter((tag) => VERSION_TAG.test(tag));
}

/**
 * 按版本号取「上一个版本」。
 *
 * 不能依赖 `git tag --merged`：每次发版的版本提交只挂着标签、并不回写 main，
 * 所以上一个 tag 的提交不是后续 main 提交的祖先；它的父提交（Release-Source）
 * 才是。按照版本序列取相邻标签才与实际发版顺序一致。
 */
export function previousVersionTag(tag) {
  const tags = listVersionTags();
  if (!tag) return tags.length > 0 ? tags[tags.length - 1] : null;
  const index = tags.indexOf(tag);
  // 标签还没创建（本地预览下一版）时，上一个版本就是当前最高版本。
  if (index < 0) return tags.length > 0 ? tags[tags.length - 1] : null;
  if (index === 0) return null;
  return tags[index - 1];
}

/**
 * 版本标签对应的源提交。发版 CI 会创建只有一个版本号变更的版本提交，
 * 并把真正的源提交记录在标签说明的 `Release-Source:` 里。
 */
export function releaseSourceCommit(tag) {
  const tagRef = `refs/tags/${tag}`;
  let annotation = "";
  try {
    annotation = git(["for-each-ref", "--format=%(contents)", tagRef]);
  } catch {
    annotation = "";
  }
  const recorded = /^Release-Source:\s*([0-9a-f]{7,40})\s*$/m.exec(annotation);
  if (recorded) return git(["rev-parse", "--verify", `${recorded[1]}^{commit}`]);

  const commit = git(["rev-parse", "--verify", `${tag}^{commit}`]);
  const subject = git(["log", "-1", "--format=%s", commit]);
  // 没有标签说明的旧版本：若是 release 版本提交，则取它的父提交作为源提交。
  if (isReleaseCommit(subject)) return git(["rev-parse", "--verify", `${commit}^`]);
  return commit;
}

/** 读取一个提交范围内的提交（含手写的 merge 摘要，自动 Merge 提交在渲染时过滤）。 */
export function collectCommits(to = "HEAD", from = null) {
  const range = from ? `${from}..${to}` : to;
  const raw = git(["log", "--format=%h%x1f%s%x1e", range]);
  if (!raw) return [];
  return raw
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const separator = record.indexOf("\x1f");
      if (separator < 0) return { hash: "", subject: record };
      return {
        hash: record.slice(0, separator).trim(),
        subject: record.slice(separator + 1).trim(),
      };
    });
}

/**
 * 为「尚未打标签的下一版」或给定版本名生成说明。
 * 默认取最新版本标签之后到 HEAD 的提交，用于本地预览。
 */
export function generateReleaseNotes(options = {}) {
  const {
    to = "HEAD",
    tag = null,
    previousTag = undefined,
    repository = DEFAULT_REPOSITORY,
  } = options;
  const previous = previousTag === undefined ? previousVersionTag(tag) : previousTag;
  const commits = collectCommits(to, previous);
  return {
    tag,
    previousTag: previous,
    commits,
    text: renderReleaseNotes(commits, { tag, previousTag: previous, repository }),
  };
}

/** 为已存在的版本标签生成说明（从它的 Release-Source 到上一个版本）。 */
export function generateNotesForTag(tag, options = {}) {
  if (!VERSION_TAG.test(tag)) throw new Error(`不是合法的版本标签：${tag}`);
  const repository = options.repository ?? DEFAULT_REPOSITORY;
  const sourceCommit = releaseSourceCommit(tag);
  const previousTag = previousVersionTag(tag);
  const commits = collectCommits(sourceCommit, previousTag);
  const date = git(["log", "-1", "--format=%cs", sourceCommit]);
  return {
    tag,
    sourceCommit,
    previousTag,
    date,
    commits,
    text: renderReleaseNotes(commits, { tag, previousTag, repository }),
  };
}

/**
 * 生成仓库内 CHANGELOG.md 的完整内容：未发布区段 + 所有正式版本（新→旧）。
 */
export function generateChangelog(options = {}) {
  const repository = options.repository ?? DEFAULT_REPOSITORY;
  const tags = listVersionTags();
  const latestTag = tags.length > 0 ? tags[tags.length - 1] : null;

  const lines = [
    "# 更新日志",
    "",
    "> 本文件由 Git 提交自动生成，请勿手工编辑；重新生成：`node scripts/release-notes.mjs --write`。",
    "> 每个版本的 GitHub Release 正文与应用内更新说明（`latest.json` 的 `notes`）使用同一套生成规则。",
    "",
  ];

  // 未发布区段默认不带差异链接（HEAD 不是 GitHub 上可比较的 ref）。
  const pending = collectCommits("HEAD", latestTag).filter((commit) => !isReleaseCommit(commit.subject));
  if (buildEntries(pending).length > 0) {
    lines.push(`## 未发布（基于 ${latestTag ?? "初始提交"} 之后）`, "");
    lines.push(renderReleaseNotes(pending), "");
  }

  for (const tag of [...tags].reverse()) {
    const notes = generateNotesForTag(tag, { repository });
    lines.push(`## ${tag}（${notes.date}）`, "", notes.text, "");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function usage() {
  return [
    "用法：node scripts/release-notes.mjs [选项]",
    "",
    "  （无参数）               预览最新标签之后到 HEAD 的更新说明",
    "  --tag vX.Y.Z             指定版本名，仅影响末尾的差异链接",
    "  --released vX.Y.Z        输出某个已发布版本的更新说明",
    "  --write                  重新生成仓库根目录的 CHANGELOG.md",
    "  --repo owner/name        覆盖仓库名（默认 jpzuo/git-hunk）",
    "  -h, --help               显示本帮助",
  ].join("\n");
}

function parseArgs(argv) {
  const options = { tag: null, released: null, write: false, help: false, repository: DEFAULT_REPOSITORY };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write") options.write = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--tag") options.tag = argv[++index] ?? null;
    else if (arg === "--released") options.released = argv[++index] ?? null;
    else if (arg === "--repo") options.repository = argv[++index] ?? DEFAULT_REPOSITORY;
    else throw new Error(`未知参数：${arg}\n\n${usage()}`);
  }
  return options;
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  const invoked = resolve(entry);
  return process.platform === "win32"
    ? self.toLowerCase() === invoked.toLowerCase()
    : self === invoked;
}

if (invokedDirectly()) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log(usage());
    } else if (options.write) {
      const path = resolve(root, "CHANGELOG.md");
      writeFileSync(path, generateChangelog({ repository: options.repository }));
      console.log(`已生成 ${path}（${listVersionTags().length} 个版本）。`);
    } else if (options.released) {
      console.log(generateNotesForTag(options.released, { repository: options.repository }).text);
    } else {
      console.log(
        generateReleaseNotes({ to: "HEAD", tag: options.tag, repository: options.repository }).text,
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
