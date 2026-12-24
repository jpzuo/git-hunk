#!/usr/bin/env node
/**
 * 发版说明生成器的自检（纯本地，不需要网络或凭据）。
 *
 * 背景：GitHub 按 PR 自动生成的 "What's Changed" 在本仓库长期只有 v0.2.0 的
 * 两条旧 PR，所有版本的更新说明都没有变化。现在改用 Git 提交历史生成；这里
 * 锁住分类规则、过滤规则，以及从真实标签历史读出的结果。
 *
 * 用法：node scripts/verify-release-notes.mjs
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildEntries,
  generateChangelog,
  generateNotesForTag,
  generateReleaseNotes,
  isReleaseCommit,
  parseCommitSubject,
  previousVersionTag,
  renderReleaseNotes,
  sectionForSubject,
} from "./release-notes.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
const ok = (message) => console.log(`  PASS ${message}`);
const bad = (message) => {
  console.error(`  FAIL ${message}`);
  failures += 1;
};
const check = (condition, message) => (condition ? ok(message) : bad(message));

export function selfTest() {
  console.log("== 提交主题解析 ==");
  {
    const feat = parseCommitSubject("feat(history): 支持按时间范围统计作者提交");
    check(feat.type === "feat" && feat.scope === "history" && feat.description === "支持按时间范围统计作者提交", "解析 feat(scope): 描述");
    const fix = parseCommitSubject("fix: 修复同步失败");
    check(fix.type === "fix" && fix.scope === "" && fix.description === "修复同步失败", "解析无 scope 的 fix");
    const plain = parseCommitSubject("优化系统");
    check(!plain.conventional && plain.description === "优化系统", "非约定提交保留原始主题");
    check(isReleaseCommit("chore: release v0.2.28"), "识别 release 版本提交");
    check(!isReleaseCommit("fix: 修复 v0.2.28 回归"), "普通修复提交不误判为 release");
  }

  console.log("== 分组与过滤 ==");
  {
    check(sectionForSubject("feat: 亮色主题") === "新功能", "feat → 新功能");
    check(sectionForSubject("feat(功能修复): 修复代码高亮慢问题") === "问题修复", "描述以「修复」开头时优先归入问题修复");
    check(sectionForSubject("fix(scope): 修正储藏范围") === "问题修复", "fix → 问题修复");
    check(sectionForSubject("perf: optimize editor") === "优化改进", "perf → 优化改进");
    check(sectionForSubject("style(ui): 微调间距") === "优化改进", "style → 优化改进");
    check(sectionForSubject("docs: 添加贡献指南") === "文档与维护", "docs → 文档与维护");
    check(sectionForSubject("新增复制文件能力") === "新功能", "中文直述「新增」兜底为新功能");
    check(sectionForSubject("优化系统") === "优化改进", "中文直述「优化」兜底为优化改进");
    check(sectionForSubject("终端") === "其他更新", "无法归类的提交保留为其他更新");

    const entries = buildEntries([
      { hash: "1111111", subject: "chore: release v0.2.28" },
      { hash: "2222222", subject: "Merge branch 'refs/heads/feature/x' into 'main'" },
      { hash: "3333333", subject: "merge: 合并提交统计并保留项目快照" },
      { hash: "4444444", subject: "feat: 亮色主题" },
    ]);
    check(entries.length === 2, "过滤 release 提交与自动 Merge 提交");
    check(entries.some((entry) => entry.subject.startsWith("merge:")), "保留手写 merge 摘要");
  }

  console.log("== Release 正文渲染 ==");
  {
    const text = renderReleaseNotes(
      [
        { hash: "aaaaaaa", subject: "feat: 亮色主题" },
        { hash: "bbbbbbb", subject: "fix: 修复高亮慢" },
        { hash: "ccccccc", subject: "docs: 补充说明" },
      ],
      { tag: "v0.2.29", previousTag: "v0.2.28", repository: "jpzuo/git-hunk" },
    );
    check(text.startsWith("本版更新（3 项）：亮色主题 · 修复高亮慢"), "第一行是纯文本摘要（给更新提示条）");
    check(text.includes("### 新功能\n- 亮色主题（aaaaaaa）"), "新功能分组含条目与短哈希");
    check(text.includes("### 问题修复\n- 修复高亮慢（bbbbbbb）"), "问题修复分组正确");
    check(text.includes("### 文档与维护\n- 补充说明（ccccccc）"), "文档与维护分组正确");
    check(
      text.includes("[v0.2.28...v0.2.29](https://github.com/jpzuo/git-hunk/compare/v0.2.28...v0.2.29)"),
      "附上一版本到本版本的完整差异链接",
    );
    check(text.indexOf("### 新功能") < text.indexOf("### 问题修复"), "分组顺序固定：新功能在修复之前");
    check(renderReleaseNotes([]) === "本版更新：仅版本号变更。", "没有提交时给出兜底正文");
    check(!text.includes("What's Changed") && !text.includes("New Contributors"), "不再输出 GitHub PR 模板");
  }

  console.log("== 真实标签历史 ==");
  if (!existsSync(join(root, ".git"))) {
    console.log("  SKIP 不在 Git 工作区内，跳过真实历史校验");
    return;
  }
  try {
    const latest = generateNotesForTag("v0.2.28");
    check(latest.previousTag === "v0.2.27", "v0.2.28 的上一个版本是 v0.2.27");
    check(latest.text.includes("合并冲突解决面板"), "v0.2.28 说明包含本版真实改动");
    check(latest.text.includes("v0.2.27...v0.2.28"), "v0.2.28 差异链接正确");
    check(!latest.text.includes("添加 CONTRIBUTING 贡献指南"), "v0.2.28 不再混入 v0.2.0 的旧 PR 条目");
    check(!latest.text.includes("What's Changed"), "v0.2.28 不使用 GitHub 自动生成模板");
    check(latest.sourceCommit.startsWith("60bbe1b"), "通过 Release-Source 定位 v0.2.28 的源提交");

    const merged = generateNotesForTag("v0.2.10");
    check(merged.text.includes("支持工作区文件编辑并优化导航布局"), "v0.2.10 包含分支提交");
    check(merged.text.includes("合并提交统计并保留项目快照与文件编辑功能"), "v0.2.10 保留手写 merge 摘要");

    const early = generateNotesForTag("v0.2.0");
    check(early.previousTag === null, "v0.2.0 没有上一个版本");
    check(early.text.includes("新增自动更新功能"), "v0.2.0 仍能生成说明");

    const preview = generateReleaseNotes({ tag: "v0.2.29" });
    check(preview.previousTag === "v0.2.28", "预览下一版时以上一标签为起点");
    check(preview.text.includes("亮色主题"), "预览下一版包含 HEAD 之后的提交");
    check(previousVersionTag("v0.2.29") === "v0.2.28", "未创建的下一版标签取当前最高版本");

    const changelog = generateChangelog();
    check(changelog.startsWith("# 更新日志"), "CHANGELOG 有标题");
    check(changelog.includes("## v0.2.28（"), "CHANGELOG 含 v0.2.28");
    check(changelog.includes("## v0.2.0（"), "CHANGELOG 含 v0.2.0");
    if (existsSync(join(root, "CHANGELOG.md"))) {
      const onDisk = readFileSync(join(root, "CHANGELOG.md"), "utf8");
      check(
        onDisk.includes("## v0.2.28（") && onDisk.includes("合并冲突解决面板"),
        "仓库内 CHANGELOG.md 已包含最新版本内容",
      );
    } else {
      bad("缺少 CHANGELOG.md（运行 node scripts/release-notes.mjs --write 生成）");
    }
  } catch (error) {
    // 浅克隆（CI 默认 checkout）没有标签与历史，此时跳过真实历史校验。
    console.log(`  SKIP 当前 Git 历史不完整，跳过真实标签校验：${error.message}`);
  }
}

selfTest();

console.log("");
if (failures === 0) {
  console.log("发版说明生成器校验全部通过 ✅");
  process.exit(0);
} else {
  console.error(`发版说明生成器校验失败：${failures} 项 ❌`);
  process.exit(1);
}
