#!/usr/bin/env node
/**
 * 一键生成 Tarness Windows 安装包（自定义 NSIS 安装壳）。
 *
 * 前置：
 *   1. 已运行 pnpm run package:desktop（或已有 release/Tarness-Preview-<版本>-win32-x64 预打包目录）；
 *   2. 建议已运行 node scripts/update-keygen.mjs 生成更新公钥（apps/workbench/build/runtime-keys）。
 *
 * 本脚本会把更新公钥同步到预打包目录的 runtime-keys/（应用从 $INSTDIR\runtime-keys 读取），
 * 然后调用 electron-builder 以 --prepackaged 方式只做安装壳打包：
 *   产出 ../release/installer/Tarness-Setup-<version>.exe 与 .blockmap
 *
 * 用法：
 *   node scripts/build-installer.mjs [--prepackaged <dir>]
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectRoot = resolve(repoRoot, "..");
const workbenchDir = join(repoRoot, "apps", "workbench");

/** Windows 下个别 Node 版本 fs.cpSync 递归复制目录会崩溃，统一用 robocopy。 */
function copyDirectory(source, destination) {
  if (process.platform === "win32") {
    const result = spawnSync("robocopy", [source, destination, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"], { stdio: "ignore" });
    if (result.status === null || result.status >= 8) throw new Error(`复制目录失败：${source} → ${destination}（robocopy 退出码 ${result.status}）`);
    return;
  }
  spawnSync("cp", ["-R", "-f", `${source}/.`, `${destination}/`], { stdio: "inherit" });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) throw new Error(`无法识别的参数：${token}`);
    const key = token.slice(2);
    const value = argv[++i];
    if (value === undefined) throw new Error(`参数 --${key} 缺少值`);
    args[key] = value;
  }
  return args;
}

function pickPrepackaged(args, version) {
  if (args.prepackaged) {
    const dir = resolve(args.prepackaged);
    if (!existsSync(join(dir, "Tarness.exe"))) throw new Error(`预打包目录里没有 Tarness.exe：${dir}`);
    return dir;
  }
  const releaseRoot = join(projectRoot, "release");
  const preferred = join(releaseRoot, `Tarness-Preview-${version}-win32-x64`);
  if (existsSync(join(preferred, "Tarness.exe"))) return preferred;
  const candidates = existsSync(releaseRoot)
    ? readdirSync(releaseRoot).filter(name => /^Tarness-Preview-.*-win32-x64$/u.test(name) && existsSync(join(releaseRoot, name, "Tarness.exe")))
        .sort((a, b) => statSync(join(releaseRoot, b)).mtimeMs - statSync(join(releaseRoot, a)).mtimeMs)
    : [];
  if (candidates.length === 0) throw new Error(`找不到预打包目录（${preferred}）。请先运行 pnpm run package:desktop，或用 --prepackaged 指定目录。`);
  console.log(`提示：未找到 ${preferred}，改用最新的 ${candidates[0]}`);
  return join(releaseRoot, candidates[0]);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = JSON.parse(readFileSync(join(workbenchDir, "package.json"), "utf8")).version;
  const prepackaged = pickPrepackaged(args, version);

  const publicKeys = join(workbenchDir, "build", "runtime-keys");
  if (existsSync(publicKeys)) {
    copyDirectory(publicKeys, join(prepackaged, "runtime-keys"));
    console.log(`已同步更新公钥到 ${join(prepackaged, "runtime-keys")}`);
  } else {
    console.warn("警告：apps/workbench/build/runtime-keys 不存在；安装出来的应用将没有可信公钥，无法验证自动更新清单。");
    console.warn("      请先运行：node scripts/update-keygen.mjs");
  }

  console.log("electron-builder：正在生成 NSIS 安装包（首次运行可能需要几分钟）…");
  const result = spawnSync(
    "pnpm",
    ["exec", "electron-builder", "--win", "nsis", "--x64", "--prepackaged", prepackaged],
    { cwd: workbenchDir, stdio: "inherit", shell: process.platform === "win32" },
  );
  if (result.status !== 0) throw new Error(`electron-builder 失败（退出码 ${result.status}）`);

  const outDir = join(projectRoot, "release", "installer");
  const installer = join(outDir, `Tarness-Setup-${version}.exe`);
  if (!existsSync(installer)) throw new Error(`构建完成但没找到产物：${installer}`);
  console.log("");
  console.log(`安装包已生成：${installer}（${(statSync(installer).size / 1024 / 1024).toFixed(1)} MB）`);
  console.log(`下一步：node scripts/update-manifest.mjs --installer "${installer}" --version ${version} --channel stable`);
}

try { main(); } catch (error) { console.error(`错误：${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }