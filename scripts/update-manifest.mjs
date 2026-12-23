#!/usr/bin/env node
/**
 * 生成并签名 Windows 自动更新清单 updates-win32-x64.json（SignedUpdateManifest schema 2）。
 *
 * 应用端（apps/workbench/src/update-discovery.ts）会在 GitHub Releases 里找名为
 * updates-win32-x64.json 的附件，用安装目录 runtime-keys/trusted-keys.json 里的公钥验签，
 * 因此清单的 repo / 资源 URL / 字段必须严格符合 packages/workbench/runtime-installer/src/update-manifest.ts 的校验规则。
 *
 * 用法（在仓库根目录执行）：
 *   node scripts/update-manifest.mjs \
 *     --installer ../release/installer/Tarness-Setup-0.1.1.exe \
 *     --version 0.1.1 --channel stable \
 *     --private-key keys/update-signing-private.pem
 *
 * 常用可选参数：
 *   --repo TBDengTa/tarness       GitHub 仓库（必须与应用里写死的 repo 一致）
 *   --tag v0.1.1                   Release 标签，默认 v<version>
 *   --sequence <n>                 清单序号（必须比同通道上一次发布大），默认取当前 Unix 秒
 *   --key-id tarness-update-1      签名密钥 ID（与 trusted-keys.json 里的键一致）
 *   --min-app-version <ver>        允许自动升级到此版本的最低桌面版本，默认等于 --version
 *   --studio-protocol-min / -max   桌面协议版本范围，默认 1 / 1
 *   --notes-url <url>              Release 页面地址，默认 https://github.com/<repo>/releases/tag/<tag>
 *   --platform win32-x64           目标平台，默认 win32-x64
 *   --out <path>                   输出路径，默认与安装包同目录的 updates-win32-x64.json
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIGNING_PREFIX = "omp-studio-update-v2\n";
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u;
const ASSET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,220}$/u;
const PLATFORMS = new Set(["win32-x64", "win32-arm64", "darwin-arm64", "linux-x64"]);

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) throw new Error(`无法识别的参数：${token}`);
    const key = token.slice(2);
    if (key === "help" || key === "h") { args.help = true; continue; }
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) throw new Error(`参数 --${key} 缺少值`);
    args[key] = value;
  }
  return args;
}

/** 与 canonicalUpdateJson 完全一致：对象键按字典序排序、无空白。 */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function streamDigests(path) {
  return new Promise((resolvePromise, reject) => {
    const sha256 = createHash("sha256");
    const sha512 = createHash("sha512");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", chunk => { sha256.update(chunk); sha512.update(chunk); });
    stream.on("end", () => resolvePromise({ sha256: sha256.digest("hex"), sha512: sha512.digest("base64") }));
  });
}

async function describeAsset(assetPath, repo, tag) {
  const asset = basename(assetPath);
  if (!ASSET_RE.test(asset)) throw new Error(`附件名不符合 GitHub/清单规则：${asset}`);
  const { size } = statSync(assetPath);
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`附件为空或过大：${assetPath}`);
  const { sha256, sha512 } = await streamDigests(assetPath);
  return {
    asset,
    url: `https://github.com/${repo}/releases/download/${tag}/${asset}`,
    size,
    sha256,
    sha512,
  };
}

