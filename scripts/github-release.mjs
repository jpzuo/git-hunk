#!/usr/bin/env node
// CI only: prepare an immutable versioned tag, then publish after every platform succeeds.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { generateNotesForTag } from "./release-notes.mjs";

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

/**
 * 更新清单里的下载地址。
 *
 * 资产是先上传到**草稿** Release 的，此时 GitHub 返回的 `browser_download_url`
 * 形如 `releases/download/untagged-xxxx/<name>`；草稿转为正式后这些地址全部失效
 * （HTTP 404），而 GitHub 不会回头重写它们。所以这里一律用「正式标签 + 资产名」
 * 现算地址，不能直接用 `browser_download_url`。
 */
function downloadUrl(webRoot, releaseTag, name) {
  return `${webRoot}/${repository}/releases/download/${releaseTag}/${encodeURIComponent(name)}`;
}

/**
 * 用 HTTP Range 请求确认地址真的能下载到字节（GitHub 支持 Range，不必拉整个安装包）。
 *
 * 只在 Release **已转正式**之后调用：草稿期间正式标签地址本来就不存在。
 * 刚发布时 CDN 可能还没就绪，所以默认重试几次，避免把瞬时 404 当成真故障。
 */
async function assertReachable(url, label, { attempts = 4, delayMs = 3000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response;
    try {
      response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        headers: { Range: "bytes=0-0" },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      // 连接失败同样意味着用户下载不到，重试后仍然失败就抛出。
      lastError = new Error(`${label} 下载地址不可用（请求失败：${error.message}）：${url}`);
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw lastError;
    }
    // 200 / 206 都算可达；3xx 已被 follow 消解。
    if (response.status < 400) {
      await response.body?.cancel();
      return response.status;
    }
    await response.body?.cancel();
    lastError = new Error(`${label} 下载地址不可用（HTTP ${response.status}）：${url}`);
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw lastError;
}

/** 读取并校验单个平台的签名，返回 latest.json 里该平台的条目；不合法时抛错。 */
async function platformEntry(items, platform, pattern, label, releaseTag, webRoot) {
  const bundle = findAsset(items, pattern);
  if (!bundle) throw new Error(`Release 缺少 ${label}（${platform}）安装包`);
  const signature = findSignature(items, bundle);
  if (!signature) throw new Error(`Release 缺少 ${label} 的签名 ${bundle.name}.sig`);
  const text = (await request(`/releases/assets/${signature.id}`, { binary: true })).trim();
  if (!text) throw new Error(`${signature.name} 内容为空`);
  return { signature: text, url: downloadUrl(webRoot, releaseTag, bundle.name) };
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
    if (!signature || !entry?.signature || !entry.url) {
      throw new Error(`latest.json 缺少有效的 ${platform} 包地址或签名`);
    }
    // 地址必须是正式标签下的稳定地址，且指向本 Release 的这份产物。
    if (!entry.url.includes(`/releases/download/${release.tag_name}/`)) {
      throw new Error(`${platform} 更新地址没有使用正式标签 ${release.tag_name}：${entry.url}`);
    }
    if (!entry.url.endsWith(`/${encodeURIComponent(bundle.name)}`)) {
      throw new Error(`${platform} 更新地址与本 Release 的产物不一致：${entry.url}`);
    }
    const expected = (await request(`/releases/assets/${signature.id}`, { binary: true })).trim();
    if (entry.signature !== expected) throw new Error(`${platform} 更新签名与 Release 附件不一致`);
  }
}

/** 删除全部同名 latest.json 并上传新清单；调用方随后用 validFeed 重新校验。 */
async function uploadLatestJson(release, items, feed) {
  // 清理**所有**同名旧资产：只删第一个会留下重复的 latest.json，导致下载到旧内容。
  for (const existing of items.filter((item) => item.name === "latest.json")) {
    await request(`/releases/assets/${existing.id}`, { method: "DELETE" });
  }
  const uploadUrl = new URL(release.upload_url.replace(/\{.*$/, ""));
  uploadUrl.searchParams.set("name", "latest.json");
  const upload = await fetch(uploadUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(feed, null, 2),
    signal: AbortSignal.timeout(60_000),
  });
  if (!upload.ok) throw new Error(`上传 latest.json 失败：${upload.status} ${(await upload.text()).slice(0, 500)}`);
}

