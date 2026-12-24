#!/usr/bin/env node
/**
 * 发版脚本 publish 阶段的故障注入测试（本地可跑，无需真实 GitHub）。
 *
 * 背景：旧 `installers()` 对 `.dmg`（macOS）无条件抛错。macOS 产物缺失时，
 * `publish` 会在「校验已通过」之后才崩溃 → Release 永久停在草稿，用户收不到更新。
 * 这类问题在真实 CI 上要等一次完整的 40 分钟打包才会暴露，因此这里用一个
 * 最小 GitHub API 模拟器把 publish 路径完整跑一遍。
 *
 * 覆盖三种场景：
 *   1. macOS 缺失，Windows + Linux 齐全 → 成功，latest.json 只含 win/linux；
 *   2. 全部齐全 → 成功，latest.json 含三个平台；
 *   3. Windows 缺失 → 明确失败（必须平台不能静默跳过）。
 *
 * 用法：node scripts/verify-release-publish.mjs
 * 退出码 0 表示全部通过。
 */

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_ID = 4242;
const UPLOAD_URL = "http://127.0.0.1:{port}/upload/releases/{id}/assets{?name,label}";

/** 构造一个 Release 资产列表。缺哪个平台就不给哪个资产。 */
function buildAssets({ windows = true, linux = true, mac = true } = {}) {
  const list = [];
  let id = 100;
  const add = (name) => {
    list.push({
      id: id++,
      name,
      size: 1024,
      // 关键：资产先落在**草稿** Release 上，GitHub 给的是 untagged 临时地址。
      // 草稿转正式后这些地址会 404，所以清单里绝不能直接抄它。
      browser_download_url: `https://github.com/jpzuo/git-hunk/releases/download/untagged-deadbeef/${name}`,
    });
  };
  if (windows) {
    add("Hunklight_0.3.0_x64-setup.exe");
    add("Hunklight_0.3.0_x64-setup.exe.sig");
  }
  if (linux) {
    add("Hunklight_0.3.0_amd64.AppImage");
    add("Hunklight_0.3.0_amd64.AppImage.sig");
    add("Hunklight_0.3.0_amd64.deb");
  }
  if (mac) {
    add("Hunklight_0.3.0_aarch64.dmg");
    add("Hunklight_0.3.0_aarch64.dmg.sig");
  }
  return list;
}

/** 构造一个与 buildAssets 产物自洽的 latest.json（用于 refresh-notes 场景）。 */
function buildFeed(tag, assets, notes = "旧说明") {
  const url = (name) => `https://github.com/jpzuo/git-hunk/releases/download/${tag}/${encodeURIComponent(name)}`;
  const windows = assets.find((item) => /-setup\.exe$/i.test(item.name));
  const linux = assets.find((item) => /\.AppImage$/i.test(item.name));
  return {
    version: tag.slice(1),
    notes,
    pub_date: "2026-01-01T00:00:00.000Z",
    platforms: {
      "windows-x86_64": { signature: "signature-content", url: url(windows.name) },
      "linux-x86_64": { signature: "signature-content", url: url(linux.name) },
    },
  };
}

/**
 * 启动最小 GitHub API 模拟器。返回 { url, close, uploads, patches }。
 * `body` 可指定 Release 正文；`feed` 存在时模拟一个已发布版本现有的 latest.json。
 */
function startFakeApi(assets, { tag = "v0.3.0", draft = true, body = "notes", feed = null } = {}) {
  const uploads = [];
  const patches = [];
  const deleted = new Set();
  const initialAssets = feed
    ? [...assets, {
        id: 500,
        name: "latest.json",
        size: JSON.stringify(feed).length,
        browser_download_url: "https://example.test/latest.json",
      }]
    : [...assets];
  const initialFeed = feed ? JSON.stringify(feed) : null;
  let currentBody = body;
  // 已「转正式」的标签集合：模拟真实 GitHub —— 草稿期间正式标签地址不可下载。
  const published = new Set(draft ? [] : [tag]);
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (code, body, type = "application/json") => {
      res.writeHead(code, { "Content-Type": type });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const release = {
      id: RELEASE_ID,
      tag_name: tag,
      body: currentBody,
      draft,
      prerelease: false,
      target_commitish: "a".repeat(40),
      html_url: "https://example.test/release",
      upload_url: UPLOAD_URL.replace("{port}", server.address().port),
    };

    // GET /repos/{owner}/{repo}/releases/{id}
    if (req.method === "GET" && /\/releases\/\d+$/.test(url.pathname)) {
      return send(200, release);
    }
    // GET /repos/{owner}/{repo}/releases/download/{tag}/{name} → 更新包可达性探测
    if (req.method === "GET" && /\/releases\/download\//.test(url.pathname)) {
      const rest = url.pathname.split("/releases/download/").pop();
      const [tag, name] = rest.split("/");
      // 只有正式标签下的地址才真实存在；草稿的 untagged-* 地址一律 404（复刻真实行为）。
      if (!tag || !name || tag.startsWith("untagged-")) return send(404, { message: "Not Found" });
      // 真实 GitHub 上，草稿 Release 的正式标签地址同样不存在；只有转正式后才可下载。
      // 这正是「发布前探测」必然 404 的原因，模拟器必须复刻，否则测不出来。
      if (published.has(tag) === false && draft) return send(404, { message: "Not Found" });
      const exists = assets.some((item) => item.name === decodeURIComponent(name));
      if (!exists) return send(404, { message: "Not Found" });
      res.writeHead(206, { "Content-Type": "application/octet-stream", "Content-Range": "bytes 0-0/1024" });
      return res.end("x");
    }
    // GET .../releases/{id}/assets
    if (req.method === "GET" && /\/releases\/\d+\/assets$/.test(url.pathname)) {
      // 上传 latest.json 之后要把新资产也返回，否则 validFeed 会报「缺少 latest.json」
      const uploaded = uploads.map((u, i) => ({
        id: 900 + i,
        name: "latest.json",
        size: u.length,
        browser_download_url: "https://example.test/latest.json",
      }));
      const list = [...initialAssets, ...uploaded].filter((item) => !deleted.has(item.id));
      return send(200, list);
    }
    // GET .../releases  （用于 newerStable 判断；repair-feed 用它按标签找 Release）
    if (req.method === "GET" && /\/releases$/.test(url.pathname)) return send(200, [release]);
    // GET /releases/assets/{id}  → 资产内容
    if (req.method === "GET" && /\/releases\/assets\/\d+$/.test(url.pathname)) {
      const id = Number(url.pathname.split("/").pop());
      if (id === 500 && initialFeed !== null) return send(200, initialFeed, "application/octet-stream");
      if (id >= 900) return send(200, uploads[id - 900], "application/octet-stream");
      return send(200, "signature-content", "application/octet-stream");
    }
    // DELETE /releases/assets/{id}
    if (req.method === "DELETE") {
      if (/\/releases\/assets\/\d+$/.test(url.pathname)) {
        deleted.add(Number(url.pathname.split("/").pop()));
      }
      res.writeHead(204);
      return res.end();
    }
    // POST /upload/... → 记录 latest.json 内容
    if (req.method === "POST" && url.pathname.includes("/upload/")) {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        uploads.push(body);
        send(201, { id: 900, name: "latest.json" });
      });
      return;
    }
    // PATCH /releases/{id} → 记录 draft / make_latest
    if (req.method === "PATCH") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const patch = JSON.parse(body);
        patches.push(patch);
        if (typeof patch.body === "string") currentBody = patch.body;
        // 转为正式后，正式标签地址才开始可下载。
        if (patch.draft === false) published.add(tag);
        send(200, { id: RELEASE_ID, tag_name: tag, draft: patch.draft ?? draft, prerelease: false });
      });
      return;
    }
    send(404, { message: "not found" });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
        uploads,
        patches,
      });
    });
  });
}

