/**
 * Vendor pinned Agent CLIs into `.cache/desktop-engines/<platform>-<arch>/`.
 *
 * This runs on the build machine, never on the user's machine. The resulting
 * directory is copied into the desktop artifact under `resources/engines/`.
 * Each engine directory contains the files it needs at runtime, its license
 * notice, and an entry in `manifest.json` with version, source, and entry hash.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const defaultEngineCacheRoot = join(repoRoot, ".cache", "desktop-engines");

const CODEX_TARGETS = {
  "win32-x64": { packageName: "@openai/codex-win32-x64", triple: "x86_64-pc-windows-msvc", exe: "bin/codex.exe" },
  "win32-arm64": { packageName: "@openai/codex-win32-arm64", triple: "aarch64-pc-windows-msvc", exe: "bin/codex.exe" },
  "linux-x64": { packageName: "@openai/codex-linux-x64", triple: "x86_64-unknown-linux-musl", exe: "bin/codex" },
  "linux-arm64": { packageName: "@openai/codex-linux-arm64", triple: "aarch64-unknown-linux-musl", exe: "bin/codex" },
  "darwin-x64": { packageName: "@openai/codex-darwin-x64", triple: "x86_64-apple-darwin", exe: "bin/codex" },
  "darwin-arm64": { packageName: "@openai/codex-darwin-arm64", triple: "aarch64-apple-darwin", exe: "bin/codex" },
};

const NODE_TARGETS = {
  win32: { archive: "zip", dir: "win-x64", binary: "node.exe", dest: "node/node.exe" },
  linux: { archive: "tar.xz", dir: "linux-x64", binary: "bin/node", dest: "node/bin/node" },
  darwin: { archive: "tar.gz", dir: "darwin-x64", binary: "bin/node", dest: "node/bin/node" },
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.status}): ${(result.stderr ?? result.stdout ?? "").slice(-2000)}`);
  }
  return result;
}

function copyTree(source, destination) {
  if (process.platform === "win32") {
    const result = spawnSync(
      "robocopy",
      [source, destination, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/MT:8"],
      { stdio: "inherit" },
    );
    if (result.error) throw result.error;
    if (result.status === null || result.status >= 8) throw new Error(`robocopy failed with code ${result.status}`);
    return;
  }
  cpSync(source, destination, { recursive: true, dereference: true });
}

function npmInstall(stageDir, spec, ignoreScripts) {
  const args = ["install", "--prefix", stageDir, "--no-audit", "--no-fund", "--no-package-lock", "--loglevel=error"];
  if (ignoreScripts) args.push("--ignore-scripts");
  args.push(spec);
  const result = spawnSync("npm", args, {
    cwd: repoRoot,
    encoding: "utf8",
    shell: process.platform === "win32",
    env: { ...process.env, npm_config_update_notifier: "false" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`npm install ${spec} failed (${result.status}): ${(result.stderr ?? result.stdout ?? "").slice(-3000)}`);
  }
}

function installedVersion(packageDir, expected, label) {
  const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  if (pkg.version !== expected) throw new Error(`${label}: expected version ${expected}, got ${String(pkg.version)}`);
  return pkg;
}

async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function download(url, destination) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: "follow" });
      if (!response.ok || response.body === null) throw new Error(`HTTP ${response.status}`);
      mkdirSync(dirname(destination), { recursive: true });
      await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
      return;
    } catch (error) {
      lastError = error;
      await new Promise(resolveDelay => setTimeout(resolveDelay, 500 * attempt));
    }
  }
  throw new Error(`download failed ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

async function downloadText(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: "follow" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } catch (error) {
      lastError = error;
      await new Promise(resolveDelay => setTimeout(resolveDelay, 500 * attempt));
    }
  }
  throw new Error(`download failed ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function writeLicenseFromUrl(outputDir, url, fallbackText) {
  if (typeof url === "string" && url.length > 0) return downloadText(url).then(text => writeFileSync(join(outputDir, "LICENSE.txt"), text, "utf8"));
  if (fallbackText !== undefined) {
    writeFileSync(join(outputDir, "LICENSE-NOTE.txt"), fallbackText, "utf8");
    return Promise.resolve();
  }
  return Promise.resolve();
}

async function vendorCodex(engineConfig, stageDir, outputDir, platform, arch) {
  const target = CODEX_TARGETS[`${platform}-${arch}`];
  if (target === undefined) throw new Error(`codex: unsupported target ${platform}-${arch}`);
  npmInstall(stageDir, `${engineConfig.package}@${engineConfig.version}`, true);
  const packageDir = join(stageDir, "node_modules", ...engineConfig.package.split("/"));
  const meta = installedVersion(packageDir, engineConfig.version, "codex");
  const targetDir = join(stageDir, "node_modules", ...target.packageName.split("/"));
  const vendorDir = join(targetDir, "vendor", target.triple);
  if (!existsSync(vendorDir)) throw new Error(`codex: platform package missing at ${vendorDir}`);
  copyTree(vendorDir, outputDir);
  const entryPath = join(outputDir, target.exe);
  if (!existsSync(entryPath)) throw new Error(`codex: entry ${target.exe} missing after copy`);
  await writeLicenseFromUrl(outputDir, engineConfig.licenseUrl);
  writeFileSync(join(outputDir, "README.md"), `${engineConfig.package}@${meta.version} (${meta.license})\n`, "utf8");
  return {
    version: engineConfig.version,
    license: engineConfig.license,
    source: engineConfig.source,
    entry: target.exe,
    runtime: "native",
    sha256: await hashFile(entryPath),
  };
}

async function vendorNodeRuntime(nodeConfig, stageDir, outputDir, platform, arch, cacheRoot) {
  if (arch !== "x64") throw new Error(`node runtime: only x64 is configured for ${platform}, got ${arch}`);
  const target = NODE_TARGETS[platform];
  if (target === undefined) throw new Error(`node runtime: unsupported platform ${platform}`);
  const version = nodeConfig.version;
  const cachedDir = existsSync(join(cacheRoot, ".cache", "node-runtime"))
    ? join(cacheRoot, ".cache", "node-runtime")
    : join(cacheRoot, "_node24");
  const extractedCandidate = join(cachedDir, `node-v${version}-${target.dir}`);
  let extractedDir = extractedCandidate;
  if (!existsSync(join(extractedDir, target.binary))) {
    const fileName = `node-v${version}-${target.dir}.${target.archive}`;
    const url = `https://nodejs.org/dist/v${version}/${fileName}`;
    const archive = join(stageDir, fileName);
    console.log(`[engines] downloading ${url}`);
    await download(url, archive);
    const extractDir = join(stageDir, "node-extract");
    mkdirSync(extractDir, { recursive: true });
    if (target.archive === "zip") {
      const tarExe = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
      run(existsSync(tarExe) ? tarExe : "tar", ["-xf", archive, "-C", extractDir], { stdio: "inherit" });
    } else {
      run("tar", [target.archive === "tar.xz" ? "-xJf" : "-xzf", archive, "-C", extractDir], { stdio: "inherit" });
    }
    extractedDir = join(extractDir, `node-v${version}-${target.dir}`);
  }
  const sourceBinary = join(extractedDir, target.binary);
  if (!existsSync(sourceBinary)) throw new Error(`node runtime: binary missing at ${sourceBinary}`);
  const destination = join(outputDir, target.dest);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(sourceBinary, destination);
  if (platform !== "win32") chmodSync(destination, 0o755);
  cpSync(join(extractedDir, "LICENSE"), join(dirname(destination), "LICENSE.txt"));
  return {
    node: target.dest,
    nodeVersion: version,
    nodeLicense: nodeConfig.license,
    nodeSha256: await hashFile(destination),
  };
}

async function vendorKimi(engineConfig, stageDir, outputDir) {
  npmInstall(stageDir, `${engineConfig.package}@${engineConfig.version}`, !engineConfig.installScripts);
  const packageDir = join(stageDir, "node_modules", "@moonshot-ai", "kimi-code");
  installedVersion(packageDir, engineConfig.version, "kimi");
  const appDir = join(outputDir, "app");
  mkdirSync(appDir, { recursive: true });
  copyTree(join(stageDir, "node_modules"), join(appDir, "node_modules"));
  const entryPath = join(appDir, "node_modules", "@moonshot-ai", "kimi-code", "dist", "main.mjs");
  if (!existsSync(entryPath)) throw new Error(`kimi: entry missing at ${entryPath}`);
  const licenseFile = join(packageDir, "LICENSE");
  if (existsSync(licenseFile)) cpSync(licenseFile, join(outputDir, "LICENSE.txt"));
  else await writeLicenseFromUrl(outputDir, engineConfig.licenseUrl);
  return {
    version: engineConfig.version,
    license: engineConfig.license,
    source: engineConfig.source,
    entry: "app/node_modules/@moonshot-ai/kimi-code/dist/main.mjs",
    runtime: "node",
    sha256: await hashFile(entryPath),
  };
}

async function vendorMiniMax(engineConfig, stageDir, outputDir) {
  npmInstall(stageDir, `${engineConfig.package}@${engineConfig.version}`, !engineConfig.installScripts);
  const packageDir = join(stageDir, "node_modules", "@minimax-ai", "code");
  installedVersion(packageDir, engineConfig.version, "minimax");
  const appDir = join(outputDir, "app");
  mkdirSync(appDir, { recursive: true });
  copyTree(join(stageDir, "node_modules"), join(appDir, "node_modules"));
  const entryPath = join(appDir, "node_modules", "@minimax-ai", "code", "cli.js");
  if (!existsSync(entryPath)) throw new Error(`minimax: entry missing at ${entryPath}`);
  const notices = join(packageDir, "THIRD_PARTY_NOTICES.md");
  if (existsSync(notices)) cpSync(notices, join(outputDir, "THIRD_PARTY_NOTICES.md"));
  const licenseFile = join(packageDir, "LICENSE");
  if (existsSync(licenseFile)) cpSync(licenseFile, join(outputDir, "LICENSE.txt"));
  else {
    writeFileSync(
      join(outputDir, "LICENSE-NOTE.txt"),
      "MiniMax Code (@minimax-ai/code) npm package declares MIT in package.json and README.md; "
        + "the published npm tarball does not ship a standalone LICENSE file. "
        + "See THIRD_PARTY_NOTICES.md for bundled third-party notices.\n",
      "utf8",
    );
  }
  return {
    version: engineConfig.version,
    license: engineConfig.license,
    source: engineConfig.source,
    entry: "app/node_modules/@minimax-ai/code/cli.js",
    runtime: "node",
    sha256: await hashFile(entryPath),
  };
}

/**
 * Vendor every configured engine for one target into the cache directory.
 * @param {{ platform?: string, arch?: string, cacheRoot?: string }} [options] - target and cache overrides.
 * @returns {Promise<object>} the written manifest.
 */