/**
 * 根据 Git 历史生成发版说明。失败不阻断发版：返回 null 时沿用已有正文，
 * 但新 Release 不会退回 GitHub 按 PR 自动生成的旧模板。
 */
function releaseNotesForTag(tag) {
  try {
    return generateNotesForTag(tag, { repository: repository || undefined }).text;
  } catch (error) {
    console.log(`生成 ${tag} 的发版说明失败：${error.message}`);
    return null;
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

  // 更新说明由 Git 历史生成，随 Release 正文进入 latest.json 的 notes。
  // 不再使用 GitHub 按 PR 自动生成的正文：本仓库的提交大多不经过 PR，
  // 那会让所有版本的 "What's Changed" 永远停在 v0.2.0 的两条旧 PR。
  const notes = releaseNotesForTag(tag);

  if (!release) {
    release = await request("/releases", {
      method: "POST",
      body: {
        tag_name: tag,
        name: `隙光 · Hunklight ${tag}`,
        draft: true,
        prerelease: tag.includes("-"),
        generate_release_notes: false,
        ...(notes ? { body: notes } : {}),
      },
    });
  } else if (notes && release.body !== notes) {
    // 复用草稿/补发失败版本时，把旧正文刷新为本次生成的结果。
    release = await request(`/releases/${release.id}`, { method: "PATCH", body: { body: notes } });
    console.log(`已刷新 ${tag} 的发版说明。`);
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
  // 正式下载地址的站点根：CI 上是 https://github.com，本地故障注入用模拟服务。
  const webRoot = (process.env.GITHUB_WEB_URL || "https://github.com").replace(/\/$/, "");

  // 必须平台：缺一个就明确失败（否则该 OS 的用户永远收不到更新）。
  const platforms = {};
  for (const [platform, pattern, label] of REQUIRED_PLATFORMS) {
    platforms[platform] = await platformEntry(items, platform, pattern, label, releaseTag, webRoot);
  }
  // 可选平台：产物或签名缺失时跳过，不影响其余平台发布。
  for (const [platform, pattern, label] of OPTIONAL_PLATFORMS) {
    try {
      platforms[platform] = await platformEntry(items, platform, pattern, label, releaseTag, webRoot);
    } catch (error) {
      console.log(`跳过可选平台 ${platform}：${error.message}`);
    }
  }

  // 注意：此刻 Release 还是**草稿**，而正式标签地址
  // (`releases/download/<tag>/<name>`) 只有在转正式之后才存在 ——
  // 在草稿状态下探测必然 404。所以这里不能做网络探测，只在发布后校验。

  const feed = {
    version: releaseTag.slice(1),
    notes: release.body || "",
    pub_date: new Date().toISOString(),
    platforms,
  };
  await uploadLatestJson(release, items, feed);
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

  // 转正式**之后**才能探测：这时下载地址才真实存在，404 才代表真问题。
  // 探测失败不回滚已发布的 Release（回滚会让用户拿到更旧版本），
  // 但必须让作业失败，以便立刻用 repair-feed 或人工介入。
  if (process.env.SKIP_UPDATE_URL_PROBE !== "1") {
    const bad = [];
    for (const [platform, entry] of Object.entries(platforms)) {
      try {
        const status = await assertReachable(entry.url, platform);
        console.log(`更新地址可达 ${platform}：HTTP ${status}`);
      } catch (error) {
        bad.push(error.message);
      }
    }
    if (bad.length) {
      throw new Error(
        `Release ${releaseTag} 已发布，但以下更新地址不可用：\n${bad.join("\n")}\n` +
          `请用 repair-feed ${releaseTag} 修复清单。`,
      );
    }
  }

  const published = Object.keys(platforms).join("、");
  summary(`已发布 ${releaseTag}，更新签名齐全的平台：${published}。${release.html_url}`);
}

/**
 * 修复**已发布**版本的更新清单（历史数据修复）。
 *
 * 0.2.1 起所有版本的 latest.json 都写了草稿 Release 的 `untagged-…` 临时地址，
 * 草稿转正式后这些地址 404，线上用户点「安装更新」必然失败。重新发版只能修好
 * 之后的新版本，修不了用户当前装着的旧版本，所以需要一个就地重写清单的入口：
 * 只重算地址、重新上传 latest.json，不重建、不重新打包、不动标签。
 *
 *   node scripts/github-release.mjs repair-feed v0.2.3
 */
async function repairFeed(tag) {
  if (!/^v\d/.test(tag)) throw new Error(`用法：node scripts/github-release.mjs repair-feed vX.Y.Z`);
  const release = (await releases()).find((item) => item.tag_name === tag);
  if (!release) throw new Error(`找不到标签 ${tag} 对应的 Release`);
  if (release.draft) throw new Error(`${tag} 仍是草稿，请走正常 publish 流程`);
  const items = await assets(release.id);
  const webRoot = (process.env.GITHUB_WEB_URL || "https://github.com").replace(/\/$/, "");

  const platforms = {};
  for (const [platform, pattern, label] of REQUIRED_PLATFORMS) {
    platforms[platform] = await platformEntry(items, platform, pattern, label, tag, webRoot);
  }
  for (const [platform, pattern, label] of OPTIONAL_PLATFORMS) {
    try {
      platforms[platform] = await platformEntry(items, platform, pattern, label, tag, webRoot);
    } catch (error) {
      console.log(`跳过可选平台 ${platform}：${error.message}`);
    }
  }

  if (process.env.SKIP_UPDATE_URL_PROBE !== "1") {
    for (const [platform, entry] of Object.entries(platforms)) {
      const status = await assertReachable(entry.url, platform);
      console.log(`更新地址可达 ${platform}：HTTP ${status}`);
    }
  }

  const feed = {
    version: tag.slice(1),
    notes: release.body || "",
    pub_date: new Date().toISOString(),
    platforms,
  };
  await uploadLatestJson(release, items, feed);
  await validFeed(release, await assets(release.id));
  summary(`已修复 ${tag} 的 latest.json，平台：${Object.keys(platforms).join("、")}。${release.html_url}`);
}

/**
 * 按提交历史重算某个已发布版本的说明，并回写 Release 正文与 latest.json.notes。
 *
 * 只改文字：不重新打包、不动标签、安装包、签名与平台下载地址。
 * 用于修复历史版本（如 v0.2.28 仍显示 v0.2.0 的两条 PR）而不必重新发版。
 *
 *   node scripts/github-release.mjs refresh-notes v0.2.28
 */
async function refreshNotes(tag) {
  if (!/^v\d+\.\d+\.\d+/.test(tag || ""))
    throw new Error("用法：node scripts/github-release.mjs refresh-notes vX.Y.Z");
  const release = (await releases()).find((item) => item.tag_name === tag);
  if (!release) throw new Error(`找不到标签 ${tag} 对应的 Release`);

  let notes;
  try {
    notes = generateNotesForTag(tag, { repository: repository || undefined }).text;
  } catch (error) {
    throw new Error(`无法根据 Git 历史生成 ${tag} 的发版说明（需要完整历史与标签）：${error.message}`);
  }

  await request(`/releases/${release.id}`, { method: "PATCH", body: { body: notes } });
  const items = await assets(release.id);
  const feedAsset = items.find((item) => item.name === "latest.json" && item.size > 0);
  if (release.draft || !feedAsset) {
    summary(`已更新 ${tag} 的 Release 说明（尚无更新清单）。${release.html_url}`);
    return;
  }

  const feed = JSON.parse(await request(`/releases/assets/${feedAsset.id}`, { binary: true }));
  if (feed.version !== tag.slice(1)) throw new Error("latest.json 版本与标签不一致");
  feed.notes = notes;
  feed.pub_date = new Date().toISOString();
  await uploadLatestJson(release, items, feed);
  await validFeed(release, await assets(release.id));
  summary(`已更新 ${tag} 的 Release 说明与 latest.json notes，未改动安装包与平台地址。${release.html_url}`);
}

try {
  if (!repository || !token) throw new Error("缺少 GITHUB_REPOSITORY 或 GITHUB_TOKEN");
  const mode = process.argv[2];
  if (mode === "prepare") await prepare();
  else if (mode === "publish") await publish();
  else if (mode === "repair-feed") await repairFeed(process.argv[3]);
  else if (mode === "refresh-notes") await refreshNotes(process.argv[3]);
  else throw new Error("用法：node scripts/github-release.mjs prepare|publish|repair-feed|refresh-notes vX.Y.Z");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
