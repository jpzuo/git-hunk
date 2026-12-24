#!/usr/bin/env node
/**
 * 校验发版前置条件：
 * 1) package.json / Cargo.toml / tauri.conf.json 三处版本一致且为纯 SemVer；
 * 2) 若传入标签（如 v0.2.0），标签版本必须与应用版本一致；
 * 3) 更新器配置完整：pubkey 已填、endpoints 为 HTTPS、createUpdaterArtifacts 为 true；
 * 4) macOS 覆盖配置关闭了 updater 产物（macOS 本期暂缓自动更新）；
 * 5) CI 工作流注入了签名密钥并在 v* 标签触发；
 * 6) 安装名已启用新品牌，且旧版升级所需的标识（identifier / UpgradeCode / 清理钩子）完整。
 * 7) macOS 在 macos-15-intel 上交叉编译并作为可选平台门禁（避免 arm64 runner 排队取消拖垮发版）。
 *
 * 用法：node scripts/verify-updater-config.mjs [vX.Y.Z]
 * 退出码 0 表示通过，1 表示失败。
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

let failures = 0;
const ok = (msg) => console.log(`  PASS ${msg}`);
const bad = (msg) => {
  console.error(`  FAIL ${msg}`);
  failures++;
};

function checkVersionConsistency() {
  const pkg = JSON.parse(read("package.json"));
  const tauri = JSON.parse(read("src-tauri/tauri.conf.json"));
  const cargo = read("src-tauri/Cargo.toml");
  // 只取 [package] 段内的第一个 version =
  const cargoVersion = (cargo.match(/^\s*version\s*=\s*"([^"]+)"/m) || [])[1];

  const versions = {
    "package.json": pkg.version,
    "src-tauri/tauri.conf.json": tauri.version,
    "src-tauri/Cargo.toml": cargoVersion,
  };
  console.log("== 版本一致性 ==");
  for (const [file, v] of Object.entries(versions)) {
    if (!v) bad(`${file} 缺少 version 字段`);
    else if (!SEMVER.test(v)) bad(`${file} 版本 "${v}" 不是纯 SemVer（不能带 v 前缀）`);
    else ok(`${file} = ${v}`);
  }
  const uniq = new Set(Object.values(versions).filter(Boolean));
  if (uniq.size === 1) ok(`三处版本一致：${[...uniq][0]}`);
  else bad(`三处版本不一致：${JSON.stringify(versions)}`);
  return [...uniq][0];
}

function checkTag(tag, appVersion) {
  if (!tag) {
    console.log("== 标签校验 == 未传入标签，跳过");
    return;
  }
  console.log("== 标签校验 ==");
  if (!/^v\d+\.\d+\.\d+/.test(tag)) {
    bad(`标签 "${tag}" 不是 vX.Y.Z 形式`);
    return;
  }
  const tagVersion = tag.replace(/^v/, "");
  if (tagVersion !== appVersion) {
    bad(`标签版本 ${tagVersion} 与应用版本 ${appVersion} 不一致（会导致更新死循环）`);
  } else {
    ok(`标签 ${tag} 与应用版本一致`);
  }
}

function checkUpdaterConfig() {
  const tauri = JSON.parse(read("src-tauri/tauri.conf.json"));
  console.log("== 更新器配置 ==");
  const bundle = tauri.bundle || {};
  if (bundle.createUpdaterArtifacts === true) ok("bundle.createUpdaterArtifacts = true");
  else bad("bundle.createUpdaterArtifacts 必须为 true");

  const updater = (tauri.plugins || {}).updater;
  if (!updater) {
    bad("缺少 plugins.updater 配置");
    return;
  }
  const pubkey = (updater.pubkey || "").trim();
  if (!pubkey) bad("plugins.updater.pubkey 为空");
  else if (/REPLACE_WITH|PLACEHOLDER|YOUR_/i.test(pubkey)) bad("plugins.updater.pubkey 仍是占位符，请填入真实公钥");
  else ok("plugins.updater.pubkey 已配置");

  const endpoints = Array.isArray(updater.endpoints) ? updater.endpoints : [];
  if (endpoints.length === 0) bad("plugins.updater.endpoints 为空");
  else if (!endpoints.every((e) => typeof e === "string" && e.startsWith("https://")))
    bad("plugins.updater.endpoints 必须全部为 HTTPS");
  else ok(`endpoints 数量 ${endpoints.length}，均为 HTTPS`);
}

function checkMacOverride() {
  console.log("== macOS 覆盖配置 ==");
  try {
    const mac = JSON.parse(read("src-tauri/tauri.macos.conf.json"));
    if (mac.bundle && mac.bundle.createUpdaterArtifacts === false)
      ok("tauri.macos.conf.json 关闭了 updater 产物");
    else bad("tauri.macos.conf.json 应设置 bundle.createUpdaterArtifacts = false");
  } catch {
    bad("缺少 tauri.macos.conf.json（用于在 macOS 上关闭 updater 产物）");
  }
}

/**
 * 安装名与升级兼容。
 *
 * 安装包名、安装目录、开始菜单快捷方式、控制面板名称和 macOS 的 .app 都由
 * productName 决定；可执行文件名由 mainBinaryName 决定。它们此前仍是旧名
 * git-hunk，只改窗口标题/界面文案不会改变安装后的名称。
 *
 * 改名之后必须锁住升级链：identifier（应用数据目录与 WebView 存储）、
 * 旧 productName 推导出的 WiX UpgradeCode，以及 NSIS 清理旧版的钩子。
 * 这些值是旧版 0.2.x 的实际安装标识，不能随下次改名一起替换。
 */
function checkInstallIdentity() {
  console.log("== 安装名与升级标识 ==");
  const tauri = JSON.parse(read("src-tauri/tauri.conf.json"));
  const legacyIdentifier = "com.tauri-app.git-hunk";
  const legacyUpgradeCode = "152f0883-67d6-5947-ac69-31615297b6a1";

  if (tauri.productName === "git-hunk")
    bad("productName 仍是旧名 git-hunk：安装包、开始菜单与安装目录都会继续显示旧名");
  else if (tauri.productName === "Hunklight") ok("productName = Hunklight（安装/分发名称）");
  else bad(`productName 应为新品牌简称 Hunklight，实际为 ${JSON.stringify(tauri.productName)}`);

  if (tauri.mainBinaryName === "hunklight") ok("mainBinaryName = hunklight（可执行文件名）");
  else bad(`mainBinaryName 应为 hunklight，实际为 ${JSON.stringify(tauri.mainBinaryName)}`);

  if (tauri.identifier === legacyIdentifier) ok(`identifier 保留 ${legacyIdentifier}（应用数据与更新身份不变）`);
  else bad(`identifier 已变化：旧版用户的数据目录与更新身份会断开，应为 ${legacyIdentifier}`);

  const wix = (tauri.bundle || {}).windows?.wix || {};
  if (String(wix.upgradeCode || "").toLowerCase() === legacyUpgradeCode)
    ok("WiX UpgradeCode 沿用旧 productName 推导出的值（MSI 可覆盖升级）");
  else bad(`WiX upgradeCode 必须固定为旧值 ${legacyUpgradeCode}，否则 MSI 升级会并存两份`);

  const hooks = (tauri.bundle || {}).windows?.nsis?.installerHooks;
  if (!hooks) bad("缺少 NSIS installerHooks：改名后旧版 git-hunk 不会被自动卸载");
  else if (existsSync(join(root, "src-tauri", hooks))) ok(`NSIS installerHooks 存在：${hooks}`);
  else bad(`NSIS installerHooks 指向的文件不存在：src-tauri/${hooks}`);

  const deb = (tauri.bundle || {}).linux?.deb || {};
  const rpm = (tauri.bundle || {}).linux?.rpm || {};
  const replacesOldDeb = (deb.conflicts || []).includes("git-hunk") && (deb.replaces || []).includes("git-hunk");
  const replacesOldRpm = (rpm.obsoletes || []).includes("git-hunk");
  if (replacesOldDeb) ok("deb 声明 conflicts/replaces git-hunk（Linux 包改名后可平滑替换）");
  else bad("deb 需要 conflicts 和 replaces 都包含 git-hunk，才能替换旧包");
  if (replacesOldRpm) ok("rpm 声明 obsoletes git-hunk");
  else bad("rpm 需要 obsoletes git-hunk，才能替换旧包");
}

