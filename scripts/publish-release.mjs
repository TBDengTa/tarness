#!/usr/bin/env node
/**
 * 把安装包、blockmap 与签名更新清单发布到 GitHub Releases（不依赖 gh CLI）。
 *   - stable 通道：正式 Release，设为 latest；
 *   - canary 通道：预发布 Release（prerelease=true），设置页打开“接收预览版更新”的客户端才会看到；
 *   - Release 不存在会自动创建；已存在则复用并覆盖同名附件，可重复运行。
 *
 * 需要环境变量 GITHUB_TOKEN（或 GH_TOKEN），对目标仓库有 Contents: Read and write 权限。
 *
 * 用法：
 *   node scripts/publish-release.mjs --tag v0.1.1 --channel stable --dir ../release/installer
 *   node scripts/publish-release.mjs --tag v0.1.2-canary.1 --channel canary --dir ../release/installer
 * 可选：
 *   --repo TBDengTa/tarness       目标仓库（与更新清单里的 repo 一致）
 *   --files a.exe,a.exe.blockmap,updates-win32-x64.json   明确指定要上传的文件
 *   --title "Tarness 0.1.1"        Release 标题
 *   --notes "更新说明" / --notes-file <path>
 *   --draft                        存为草稿
 *   --dry-run                      只打印将执行的请求，不真正调用 API
 */
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { request as httpsRequest } from "node:https";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) throw new Error(`无法识别的参数：${token}`);
    const key = token.slice(2);
    if (key === "draft" || key === "dry-run" || key === "help") { args[key] = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`参数 --${key} 缺少值`);
    args[key] = value;
  }
  return args;
}

function resolveFiles(args) {
  if (args.files) {
    return args.files.split(",").map(s => s.trim()).filter(Boolean).map(name => resolve(args.dir ?? ".", name));
  }
  const dir = resolve(args.dir ?? join(repoRoot, "..", "release", "installer"));
  if (!existsSync(dir)) throw new Error(`目录不存在：${dir}`);
  const names = readdirSync(dir);
  const exes = names.filter(n => /^Tarness-Setup-.+\.exe$/u.test(n));
  if (exes.length === 0) throw new Error(`${dir} 下没有 Tarness-Setup-*.exe，请先运行 pnpm run package:installer`);
  if (exes.length > 1) throw new Error(`${dir} 下有多个安装包（${exes.join("、")}），请用 --files 指定要发布的文件`);
  const exe = exes[0];
  const files = [join(dir, exe), join(dir, `${exe}.blockmap`)];
  const manifests = names.filter(n => n === "updates-win32-x64.json");
  if (manifests.length === 0) throw new Error(`${dir} 下没有 updates-win32-x64.json，请先运行 node scripts/update-manifest.mjs`);
  files.push(join(dir, manifests[0]));
  for (const file of files) if (!existsSync(file)) throw new Error(`找不到待发布文件：${file}`);
  return files;
}

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "tarness-release-script",
  };
}

