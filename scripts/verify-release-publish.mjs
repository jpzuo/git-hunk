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
      browser_download_url: `https://example.test/${name}`,
    });
  };
  if (windows) {
    add("git-hunk_0.3.0_x64-setup.exe");
    add("git-hunk_0.3.0_x64-setup.exe.sig");
  }
  if (linux) {
    add("git-hunk_0.3.0_amd64.AppImage");
    add("git-hunk_0.3.0_amd64.AppImage.sig");
    add("git-hunk_0.3.0_amd64.deb");
  }
  if (mac) {
    add("git-hunk_0.3.0_aarch64.dmg");
    add("git-hunk_0.3.0_aarch64.dmg.sig");
  }
  return list;
}

/** 启动最小 GitHub API 模拟器。返回 { url, close, uploads }。 */
function startFakeApi(assets) {
  const uploads = [];
  const patches = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (code, body, type = "application/json") => {
      res.writeHead(code, { "Content-Type": type });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };

    // GET /repos/{owner}/{repo}/releases/{id}
    if (req.method === "GET" && /\/releases\/\d+$/.test(url.pathname)) {
      return send(200, {
        id: RELEASE_ID,
        tag_name: "v0.3.0",
        body: "notes",
        draft: true,
        prerelease: false,
        target_commitish: "a".repeat(40),
        html_url: "https://example.test/release",
        upload_url: UPLOAD_URL.replace("{port}", server.address().port),
      });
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
      return send(200, [...assets, ...uploaded]);
    }
    // GET .../releases  （用于 newerStable 判断）
    if (req.method === "GET" && /\/releases$/.test(url.pathname)) return send(200, []);
    // GET /releases/assets/{id}  → 资产内容
    if (req.method === "GET" && /\/releases\/assets\/\d+$/.test(url.pathname)) {
      const id = Number(url.pathname.split("/").pop());
      if (id >= 900) return send(200, uploads[id - 900], "application/octet-stream");
      return send(200, "signature-content", "application/octet-stream");
    }
    // DELETE /releases/assets/{id}
    if (req.method === "DELETE") {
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
        patches.push(JSON.parse(body));
        send(200, { id: RELEASE_ID, tag_name: "v0.3.0", draft: false, prerelease: false });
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

function runPublish(apiUrl) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, "scripts/github-release.mjs"), "publish"], {
      cwd: root,
      env: {
        ...process.env,
        GITHUB_REPOSITORY: "jpzuo/git-hunk",
        GITHUB_TOKEN: "fake-token",
        GITHUB_API_URL: apiUrl,
        RELEASE_ID: String(RELEASE_ID),
        RELEASE_TAG: "v0.3.0",
        GITHUB_STEP_SUMMARY: join(process.env.TEMP || "/tmp", "release-summary.md"),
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

let failures = 0;
const ok = (msg) => console.log(`  PASS ${msg}`);
const bad = (msg) => {
  console.error(`  FAIL ${msg}`);
  failures++;
};

async function scenario(name, assets, expectSuccess, assert) {
  console.log(`== ${name} ==`);
  const api = await startFakeApi(buildAssets(assets));
  const result = await runPublish(api.url);
  await api.close();

  if (expectSuccess && result.code !== 0) {
    bad(`应当成功，实际退出码 ${result.code}：${(result.stderr || result.stdout).slice(0, 300)}`);
    return;
  }
  if (!expectSuccess && result.code === 0) {
    bad("应当失败但成功了");
    return;
  }
  ok(expectSuccess ? "发布成功" : "按预期失败");
  assert({ uploads: api.uploads, patches: api.patches, result });
}

await scenario(
  "macOS 缺失，Windows + Linux 齐全",
  { mac: false },
  true,
  ({ uploads }) => {
    if (uploads.length === 0) return bad("未上传 latest.json");
    const feed = JSON.parse(uploads[0]);
    const keys = Object.keys(feed.platforms).sort();
    if (keys.join(",") === "linux-x86_64,windows-x86_64") ok("latest.json 只含 windows + linux");
    else bad(`latest.json 平台集合错误：${keys.join(",")}`);
  },
);

await scenario("三平台齐全", {}, true, ({ uploads }) => {
  const keys = Object.keys(JSON.parse(uploads[0]).platforms).sort();
  if (keys.join(",") === "darwin-aarch64,linux-x86_64,windows-x86_64")
    ok("latest.json 含三个平台");
  else bad(`latest.json 平台集合错误：${keys.join(",")}`);
});

await scenario("Windows 缺失（必须平台）", { windows: false }, false, ({ result }) => {
  const text = `${result.stdout}${result.stderr}`;
  if (/Windows/.test(text)) ok("错误信息指明缺少 Windows 安装包");
  else bad(`错误信息未指明具体平台：${text.slice(0, 200)}`);
});

console.log("");
if (failures === 0) {
  console.log("publish 故障注入全部通过 ✅");
  process.exit(0);
} else {
  console.error(`publish 故障注入失败：${failures} 项 ❌`);
  process.exit(1);
}