function runScript(args, apiUrl, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, "scripts/github-release.mjs"), ...args], {
      cwd: root,
      env: {
        ...process.env,
        GITHUB_REPOSITORY: "jpzuo/git-hunk",
        GITHUB_TOKEN: "fake-token",
        GITHUB_API_URL: apiUrl,
        // 让脚本拼出的「正式标签」下载地址也落在模拟服务上，才能真正校验可达性。
        GITHUB_WEB_URL: apiUrl,
        GITHUB_STEP_SUMMARY: join(process.env.TEMP || "/tmp", "release-summary.md"),
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function runPublish(apiUrl, extraEnv = {}) {
  return runScript(["publish"], apiUrl, {
    RELEASE_ID: String(RELEASE_ID),
    RELEASE_TAG: "v0.3.0",
    ...extraEnv,
  });
}

let failures = 0;
const ok = (msg) => console.log(`  PASS ${msg}`);
const bad = (msg) => {
  console.error(`  FAIL ${msg}`);
  failures++;
};

/**
 * 更新清单里的下载地址必须是**正式标签**下的稳定地址。
 * 之前的 bug：直接抄资产上传时的 `browser_download_url`，那是草稿 Release 的
 * `untagged-…` 临时地址，草稿转正式后一律 404 —— 用户点安装就报
 * `Download request failed with status: 404 Not Found`。
 */
function assertStableUrls(feed) {
  const entries = Object.entries(feed.platforms);
  if (!entries.length) return bad("latest.json 没有任何平台条目");
  for (const [platform, entry] of entries) {
    if (!entry.url.includes("/releases/download/v0.3.0/")) {
      bad(`${platform} 的更新地址不是正式标签地址：${entry.url}`);
      continue;
    }
    if (entry.url.includes("untagged-")) {
      bad(`${platform} 的更新地址指向草稿临时标签：${entry.url}`);
      continue;
    }
    ok(`${platform} 使用正式标签地址`);
  }
}

async function scenario(name, assets, expectSuccess, assert, extraEnv = {}) {
  console.log(`== ${name} ==`);
  const api = await startFakeApi(buildAssets(assets));
  const result = await runPublish(api.url, extraEnv);
  await api.close();

  const feed = api.uploads.length ? JSON.parse(api.uploads[0]) : null;
  if (expectSuccess && result.code !== 0) {
    bad(`应当成功，实际退出码 ${result.code}：${(result.stderr || result.stdout).slice(0, 300)}`);
    return;
  }
  if (!expectSuccess && result.code === 0) {
    bad("应当失败但成功了");
    return;
  }
  ok(expectSuccess ? "发布成功" : "按预期失败");
  assert({ uploads: api.uploads, patches: api.patches, result, feed });
}

await scenario(
  "macOS 缺失，Windows + Linux 齐全",
  { mac: false },
  true,
  ({ uploads }) => {
    if (uploads.length === 0) return bad("未上传 latest.json");
    const feed = JSON.parse(uploads[0]);
    if (feed.notes === "notes") ok("latest.json notes 来自 Release 正文");
    else bad(`latest.json notes 未使用 Release 正文：${JSON.stringify(feed.notes).slice(0, 120)}`);
    const keys = Object.keys(feed.platforms).sort();
    if (keys.join(",") === "linux-x86_64,windows-x86_64") ok("latest.json 只含 windows + linux");
    else bad(`latest.json 平台集合错误：${keys.join(",")}`);
    assertStableUrls(feed);
  },
);

await scenario("三平台齐全", {}, true, ({ uploads }) => {
  const feed = JSON.parse(uploads[0]);
  const keys = Object.keys(feed.platforms).sort();
  if (keys.join(",") === "darwin-aarch64,linux-x86_64,windows-x86_64")
    ok("latest.json 含三个平台");
  else bad(`latest.json 平台集合错误：${keys.join(",")}`);
  assertStableUrls(feed);
});

await scenario("Windows 缺失（必须平台）", { windows: false }, false, ({ result }) => {
  const text = `${result.stdout}${result.stderr}`;
  if (/Windows/.test(text)) ok("错误信息指明缺少 Windows 安装包");
  else bad(`错误信息未指明具体平台：${text.slice(0, 200)}`);
});

// 回归守护：清单绝不能引用草稿临时地址（草稿转正式后一律 404）。
await scenario("清单不得引用草稿临时地址", {}, true, ({ feed }) => {
  if (!feed) return bad("未上传 latest.json");
  if (JSON.stringify(feed).includes("untagged-")) bad("清单仍然引用了草稿临时地址");
  else ok("清单未引用草稿临时地址");
});
// 关键回归：草稿状态下正式标签地址**必然** 404（真实 GitHub 就是这么行为）。
// 因此可达性探测只能在转正式之后做；在发布前探测会让每次发版都失败。
await scenario("草稿阶段不做可达性探测，发布后探测通过", {}, true, ({ result, patches }) => {
  const text = `${result.stdout}${result.stderr}`;
  if (/不可用/.test(text)) bad(`发布被地址探测误拦：${text.slice(0, 300)}`);
  else ok("发布未被误拦");
  if (!patches.some((patch) => patch.draft === false)) bad("没有转为正式 Release");
  else ok("已转为正式 Release");
  if (/更新地址可达 windows-x86_64/.test(text)) ok("转正式后探测到地址可达");
  else bad(`转正式后未探测可达性：${text.slice(0, 300)}`);
});
// 用一个一定连不上的站点根，验证发布后探测失败会让作业明确失败。
await scenario("发布后地址不可达必须报错", {}, false, ({ result }) => {
  const text = `${result.stdout}${result.stderr}`;
  if (/不可用/.test(text) && /repair-feed/.test(text)) ok("连接失败被拦下并提示 repair-feed");
  else bad(`连接失败未被拦下：${text.slice(0, 300)}`);
}, { GITHUB_WEB_URL: "http://127.0.0.1:59999" });

// ---- repair-feed：修复**已发布**但清单地址错乱的旧版本 ----------------------
// 线上 0.2.1–0.2.3 的 latest.json 都写了草稿临时地址，重新发版修不了用户已装的版本。
console.log("== repair-feed 重写已发布版本的清单 ==");
{
  const api = await startFakeApi(buildAssets({ mac: true }), { tag: "v0.2.3", draft: false });
  const result = await runScript(["repair-feed", "v0.2.3"], api.url);
  await api.close();
  if (result.code !== 0) {
    bad(`repair-feed 应当成功，实际退出码 ${result.code}：${(result.stderr || result.stdout).slice(0, 300)}`);
  } else {
    ok("repair-feed 执行成功");
    if (api.uploads.length === 0) {
      bad("repair-feed 未重新上传 latest.json");
    } else {
      const feed = JSON.parse(api.uploads[0]);
      if (feed.version !== "0.2.3") bad(`清单版本错误：${feed.version}`);
      else ok("清单版本保持 0.2.3");
      const urls = Object.values(feed.platforms).map((entry) => entry.url);
      if (urls.every((url) => url.includes("/releases/download/v0.2.3/"))) {
        ok("全部地址改用正式标签 v0.2.3");
      } else {
        bad(`仍有地址未使用正式标签：${urls.join(", ")}`);
      }
      if (JSON.stringify(feed).includes("untagged-")) bad("清单仍包含 untagged 临时地址");
      else ok("清单不再包含 untagged 临时地址");
    }
  }
}

// ---- refresh-notes：不重新打包，重算已发布版本的说明 -----------------------
console.log("== refresh-notes 重算已发布版本的 Release 说明 ==");
{
  const tag = "v0.2.3";
  const assets = buildAssets();
  const feed = buildFeed(tag, assets);
  const api = await startFakeApi(assets, { tag, draft: false, body: "旧说明", feed });
  const result = await runScript(["refresh-notes", tag], api.url);
  await api.close();

  if (result.code !== 0) {
    bad(`refresh-notes 应当成功，实际退出码 ${result.code}：${(result.stderr || result.stdout).slice(0, 300)}`);
  } else {
    // v0.2.3 的真实提交是 fix(licensing): 移除模板残留的 Tauri 标识并补齐第三方素材署名。
    const expected = "移除模板残留的 Tauri 标识";
    const patched = api.patches.find((patch) => typeof patch.body === "string");
    if (patched?.body.includes(expected)) ok("Release 正文换成了按提交历史生成的真实说明");
    else bad(`Release 正文没有被更新：${JSON.stringify(patched)?.slice(0, 160)}`);

    if (api.uploads.length === 0) {
      bad("refresh-notes 未重写 latest.json");
    } else {
      const uploaded = JSON.parse(api.uploads[api.uploads.length - 1]);
      if (uploaded.version === "0.2.3" && uploaded.notes.includes(expected)) {
        ok("latest.json 的 notes 已更新，版本号保持不变");
      } else {
        bad(`latest.json notes 未更新或版本号被改动：${JSON.stringify(uploaded.notes).slice(0, 120)}`);
      }
      if (JSON.stringify(uploaded.platforms) === JSON.stringify(feed.platforms)) {
        ok("平台下载地址与签名原样保留");
      } else {
        bad("refresh-notes 不应改动平台下载地址或签名");
      }
    }
  }
}

console.log("");
if (failures === 0) {
  console.log("publish / repair-feed 故障注入全部通过 ✅");
  process.exit(0);
} else {
  console.error(`publish / repair-feed 故障注入失败：${failures} 项 ❌`);
  process.exit(1);
}
