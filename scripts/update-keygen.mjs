#!/usr/bin/env node
/**
 * 生成 Tarness 自动更新签名用的 ed25519 密钥对。
 *
 * 产出：
 *   1. 私钥（只能自己保管，不要提交到仓库、不要放进安装包）：
 *        默认 <repo>/keys/update-signing-private.pem
 *      生成更新清单时用 `node scripts/update-manifest.mjs --private-key <私钥>` 签名。
 *   2. 公钥（随安装包一起分发到安装目录的 runtime-keys/，应用用它校验更新清单）：
 *        默认 <repo>/apps/workbench/build/runtime-keys/<keyId>.pem
 *        + trusted-keys.json（{ "keys": { "<keyId>": "<keyId>.pem" } }）
 *
 * 用法：
 *   node scripts/update-keygen.mjs [--key-id tarness-update-1] [--private-key <path>] [--public-dir <dir>] [--force]
 */
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) throw new Error(`无法识别的参数：${token}`);
    const key = token.slice(2);
    if (key === "force") { args.force = true; continue; }
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) throw new Error(`参数 --${key} 缺少值`);
    args[key] = value;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const keyId = args["key-id"] ?? "tarness-update-1";
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) throw new Error("--key-id 只能包含字母、数字、点、下划线和连字符");
  const privateKeyPath = resolve(args["private-key"] ?? join(repoRoot, "keys", "update-signing-private.pem"));
  const publicDir = resolve(args["public-dir"] ?? join(repoRoot, "apps", "workbench", "build", "runtime-keys"));
  const publicKeyPath = join(publicDir, `${keyId}.pem`);
  const trustedKeysPath = join(publicDir, "trusted-keys.json");

  if (existsSync(privateKeyPath) && !args.force) {
    throw new Error(`私钥已存在：${privateKeyPath}\n为避免旧安装包失效，默认不覆盖。确实要重新生成请加 --force（旧安装包将无法验证新清单）。`);
  }

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
  const publicPem = publicKey.export({ type: "spki", format: "pem" });

  mkdirSync(dirname(privateKeyPath), { recursive: true });
  writeFileSync(privateKeyPath, privatePem, { encoding: "utf8", mode: 0o600 });

  mkdirSync(publicDir, { recursive: true });
  writeFileSync(publicKeyPath, publicPem, { encoding: "utf8" });

  let trusted = { keys: {} };
  if (existsSync(trustedKeysPath)) {
    try {
      const parsed = JSON.parse(readFileSync(trustedKeysPath, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.keys && typeof parsed.keys === "object") trusted = parsed;
    } catch { /* 旧文件损坏时重建 */ }
  }
  trusted.keys[keyId] = `${keyId}.pem`;
  writeFileSync(trustedKeysPath, `${JSON.stringify(trusted, null, 2)}\n`, "utf8");

  const fingerprint = createHash("sha256").update(publicPem).digest("hex").slice(0, 16);
  console.log("已生成更新签名密钥对：");
  console.log(`  keyId        : ${keyId}`);
  console.log(`  私钥(保密)   : ${privateKeyPath}`);
  console.log(`  公钥(随包)   : ${publicKeyPath}`);
  console.log(`  公钥表       : ${trustedKeysPath}  (指纹 ${fingerprint}…)`);
  console.log("");
  console.log("下一步：");
  console.log("  1. 运行 pnpm run package:installer（会把 runtime-keys/ 一起打进安装包）；");
  console.log("  2. 运行 node scripts/update-manifest.mjs 生成签名更新清单；");
  console.log("  3. 运行 node scripts/publish-release.mjs 发布到 GitHub Releases。");
  console.log(`提示：私钥请备份到安全位置，并确认它不在 Git 仓库内（当前路径：${relative(process.cwd(), privateKeyPath) || privateKeyPath}）。`);
}

try { main(); } catch (error) { console.error(`错误：${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }