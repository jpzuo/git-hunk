#!/usr/bin/env node
// CI only: prepare an immutable versioned tag, then publish after every platform succeeds.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const repository = process.env.GITHUB_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
const apiRoot = process.env.GITHUB_API_URL || "https://api.github.com";
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const output = (name, value) => appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
const summary = (value) => appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${value}\n`);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const compare = (left, right) => {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
};

// 自动更新**必须**有的平台。缺任意一个都意味着 latest.json 会漏掉一整个 OS。
const REQUIRED_PLATFORMS = [
  ["windows-x86_64", /-setup\.exe$/i, "Windows NSIS"],
  ["linux-x86_64", /\.AppImage$/i, "Linux AppImage"],
];
// 可选平台：产物在就带上，不在就跳过（本期 macOS 未做公证，允许打包失败/缺席，
// 不应因为 macOS 缺失就让 Windows+Linux 用户也收不到更新）。
const OPTIONAL_PLATFORMS = [["darwin-aarch64", /\.dmg$/i, "macOS dmg"]];

async function request(path, { method = "GET", body, binary = false } = {}) {
  const response = await fetch(`${apiRoot}/repos/${repository}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: binary ? "application/octet-stream" : "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`GitHub ${method} ${path}: ${response.status} ${(await response.text()).slice(0, 500)}`);
  if (binary) return response.text();
  return response.status === 204 ? undefined : response.json();
}

async function releases() {
  const result = [];
  for (let page = 1; ; page++) {
    const items = await request(`/releases?per_page=100&page=${page}`);
    result.push(...items);
    if (items.length < 100) return result;
  }
}

async function assets(releaseId) {
  const result = [];
  for (let page = 1; ; page++) {
    const items = await request(`/releases/${releaseId}/assets?per_page=100&page=${page}`);
    result.push(...items);
    if (items.length < 100) return result;
  }
}

const findAsset = (items, pattern) =>
  items.find((item) => pattern.test(item.name) && item.size > 0) || null;

const findSignature = (items, bundle) =>
  items.find((item) => item.name === `${bundle.name}.sig` && item.size > 0) || null;

/** 读取并校验单个平台的签名，返回 latest.json 里该平台的条目；不合法时抛错。 */
async function platformEntry(items, platform, pattern, label) {
  const bundle = findAsset(items, pattern);
  if (!bundle) throw new Error(`Release 缺少 ${label}（${platform}）安装包`);
  const signature = findSignature(items, bundle);
  if (!signature) throw new Error(`Release 缺少 ${label} 的签名 ${bundle.name}.sig`);
  const text = (await request(`/releases/assets/${signature.id}`, { binary: true })).trim();
  if (!text) throw new Error(`${signature.name} 内容为空`);
  return { signature: text, url: bundle.browser_download_url };
}

/** 校验某个 Release 的 latest.json 是否与附件自洽（只强制要求必须存在的平台）。 */
async function validFeed(release, items) {
  const asset = items.find((item) => item.name === "latest.json" && item.size > 0);
  if (!asset) throw new Error("Release 缺少 latest.json");
  const feed = JSON.parse(await request(`/releases/assets/${asset.id}`, { binary: true }));
  if (feed.version !== release.tag_name.slice(1)) throw new Error("latest.json 版本与标签不一致");

  for (const [platform, pattern, label] of REQUIRED_PLATFORMS) {
    const bundle = findAsset(items, pattern);
    if (!bundle) throw new Error(`Release 缺少 ${label}（${platform}）安装包`);
    const signature = findSignature(items, bundle);
    const entry = feed.platforms?.[platform];
    if (!signature || !entry?.signature || entry.url !== bundle.browser_download_url) {
      throw new Error(`latest.json 缺少有效的 ${platform} 包地址或签名`);
    }
    const expected = (await request(`/releases/assets/${signature.id}`, { binary: true })).trim();
    if (entry.signature !== expected) throw new Error(`${platform} 更新签名与 Release 附件不一致`);
  }
}

function setVersion(version) {
  for (const path of ["package.json", "src-tauri/tauri.conf.json"]) {
    const value = readJson(path);
    value.version = version;
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  }
  const manifestPath = "src-tauri/Cargo.toml";
  const manifest = readFileSync(manifestPath, "utf8");
  const manifestPattern = /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+("[^\n]*)/;
  const updatedManifest = manifest.replace(manifestPattern, (_, before, after) => `${before}${version}${after}`);
  const lockPath = "src-tauri/Cargo.lock";
  const lock = readFileSync(lockPath, "utf8");
  const lockPattern = /(\[\[package\]\]\nname = "git-hunk"\nversion = ")[^"]+("[^\n]*)/;
  const updatedLock = lock.replace(lockPattern, (_, before, after) => `${before}${version}${after}`);
  if (!manifestPattern.test(manifest) || !lockPattern.test(lock)) throw new Error("无法定位 Rust 应用版本");
  writeFileSync(manifestPath, updatedManifest);
  writeFileSync(lockPath, updatedLock);
}

async function prepare() {
  const source = git("rev-parse", "HEAD");
  let tag;
  if (process.env.GITHUB_REF?.startsWith("refs/tags/v")) {
    tag = process.env.GITHUB_REF_NAME;
  } else {
    if (process.env.GITHUB_REF !== "refs/heads/main") throw new Error("仅 main 或 v* 标签允许发版");
    const configured = readJson("src-tauri/tauri.conf.json").version;
    if (!stableVersion.test(configured)) throw new Error("main 自动发版要求 X.Y.Z 正式版本号");
    const tags = git("tag", "--list", "v*").split("\n")
      .filter((value) => stableVersion.test(value.slice(1)))
      .sort((a, b) => compare(b.slice(1), a.slice(1)));
    // Re-runs reuse the tag for this source commit, including version-only release commits.
    tag = tags.find((value) => git("rev-parse", `${value}^{commit}`) === source ||
      git("for-each-ref", "--format=%(contents)", `refs/tags/${value}`).split("\n").includes(`Release-Source: ${source}`));
    if (!tag) {
      const highest = tags[0]?.slice(1);
      let version = configured;
      if (highest && compare(version, highest) <= 0) {
        const [major, minor, patch] = highest.split(".").map(Number);
        version = `${major}.${minor}.${patch + 1}`;
      }
      tag = `v${version}`;
      setVersion(version);
      git("config", "user.name", "github-actions[bot]");
      git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
      git("add", "package.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock");
      git("commit", "--allow-empty", "-m", `chore: release ${tag}\n\nRelease-Source: ${source}`);
      git("tag", "-a", tag, "-m", `Release ${tag}\n\nRelease-Source: ${source}`);
      // Only the immutable tag is pushed; main and branch protection are left intact.
      git("push", "origin", `refs/tags/${tag}`);
    }
  }
  const version = git("show", `${tag}:src-tauri/tauri.conf.json`);
  if (`v${JSON.parse(version).version}` !== tag) throw new Error(`标签 ${tag} 与应用版本不一致`);

  const tagCommit = git("rev-parse", `${tag}^{commit}`);
  let release = (await releases()).find((item) => item.tag_name === tag);
  output("tag", tag);

  if (release && !release.draft) {
    try {
      await validFeed(release, await assets(release.id));
      output("should_publish", "false");
      summary(`版本 ${tag} 已完整发布：${release.html_url}。重复运行复用该版本。`);
      return;
    } catch (error) {
      console.log(`修复不完整的 Release ${tag}: ${error.message}`);
    }
  }

  // 复用草稿前先确认它确实指向本次的标签提交。
  // 旧流程留下的草稿可能绑定在更早的 main 提交上，直接复用会把旧产物和新版本混在一起。
  if (release && release.draft && /^[0-9a-f]{40}$/i.test(String(release.target_commitish || ""))) {
    if (release.target_commitish.toLowerCase() !== tagCommit.toLowerCase()) {
      console.log(`草稿 ${tag} 绑定在 ${release.target_commitish}，与标签提交 ${tagCommit} 不一致，删除重建。`);
      await request(`/releases/${release.id}`, { method: "DELETE" });
      release = undefined;
    }
  }

  if (!release) {
    release = await request("/releases", {
      method: "POST",
      body: { tag_name: tag, name: `git-hunk ${tag}`, draft: true, prerelease: tag.includes("-"), generate_release_notes: true },
    });
  }
  output("should_publish", "true");
  output("release_id", release.id);
  output("release_draft", release.draft);
  summary(`准备构建 ${tag}：${release.html_url}。全部平台完成后发布。`);
}

async function publish() {
  const id = process.env.RELEASE_ID;
  const releaseTag = process.env.RELEASE_TAG;
  const release = await request(`/releases/${id}`);
  if (release.tag_name !== releaseTag) throw new Error("Release ID 与目标标签不一致");
  const items = await assets(id);

  // 必须平台：缺一个就明确失败（否则该 OS 的用户永远收不到更新）。
  const platforms = {};
  for (const [platform, pattern, label] of REQUIRED_PLATFORMS) {
    platforms[platform] = await platformEntry(items, platform, pattern, label);
  }
  // 可选平台：产物或签名缺失时跳过，不影响其余平台发布。
  for (const [platform, pattern, label] of OPTIONAL_PLATFORMS) {
    try {
      platforms[platform] = await platformEntry(items, platform, pattern, label);
    } catch (error) {
      console.log(`跳过可选平台 ${platform}：${error.message}`);
    }
  }

  const feed = JSON.stringify(
    { version: releaseTag.slice(1), notes: release.body || "", pub_date: new Date().toISOString(), platforms },
    null,
    2,
  );

  // 清理**所有**同名旧资产：只删第一个会留下重复的 latest.json，导致下载到旧内容。
  for (const existing of items.filter((item) => item.name === "latest.json")) {
    await request(`/releases/assets/${existing.id}`, { method: "DELETE" });
  }

  const uploadUrl = new URL(release.upload_url.replace(/\{.*$/, ""));
  uploadUrl.searchParams.set("name", "latest.json");
  const upload = await fetch(uploadUrl, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: feed, signal: AbortSignal.timeout(60_000),
  });
  if (!upload.ok) throw new Error(`上传 latest.json 失败：${upload.status} ${(await upload.text()).slice(0, 500)}`);
  await validFeed(release, await assets(id));

  // 只有「没有更高正式版」且「自身不是预发行」时才抢占 GitHub 的 latest。
  const isPrerelease = releaseTag.includes("-");
  const isStable = stableVersion.test(releaseTag.slice(1));
  const hasNewerStable = (await releases()).some((item) =>
    !item.draft && !item.prerelease &&
    stableVersion.test(item.tag_name.slice(1)) && isStable &&
    compare(item.tag_name.slice(1), releaseTag.slice(1)) > 0);
  await request(`/releases/${id}`, {
    method: "PATCH",
    body: { draft: false, make_latest: isPrerelease || hasNewerStable ? "false" : "true" },
  });
  const published = Object.keys(platforms).join("、");
  summary(`已发布 ${releaseTag}，更新签名齐全的平台：${published}。${release.html_url}`);
}

try {
  if (!repository || !token) throw new Error("缺少 GITHUB_REPOSITORY 或 GITHUB_TOKEN");
  if (process.argv[2] === "prepare") await prepare();
  else if (process.argv[2] === "publish") await publish();
  else throw new Error("用法：node scripts/github-release.mjs prepare|publish");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
