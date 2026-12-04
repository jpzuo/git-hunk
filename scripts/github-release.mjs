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

function installers(items) {
  const find = (pattern, label) => {
    const asset = items.find((item) => pattern.test(item.name) && item.size > 0);
    if (!asset) throw new Error(`Release 缺少 ${label} 安装包`);
    return asset;
  };
  return {
    windows: find(/-setup\.exe$/i, "Windows NSIS"),
    linux: find(/\.AppImage$/i, "Linux AppImage"),
    deb: find(/\.deb$/i, "Linux deb"),
    mac: find(/\.dmg$/i, "macOS dmg"),
  };
}

async function validFeed(release, items) {
  const bundles = installers(items);
  const asset = items.find((item) => item.name === "latest.json" && item.size > 0);
  if (!asset) throw new Error("Release 缺少 latest.json");
  const feed = JSON.parse(await request(`/releases/assets/${asset.id}`, { binary: true }));
  if (feed.version !== release.tag_name.slice(1)) throw new Error("latest.json 版本与标签不一致");
  for (const [platform, bundle] of [["windows-x86_64", bundles.windows], ["linux-x86_64", bundles.linux]]) {
    const entry = feed.platforms?.[platform];
    const signature = items.find((item) => item.name === `${bundle.name}.sig` && item.size > 0);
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
  const tag = process.env.RELEASE_TAG;
  const release = await request(`/releases/${id}`);
  if (release.tag_name !== tag) throw new Error("Release ID 与目标标签不一致");
  const items = await assets(id);
  const bundles = installers(items);
  const platforms = {};
  for (const [platform, bundle] of [["windows-x86_64", bundles.windows], ["linux-x86_64", bundles.linux]]) {
    const signature = items.find((item) => item.name === `${bundle.name}.sig` && item.size > 0);
    if (!signature) throw new Error(`缺少更新包签名 ${bundle.name}.sig`);
    const signatureText = (await request(`/releases/assets/${signature.id}`, { binary: true })).trim();
    if (!signatureText) throw new Error(`${signature.name} 为空`);
    platforms[platform] = { signature: signatureText, url: bundle.browser_download_url };
  }
  const feed = JSON.stringify({ version: tag.slice(1), notes: release.body || "", pub_date: new Date().toISOString(), platforms }, null, 2);
  const existing = items.find((item) => item.name === "latest.json");
  if (existing) await request(`/releases/assets/${existing.id}`, { method: "DELETE" });
  const uploadUrl = new URL(release.upload_url.replace(/\{.*$/, ""));
  uploadUrl.searchParams.set("name", "latest.json");
  const upload = await fetch(uploadUrl, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: feed, signal: AbortSignal.timeout(60_000),
  });
  if (!upload.ok) throw new Error(`上传 latest.json 失败：${upload.status} ${(await upload.text()).slice(0, 500)}`);
  await validFeed(release, await assets(id));
  const newerStable = (await releases()).some((item) => !item.draft && !item.prerelease &&
    stableVersion.test(item.tag_name.slice(1)) && stableVersion.test(tag.slice(1)) && compare(item.tag_name.slice(1), tag.slice(1)) > 0);
  await request(`/releases/${id}`, {
    method: "PATCH", body: { draft: false, make_latest: release.prerelease || newerStable ? "false" : "true" },
  });
  summary(`已发布 ${tag}，Windows、Linux、macOS 安装包及更新签名齐全：${release.html_url}`);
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