function readVersionFromPackage() {
  try {
    return JSON.parse(readFileSync(join(repoRoot, "apps", "workbench", "package.json"), "utf8")).version;
  } catch {
    return undefined;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]); return; }
  if (!args.installer) throw new Error("缺少 --installer <Tarness-Setup-x.y.z.exe>");
  const installerPath = resolve(args.installer);
  if (!existsSync(installerPath)) throw new Error(`找不到安装包：${installerPath}`);
  if (!installerPath.toLowerCase().endsWith(".exe")) throw new Error("Windows 安装包必须是 .exe");
  const blockmapPath = `${installerPath}.blockmap`;
  if (!existsSync(blockmapPath)) throw new Error(`找不到 blockmap：${blockmapPath}（electron-builder 构建安装包时会生成）`);

  let version = args.version ?? readVersionFromPackage();
  if (!version || !VERSION_RE.test(version)) throw new Error(`版本号无效：${version ?? "(空)"}`);
  const channel = args.channel ?? "stable";
  if (channel !== "stable" && channel !== "canary") throw new Error("--channel 只能是 stable 或 canary");
  const repo = args.repo ?? "TBDengTa/tarness";
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repo)) throw new Error(`--repo 格式应为 owner/name：${repo}`);
  const platform = args.platform ?? "win32-x64";
  if (!PLATFORMS.has(platform)) throw new Error(`不支持的平台：${platform}`);
  const tag = args.tag ?? `v${version}`;
  const sequence = args.sequence === undefined ? Math.floor(Date.now() / 1000) : Number(args.sequence);
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error("--sequence 必须是正整数");
  const keyId = args["key-id"] ?? "tarness-update-1";
  const minAppVersion = args["min-app-version"] ?? version;
  if (!VERSION_RE.test(minAppVersion)) throw new Error(`--min-app-version 无效：${minAppVersion}`);
  const protocolMin = Number(args["studio-protocol-min"] ?? 1);
  const protocolMax = Number(args["studio-protocol-max"] ?? 1);
  if (!Number.isSafeInteger(protocolMin) || !Number.isSafeInteger(protocolMax) || protocolMin < 1 || protocolMin > protocolMax) {
    throw new Error("桌面协议版本范围无效");
  }
  const notesUrl = args["notes-url"] ?? `https://github.com/${repo}/releases/tag/${tag}`;
  const privateKeyPath = resolve(args["private-key"] ?? join(repoRoot, "keys", "update-signing-private.pem"));
  if (!existsSync(privateKeyPath)) throw new Error(`找不到私钥：${privateKeyPath}（先运行 node scripts/update-keygen.mjs 生成）`);
  const outPath = resolve(args.out ?? join(dirname(installerPath), `updates-${platform}.json`));

  const installer = await describeAsset(installerPath, repo, tag);
  if (!installer.asset.endsWith(".exe")) throw new Error("app 更新附件必须以 .exe 结尾");
  const blockmap = await describeAsset(blockmapPath, repo, tag);
  if (blockmap.asset !== `${installer.asset}.blockmap`) throw new Error("blockmap 附件名必须是安装包名加 .blockmap");

  const manifest = {
    schema: 2,
    repo,
    platform,
    generatedAt: new Date().toISOString(),
    releaseNotesUrl: notesUrl,
    app: {
      version,
      sequence,
      channel,
      file: installer,
      blockmap,
      minAppVersion,
      studioProtocol: { min: protocolMin, max: protocolMax },
    },
  };

  const privateKey = createPrivateKey(readFileSync(privateKeyPath, "utf8"));
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("私钥不是 ed25519（先运行 node scripts/update-keygen.mjs 生成）");
  const signingBytes = Buffer.from(`${SIGNING_PREFIX}${canonicalJson(manifest)}`, "utf8");
  const signature = sign(null, signingBytes, privateKey).toString("base64url");
  const envelope = { manifest, signature: { algorithm: "ed25519", keyId, value: signature } };

  // 自检：用私钥推导出的公钥按应用端同样的规则验签，避免生成一个装不上/验不过的清单。
  const publicKey = createPublicKey(privateKey);
  if (!verify(null, signingBytes, publicKey, Buffer.from(signature, "base64url"))) throw new Error("清单签名自检失败");
  for (const asset of [installer, blockmap]) {
    if (!asset.url.startsWith(`https://github.com/${repo}/releases/download/`)) throw new Error("附件 URL 不在 release 仓库内");
    if (!/^[a-f0-9]{64}$/u.test(asset.sha256)) throw new Error("sha256 格式错误");
    if (!/^[A-Za-z0-9+/]{86}==$/u.test(asset.sha512)) throw new Error("sha512 格式错误");
  }

  writeFileSync(outPath, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");
  console.log("已生成签名更新清单：");
  console.log(`  输出文件 : ${outPath}`);
  console.log(`  仓库     : ${repo}`);
  console.log(`  标签     : ${tag}`);
  console.log(`  版本     : ${version}（${channel}），序号 ${sequence}，最低桌面版本 ${minAppVersion}`);
  console.log(`  安装包   : ${installer.asset}  ${installer.size} 字节`);
  console.log(`  签名     : ${keyId}  ${signature.slice(0, 24)}…`);
  console.log("");
  console.log("下一步：node scripts/publish-release.mjs --tag " + tag + " --channel " + channel + " --dir " + JSON.stringify(dirname(installerPath)));
}

main().catch(error => { console.error(`错误：${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; });