async function api(token, method, path, body) {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: { ...headers(token), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
  return { status: response.status, body: parsed };
}

function uploadAsset(token, uploadUrl, filePath, dryRun) {
  const name = basename(filePath);
  const { size } = statSync(filePath);
  const url = new URL(`${uploadUrl}?name=${encodeURIComponent(name)}`);
  if (dryRun) {
    console.log(`[dry-run] 上传 ${name}（${size} 字节）→ ${url.href}`);
    return Promise.resolve();
  }
  return new Promise((resolvePromise, reject) => {
    const req = httpsRequest({
      hostname: url.hostname,
      path: `${url.pathname}${url.search}`,
      method: "POST",
      headers: { ...headers(token), "Content-Type": "application/octet-stream", "Content-Length": String(size) },
    }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; });
      res.on("end", () => {
        if (res.statusCode === 201 || res.statusCode === 200) resolvePromise();
        else reject(new Error(`上传 ${name} 失败：HTTP ${res.statusCode} ${text.slice(0, 300)}`));
      });
    });
    req.on("error", reject);
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.pipe(req);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]); return; }
  if (!args.tag) throw new Error("缺少 --tag（例如 v0.1.1 或 v0.1.2-canary.1）");
  const tag = args.tag;
  const channel = args.channel ?? (/-canary|canary/i.test(tag) ? "canary" : "stable");
  if (channel !== "stable" && channel !== "canary") throw new Error("--channel 只能是 stable 或 canary");
  const repo = args.repo ?? "TBDengTa/tarness";
  const prerelease = channel === "canary";
  const draft = Boolean(args.draft);
  const dryRun = Boolean(args["dry-run"]);
  const files = resolveFiles(args);
  const title = args.title ?? `Tarness ${tag.replace(/^v/u, "")}`;
  const notes = args["notes-file"] ? readFileSync(resolve(args["notes-file"]), "utf8") : (args.notes ?? "");
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;

  console.log(`仓库：${repo}   标签：${tag}   通道：${channel}${prerelease ? "（预发布）" : ""}${draft ? "（草稿）" : ""}`);
  console.log("待发布文件：");
  for (const file of files) console.log(`  - ${basename(file)}  (${statSync(file).size} 字节)`);

  if (dryRun) {
    console.log(`[dry-run] 创建/复用 Release ${tag}，上传上述 ${files.length} 个附件`);
    return;
  }
  if (!token) throw new Error("缺少 GITHUB_TOKEN（或 GH_TOKEN）环境变量。可在 https://github.com/settings/tokens 生成带 repo 写权限的令牌。");

  const existing = await api(token, "GET", `/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
  let release;
  if (existing.status === 200) {
    release = existing.body;
    console.log(`复用已有 Release：${release.html_url}`);
    const updated = await api(token, "PATCH", `/repos/${repo}/releases/${release.id}`, {
      name: title, body: notes || release.body || "", prerelease, draft,
      make_latest: prerelease ? "false" : "true",
    });
    if (updated.status !== 200) throw new Error(`更新 Release 失败：HTTP ${updated.status} ${JSON.stringify(updated.body).slice(0, 300)}`);
    release = updated.body;
  } else if (existing.status === 404) {
    const created = await api(token, "POST", `/repos/${repo}/releases`, {
      tag_name: tag, name: title, body: notes, prerelease, draft,
      make_latest: prerelease ? "false" : "true",
    });
    if (created.status !== 201) throw new Error(`创建 Release 失败：HTTP ${created.status} ${JSON.stringify(created.body).slice(0, 300)}`);
    release = created.body;
    console.log(`已创建 Release：${release.html_url}`);
  } else {
    throw new Error(`查询 Release 失败：HTTP ${existing.status} ${JSON.stringify(existing.body).slice(0, 300)}`);
  }

  const assets = await api(token, "GET", `/repos/${repo}/releases/${release.id}/assets?per_page=100`);
  if (assets.status !== 200) throw new Error(`读取 Release 附件失败：HTTP ${assets.status}`);
  const wanted = new Set(files.map(file => basename(file)));
  for (const asset of assets.body) {
    if (!wanted.has(asset.name)) continue;
    console.log(`删除同名旧附件：${asset.name}`);
    const deleted = await api(token, "DELETE", `/repos/${repo}/releases/assets/${asset.id}`);
    if (deleted.status !== 204 && deleted.status !== 404) throw new Error(`删除附件 ${asset.name} 失败：HTTP ${deleted.status}`);
  }

  const uploadUrl = String(release.upload_url).replace(/\{\?name,label\}$/u, "");
  for (const file of files) {
    await uploadAsset(token, uploadUrl, file, false);
    console.log(`已上传：${basename(file)}`);
  }
  console.log("");
  console.log(`发布完成：${release.html_url}`);
  console.log(prerelease
    ? "这是预发布版本（Canary）：只有打开“接收预览版更新”的客户端会自动更新到它。"
    : "这是正式版本（Stable）：稳定通道客户端会更新到它。");
}

main().catch(error => { console.error(`错误：${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; });