function checkWorkflow() {
  console.log("== CI 工作流 ==");
  const yml = read(".github/workflows/build.yml");

  if (yml.includes("TAURI_SIGNING_PRIVATE_KEY")) ok("已注入签名密钥环境变量");
  else bad("工作流缺少 TAURI_SIGNING_PRIVATE_KEY");

  if (/tags:\s*\n\s*-\s*["']?v\*/.test(yml) || yml.includes('"v*"')) ok("配置了 v* 标签触发");
  else bad("工作流缺少 v* 标签触发");

  // 自动发版：需要 prepare 作业产出 should_publish，并有 contents: write
  if (yml.includes("should_publish")) ok("包含自动打标/发版判定（should_publish）");
  else bad("工作流缺少自动打标/发版判定（prepare → should_publish）");
  if (/contents:\s*write/.test(yml)) ok("具备 contents: write 权限");
  else bad("工作流缺少 contents: write 权限（无法创建标签/Release）");

  // tauri-action 版本与其输入名必须匹配（本项目曾因 v0 用了 v1 输入名而静默失效）
  const m = yml.match(/tauri-apps\/tauri-action@(v[0-9][^\s]*)/);
  if (!m) {
    bad("未找到 tauri-apps/tauri-action 引用");
  } else {
    const ref = m[1];
    const majorVersion = /^v0\b/.test(ref) ? 0 : /^v1\b/.test(ref) ? 1 : null;
    ok(`tauri-action 版本：${ref}`);
    if (majorVersion === 0) {
      const v1Only = ["uploadUpdaterSignatures", "workflowArtifactNamePattern", "uploadUpdaterJson", "releaseAssetNamePattern"];
      const used = v1Only.filter((k) => yml.includes(k));
      if (used.length) bad(`tauri-action@${ref} 不支持 v1 输入：${used.join(", ")}（v0 请用 includeUpdaterJson / assetNamePattern）`);
      else ok("v0 输入名匹配");
    } else if (majorVersion === 1) {
      const v0Only = ["includeUpdaterJson", "assetNamePattern", "updaterJsonKeepUniversal", "includeDebug", "includeRelease"];
      const used = v0Only.filter((k) => yml.includes(k));
      if (used.length) bad(`tauri-action@${ref} 不支持 v0 输入：${used.join(", ")}（v1 请用 uploadUpdaterJson / releaseAssetNamePattern）`);
      else ok("v1 输入名匹配");
    }
  }

  if (yml.includes("node scripts/github-release.mjs publish")) ok("最终发布作业统一生成并校验 latest.json");
  else bad("工作流缺少 latest.json 生成与完整性校验作业");

  // 每个作业都应显式限时，避免 runner 卡死把 concurrency 组锁住（cancel-in-progress: false）。
  // 只统计 `jobs:` 块内、缩进恰好两级的键，避免把 on.permissions.env 当成作业。
  const jobsBlock = yml.split(/^jobs:\s*$/m)[1] || "";
  const jobNames = [...jobsBlock.matchAll(/^ {2}([A-Za-z][\w-]*):\s*$/gm)].map((m) => m[1]);
  const perJob = jobNames.map((name) => {
    const start = jobsBlock.indexOf(`  ${name}:`);
    const after = jobsBlock.slice(start + 1);
    const nextJob = after.search(/^ {2}[A-Za-z][\w-]*:\s*$/m);
    const body = nextJob >= 0 ? after.slice(0, nextJob) : after;
    return { name, timed: /^\s{4}timeout-minutes:/m.test(body) };
  });
  const missing = perJob.filter((item) => !item.timed).map((item) => item.name);
  if (jobNames.length === 0) bad("jobs 解析失败：未找到任何作业");
  else if (missing.length === 0) ok(`全部 ${jobNames.length} 个作业均设置 timeout-minutes`);
  else bad(`以下作业缺少 timeout-minutes：${missing.join(", ")}（共 ${jobNames.length} 个作业）`);
}

/**
 * UI 回归必须与发版解耦。
 *
 * 历史教训：UI 用例（真实浏览器 + 滚动几何断言）天然容易抖动，一旦它落在
 * `package` 的 needs 链上，一次抖动就等于「整个版本发不出去」。因此这里把它
 * 变成可执行断言：build.yml 不许跑 UI 回归，独立 workflow 必须存在且设置 CI=1。
 */
function checkUiRegressionIsolation() {
  console.log("== UI 回归与发版解耦 ==");
  const build = read(".github/workflows/build.yml");

  if (/test:merge-ui/.test(build)) bad("build.yml 仍在运行 UI 回归（pnpm test:merge-ui），会阻断发版");
  else ok("build.yml 未运行 UI 回归");

  if (/playwright/i.test(build)) bad("build.yml 仍引用 playwright，应移到 ui-regression.yml");
  else ok("build.yml 未安装 playwright");

  // 依赖链里不得出现 ui-regression
  const needsBlocks = build.match(/^\s{4}needs:\s*(\[[^\]]*\]|\S+)\s*$/gm) || [];
  const polluted = needsBlocks.filter((line) => /ui-regression/.test(line));
  if (polluted.length) bad(`发布链路的 needs 仍依赖 ui-regression：${polluted.join(" / ")}`);
  else ok("prepare/package/publish 的 needs 不含 ui-regression");

  let ui = "";
  try {
    ui = read(".github/workflows/ui-regression.yml");
  } catch {
    bad("缺少 .github/workflows/ui-regression.yml（UI 回归需要独立运行）");
    return;
  }
  if (/test:merge-ui/.test(ui)) ok("ui-regression.yml 运行 UI 回归");
  else bad("ui-regression.yml 未运行 pnpm test:merge-ui");

  if (/CI:\s*["']?1["']?\s*$/m.test(ui) || /CI:\s*["']1["']/.test(ui)) ok("ui-regression.yml 设置 CI=1");
  else bad("ui-regression.yml 缺少 CI=1（Playwright 不会启用重试与 CI 报告）");

  if (/upload-artifact@/.test(ui) && /if:\s*always\(\)/.test(ui)) ok("ui-regression.yml 失败时仍上传报告");
  else bad("ui-regression.yml 应在 if: always() 下上传 playwright-report");

  if (/playwright install/.test(ui)) ok("ui-regression.yml 安装 Playwright 浏览器");
  else bad("ui-regression.yml 缺少 playwright install --with-deps chromium");
}

/**
 * 发版脚本必须能容忍「可选平台缺失」。
 *
 * 旧实现在 installers() 里对 .dmg 无条件抛错：macOS 产物缺失时，publish 会在
 * 已通过校验之后才崩溃，Release 永久停在草稿。这里把「必须平台」与「可选平台」
 * 的边界钉死在脚本里。
 */
function checkReleasePlatformTolerance() {
  console.log("== 发版平台容错 ==");
  let script = "";
  try {
    script = read("scripts/github-release.mjs");
  } catch {
    bad("缺少 scripts/github-release.mjs");
    return;
  }

  if (/REQUIRED_PLATFORMS/.test(script) && /windows-x86_64/.test(script) && /linux-x86_64/.test(script))
    ok("必须平台为 windows-x86_64 + linux-x86_64");
  else bad("github-release.mjs 未声明必须平台（windows-x86_64 / linux-x86_64）");

  if (/OPTIONAL_PLATFORMS/.test(script) && /darwin-aarch64/.test(script))
    ok("macOS 已降级为可选平台（缺失不阻断发布）");
  else bad("github-release.mjs 未把 macOS 标为可选平台（缺 dmg 会阻断发布）");

  // 旧 bug：只删除第一个 latest.json，残留多个同名资产
  if (/filter\(\(item\)\s*=>\s*item\.name === "latest\.json"\)/.test(script))
    ok("上传前清理全部同名 latest.json");
  else bad("github-release.mjs 未清理全部同名 latest.json（可能残留旧内容）");

  if (/make_latest/.test(script)) ok("显式设置 make_latest，避免抢占更新源");
  else bad("github-release.mjs 未设置 make_latest");
}

/**
 * macOS 打包不能再用 macos-latest（Apple Silicon hosted runner）。
 *
 * GitHub 的 macOS arm64 runner 容量不足时，会把排队超过 15 分钟仍未被领取的作业直接
 * 取消（The job was not acquired by Runner of type hosted...）。而且 continue-on-error
 * 不覆盖 cancelled：即使标了可选，作业被取消仍会让整条运行失败、publish 被跳过。
 * 所以 macOS 改到 macos-15-intel 上交叉编译 aarch64-apple-darwin，并在 matrix 标记
 * optional；publish 用 !cancelled() 放行可选平台失败，必需平台交给发布脚本校验。
 */
function checkReleaseRunnerResilience() {
  console.log("== 发版 runner 与可选平台 ==");
  const yml = read(".github/workflows/build.yml");

  if (/^\s+os:\s*["']?macos-latest["']?\s*$/m.test(yml))
    bad("package 仍使用 macos-latest（arm64 runner 容量不足时作业会被取消并阻断发版），应改用 macos-15-intel 交叉编译");
  else if (/^\s+os:\s*["']?macos-\d+-intel["']?\s*$/m.test(yml) && /tauri_args:\s*--target aarch64-apple-darwin/.test(yml))
    ok("macOS arm64 在 Intel runner（当前 macos-15-intel）上交叉编译，避开 macos-latest arm64 runner 排队取消");
  else bad("macOS 打包需在 Intel macOS runner（当前 macos-15-intel）上以 --target aarch64-apple-darwin 交叉编译");

  if (/^\s+optional:\s*true\s*$/m.test(yml) && /continue-on-error:\s*\$\{\{\s*matrix\.optional\s*==\s*true\s*\}\}/.test(yml))
    ok("macOS matrix 项标记 optional，package 使用作业级 continue-on-error");
  else bad("macOS 为可选平台：matrix 需 optional: true，package 需 continue-on-error: ${{ matrix.optional == true }}");

  if (/if:\s*\$\{\{\s*!cancelled\(\)/.test(yml) && /needs\.prepare\.result == 'success'/.test(yml) && /needs\.prepare\.outputs\.should_publish == 'true'/.test(yml))
    ok("publish 不再被可选 macOS 失败/取消连带跳过，必需平台由发布脚本校验");
  else bad("publish 需用 !cancelled() 显式放行可选 macOS 失败/取消，并校验 prepare 成功与 should_publish");

  // tauri-action 默认会强制 DMG 在 CI 中走 Finder AppleScript 排版；macOS 15 Intel runner
  // 上 Finder 自动化权限/AppleEvent 响应不稳定，会让构建在最后一步以 bundle_dmg.sh 失败。
  if (/TAURI_BUNDLER_DMG_IGNORE_CI:\s*["']?false["']?/.test(yml))
    ok("macOS DMG 在 CI 中跳过 Finder AppleScript 排版（避免 bundle_dmg.sh 超时/权限失败）");
  else bad('package 步骤需设置 TAURI_BUNDLER_DMG_IGNORE_CI: "false"（tauri-action 默认 true 会强制 Finder 排版，macOS Intel CI 易失败）');
}

/**
 * 发版说明必须来自提交历史，不能再交给 GitHub 按 PR 自动生成：
 * 本仓库大多直接提交到 main，自动生成会永远只有 v0.2.0 时的两条旧 PR。
 */
function checkReleaseNotes() {
  console.log("== 发版说明 ==");
  const script = read("scripts/github-release.mjs");
  if (/generateNotesForTag\(/.test(script) && !/generate_release_notes:\s*true/.test(script))
    ok("Release 正文由 Git 提交历史生成，不再按 PR 自动生成");
  else bad("github-release.mjs 必须生成 Release 说明并关闭 generate_release_notes");

  if (/mode === "refresh-notes"/.test(script)) ok("提供 refresh-notes 修正已发布版本的说明");
  else bad("缺少 refresh-notes 入口，历史版本说明无法修正");

  const yml = read(".github/workflows/build.yml");
  if (yml.includes("refresh_notes") && yml.includes("github-release.mjs refresh-notes"))
    ok("工作流提供 refresh_notes 手动入口");
  else bad("build.yml 缺少 refresh_notes 手动入口");

  if (existsSync(join(root, "scripts/release-notes.mjs")) && existsSync(join(root, "CHANGELOG.md")))
    ok("存在发版说明生成器与 CHANGELOG.md");
  else bad("缺少 scripts/release-notes.mjs 或 CHANGELOG.md");
}

function checkSigningSecret() {
  console.log("== 签名密钥配置（CI 环境） ==");
  const hasKey = process.env.HAS_SIGNING_KEY;
  if (hasKey === undefined) {
    console.log("  SKIP 未在 CI 环境中运行，跳过密钥存在性检查");
    return;
  }
  if (hasKey === "true") ok("已配置 TAURI_SIGNING_PRIVATE_KEY Secret");
  else bad("未配置 TAURI_SIGNING_PRIVATE_KEY Secret：有公钥而无私钥时 tauri build 会直接失败");
}

function checkEndpointSlug() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) {
    console.log("== 更新源仓库校验 == 未提供 GITHUB_REPOSITORY，跳过");
    return;
  }
  console.log("== 更新源仓库校验 ==");
  const tauri = JSON.parse(read("src-tauri/tauri.conf.json"));
  const endpoints = ((tauri.plugins || {}).updater || {}).endpoints || [];
  if (endpoints.some((e) => e.includes(repo))) ok(`endpoints 指向当前仓库 ${repo}`);
  else bad(`endpoints 未指向当前仓库 ${repo}（${endpoints.join(", ")}）`);
}

const tag = process.argv[2] || "";
const appVersion = checkVersionConsistency();
checkTag(tag, appVersion);
checkUpdaterConfig();
checkMacOverride();
checkInstallIdentity();
checkWorkflow();
checkUiRegressionIsolation();
checkReleasePlatformTolerance();
checkReleaseRunnerResilience();
checkReleaseNotes();
checkSigningSecret();
checkEndpointSlug();

console.log("");
if (failures === 0) {
  console.log("全部校验通过 ✅");
  process.exit(0);
} else {
  console.error(`校验失败：${failures} 项 ❌`);
  process.exit(1);
}
