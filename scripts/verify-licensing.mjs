#!/usr/bin/env node
/**
 * 素材与许可声明校验：
 * 1) LICENSE 为 MIT，且存在 THIRD-PARTY-NOTICES.md；
 * 2) public/ 只允许白名单内的自有素材，src/assets/ 若存在必须为空；
 * 3) public/ 中每个素材都必须在 THIRD-PARTY-NOTICES.md 中登记来源；
 * 4) 仓库内 SVG 不得命中已知第三方标识特征（Tauri Logo、Vite / React 模板图标）；
 * 5) tauri.conf.json 的 bundle.icon 与 index.html 的 favicon 指向的文件必须存在。
 *
 * 背景：复审指出 public/tauri.svg 与 Tauri 官方模板标识相同，官方将 Logo 单列为
 * CC-BY-NC-ND，而仓库只提供自身 MIT，缺少署名与许可说明。该文件已删除，本脚本
 * 用于防止同类第三方标识再次进入构建产物（Vite 会把 public/ 整体拷贝进 dist）。
 *
 * 用法：node scripts/verify-licensing.mjs
 * 退出码 0 表示通过，1 表示失败。
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// 自有静态资源白名单：新增素材或脚本必须先登记到 THIRD-PARTY-NOTICES.md，再写进这里。
const PUBLIC_ALLOWLIST = new Set(["app-icon.png", "app-logo.png", "favicon.png", "theme-boot.js"]);
// src/assets 下的素材同样需要登记；当前为空，故白名单为空。
const SRC_ASSET_ALLOWLIST = new Set();

// 已知第三方标识特征：命中即视为把官方 Logo / 模板图标带回了仓库。
const FORBIDDEN_SVG_SIGNATURES = [
  { id: "Tauri Logo 主色 #FFC131", pattern: /#ffc131/i },
  { id: "Tauri Logo 辅色 #24C8DB", pattern: /#24c8db/i },
  { id: "Tauri Logo 路径起点", pattern: /M143\.143\s+84C143\.143/i },
  { id: "Vite 模板图标 viewBox", pattern: /viewBox="0 0 410 404"/ },
  { id: "React 模板图标主色 #00D8FF", pattern: /#00d8ff/i },
];

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "target", "test-results", "playwright-report"]);

let failures = 0;
const ok = (msg) => console.log(`  PASS ${msg}`);
const bad = (msg) => {
  console.error(`  FAIL ${msg}`);
  failures++;
};

const read = (rel) => readFileSync(join(root, rel), "utf8");
const exists = (rel) => existsSync(join(root, rel));

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name), out);
    } else {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function checkLicenseFiles() {
  console.log("[1/5] 许可与声明文件");
  if (!exists("LICENSE")) return bad("缺少 LICENSE");
  const license = read("LICENSE");
  license.startsWith("MIT License") ? ok("LICENSE 为 MIT") : bad("LICENSE 不是 MIT 全文");
  /Copyright \(c\) \d{4}/.test(license) ? ok("LICENSE 含版权行") : bad("LICENSE 缺少版权行");

  if (!exists("THIRD-PARTY-NOTICES.md")) {
    return bad("缺少 THIRD-PARTY-NOTICES.md（素材来源与历史署名必须成文）");
  }
  const notice = read("THIRD-PARTY-NOTICES.md");
  const required = ["Alve Larsson", "CC-BY-NC-ND", "tauri.svg"];
  const missing = required.filter((token) => !notice.includes(token));
  if (missing.length) bad(`THIRD-PARTY-NOTICES.md 缺少关键条目：${missing.join("、")}`);
  else ok("THIRD-PARTY-NOTICES.md 含历史标识署名与许可说明");

  if (!exists("public/app-icon.png")) bad("缺少应用图标源文件 public/app-icon.png");
  else ok("自有应用图标存在");
}

function checkAllowlists() {
  console.log("[2/5] 素材白名单");
  const publicDir = join(root, "public");
  const publicFiles = existsSync(publicDir)
    ? readdirSync(publicDir).filter((name) => statSync(join(publicDir, name)).isFile())
    : [];
  const unexpected = publicFiles.filter((name) => !PUBLIC_ALLOWLIST.has(name));
  if (unexpected.length) {
    bad(
      `public/ 出现未登记素材：${unexpected.join("、")}；` +
        "请先确认其来源与许可，登记到 THIRD-PARTY-NOTICES.md，再加入白名单"
    );
  } else {
    ok(`public/ 仅含白名单素材（${publicFiles.join("、") || "空"}）`);
  }

  const srcAssets = join(root, "src", "assets");
  if (existsSync(srcAssets)) {
    const files = walk(srcAssets).filter((file) => !SRC_ASSET_ALLOWLIST.has(file.split(sep).pop()));
    files.length ? bad(`src/assets/ 出现未登记素材：${files.map((f) => relative(root, f)).join("、")}`) : ok("src/assets/ 无未登记素材");
  } else {
    ok("src/assets/ 不存在（模板图标已清理）");
  }
}

function checkProvenance() {
  console.log("[3/5] 素材来源登记");
  const publicDir = join(root, "public");
  if (!existsSync(publicDir)) return ok("public/ 不存在，跳过");
  const notice = read("THIRD-PARTY-NOTICES.md");
  const unregistered = readdirSync(publicDir).filter(
    (name) => statSync(join(publicDir, name)).isFile() && !notice.includes(name)
  );
  unregistered.length
    ? bad(`public/ 中未在 THIRD-PARTY-NOTICES.md 登记的文件：${unregistered.join("、")}`)
    : ok("public/ 全部素材均已在 THIRD-PARTY-NOTICES.md 登记");
}

function checkForbiddenSignatures() {
  console.log("[4/5] 第三方标识特征扫描");
  const hits = [];
  for (const file of walk(root).filter((file) => file.toLowerCase().endsWith(".svg"))) {
    const content = readFileSync(file, "utf8");
    for (const { id, pattern } of FORBIDDEN_SVG_SIGNATURES) {
      if (pattern.test(content)) hits.push(`${relative(root, file)} -> ${id}`);
    }
  }
  if (hits.length) {
    bad(`SVG 命中已知第三方标识特征（${hits.length} 处）：`);
    hits.forEach((hit) => console.error(`         ${hit}`));
  } else {
    ok("未发现 Tauri / Vite / React 模板标识特征");
  }
}

function checkReferences() {
  console.log("[5/5] 引用完整性");
  const tauri = JSON.parse(read("src-tauri/tauri.conf.json"));
  const iconList = tauri?.bundle?.icon ?? [];
  const missingIcons = iconList.filter((icon) => !exists(join("src-tauri", icon)));
  if (!iconList.length) bad("tauri.conf.json 未声明 bundle.icon");
  else if (missingIcons.length) bad(`bundle.icon 指向的文件不存在：${missingIcons.join("、")}`);
  else ok(`bundle.icon 全部存在（${iconList.length} 个）`);

  const html = read("index.html");
  const href = (html.match(/<link[^>]+rel="icon"[^>]+href="([^"]+)"/) || [])[1];
  if (!href) return bad("index.html 缺少 favicon 声明");
  // Vite 把 public/ 作为站点根目录，故 /x.svg 实际对应 public/x.svg。
  const rel = href.replace(/^\//, "");
  exists(join("public", rel)) ? ok(`favicon 指向存在文件 ${href}（public/${rel}）`) : bad(`favicon 指向不存在的文件 ${href}`);
}

console.log("校验素材与许可声明...");
checkLicenseFiles();
checkAllowlists();
checkProvenance();
checkForbiddenSignatures();
checkReferences();

if (failures > 0) {
  console.error(`\n素材与许可校验失败：${failures} 项`);
  process.exit(1);
}
console.log("\n素材与许可校验通过。");