export async function vendorDesktopEngines(options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  if (platform !== process.platform || arch !== process.arch) {
    throw new Error(`desktop engines must be vendored on the target host (requested ${platform}-${arch}, host ${process.platform}-${process.arch})`);
  }
  const configPath = options.configPath ?? join(repoRoot, "scripts", "desktop-engines.json");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const cacheRoot = options.cacheRoot ?? defaultEngineCacheRoot;
  mkdirSync(cacheRoot, { recursive: true });
  const outputRoot = join(cacheRoot, `${platform}-${arch}`);
  const staging = mkdtempSync(join(cacheRoot, ".vendor-stage-"));
  const stagedOutput = join(cacheRoot, `.vendor-output-${process.pid}-${Date.now()}`);
  mkdirSync(stagedOutput, { recursive: true });
  try {
    const engines = {};
    console.log(`[engines] vendoring codex@${config.engines.codex.version}`);
    mkdirSync(join(stagedOutput, "codex"), { recursive: true });
    engines.codex = await vendorCodex(config.engines.codex, join(staging, "codex"), join(stagedOutput, "codex"), platform, arch);
    console.log(`[engines] vendoring kimi@${config.engines.kimi.version}`);
    mkdirSync(join(stagedOutput, "kimi"), { recursive: true });
    engines.kimi = await vendorKimi(config.engines.kimi, join(staging, "kimi"), join(stagedOutput, "kimi"));
    console.log(`[engines] vendoring minimax@${config.engines.minimax.version}`);
    mkdirSync(join(stagedOutput, "minimax"), { recursive: true });
    engines.minimax = await vendorMiniMax(config.engines.minimax, join(staging, "minimax"), join(stagedOutput, "minimax"));
    console.log(`[engines] bundling node@${config.node.version}`);
    const nodeInfo = await vendorNodeRuntime(config.node, join(staging, "node"), stagedOutput, platform, arch, cacheRoot);
    const manifest = {
      schemaVersion: 1,
      platform,
      arch,
      ...nodeInfo,
      engines,
    };
    writeFileSync(join(stagedOutput, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    rmSync(outputRoot, { recursive: true, force: true });
    renameSync(stagedOutput, outputRoot);
    console.log(`[engines] ready: ${outputRoot}`);
    return manifest;
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(stagedOutput, { recursive: true, force: true });
  }
}

/**
 * Copy a vendored engine tree into a desktop app's resources directory.
 * @param {{ sourceRoot: string, resourcesDir: string, platform?: string, arch?: string }} input - copy inputs.
 * @returns {string} destination directory path.
 */
export function copyBundledEnginesInto(input) {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const source = join(input.sourceRoot, `${platform}-${arch}`);
  const manifestPath = join(source, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`vendored engines missing for ${platform}-${arch} at ${manifestPath}`);
  JSON.parse(readFileSync(manifestPath, "utf8"));
  const destination = join(input.resourcesDir, "engines", `${platform}-${arch}`);
  mkdirSync(dirname(destination), { recursive: true });
  copyTree(source, destination);
  return destination;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await vendorDesktopEngines();
  console.log("[engines] done");
}