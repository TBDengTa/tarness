import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { buildDesktop, repoRoot } from "./build-desktop.mjs";
import { copyBundledEnginesInto, defaultEngineCacheRoot, vendorDesktopEngines } from "./vendor-desktop-engines.mjs";

function fail(message) {
  throw new Error(message);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) fail(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
}

function copyTree(source, destination) {
  if (process.platform === "win32") {
    // Node's fs.cpSync can crash with 0xC0000409 on multi-hundred-MB Electron
    // trees on Windows; robocopy is built into Windows and handles them reliably.
    const result = spawnSync(
      "robocopy",
      [source, destination, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"],
      { stdio: "inherit" },
    );
    if (result.error) throw result.error;
    if (result.status === null || result.status >= 8) fail(`robocopy failed with exit code ${result.status}`);
    return;
  }
  cpSync(source, destination, { recursive: true, dereference: true });
}

function buildDshRuntime() {
  console.log("[desktop] building bundled dsh runtime host");
  const shell = process.platform === "win32";
  run("pnpm", ["exec", "tsc", "-b", "packages/workbench/dsh-runtime", "apps/cli"], { cwd: repoRoot, shell });
  run("pnpm", ["exec", "tsdown", "--config", "tsdown.dsh-host.config.mjs", "--config-loader", "native"], {
    cwd: repoRoot,
    shell,
  });
}

function importSpecifiers(source) {
  const pattern = /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\brequire\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s*["']([^"']+)["']/g;
  const names = new Set();
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (specifier !== undefined && specifier.startsWith("@tarness/")) names.add(specifier);
  }
  return names;
}

function workspacePackageMap() {
  const map = new Map();
  const visit = (dir, depth) => {
    if (depth > 5) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      if (["lib", "src", "test", "tests", "dist", "docs", "assets", "config"].includes(entry.name)) continue;
      const child = join(dir, entry.name);
      const manifestPath = join(child, "package.json");
      if (existsSync(manifestPath)) {
        try {
          const name = JSON.parse(readFileSync(manifestPath, "utf8")).name;
          if (typeof name === "string" && name.length > 0 && !map.has(name)) map.set(name, child);
        } catch {
          // A malformed or unrelated package manifest must not break packaging.
        }
      }
      visit(child, depth + 1);
    }
  };
  for (const base of ["apps", "packages", "vendor"]) visit(join(repoRoot, base), 0);
  return map;
}

function scanRuntimeImports(deployedApp) {
  const wanted = new Map();
  const visited = new Set();
  const visit = (dir, depth) => {
    if (depth > 7) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        // Do not descend into nested node_modules: hoisted resolution is what
        // Node uses inside the deployed app.
        if (entry.name === "node_modules") continue;
        visit(full, depth + 1);
        continue;
      }
      if (!/\.(js|mjs|cjs)$/.test(entry.name)) continue;
      let source;
      try {
        source = readFileSync(full, "utf8");
      } catch {
        continue;
      }
      const packageName = (specifier) => specifier.split("/").slice(0, 2).join("/");
      for (const specifier of importSpecifiers(source)) {
        const name = packageName(specifier);
        if (visited.has(name)) continue;
        visited.add(name);
        if (!existsSync(join(deployedApp, "node_modules", name))) {
          const owners = wanted.get(name) ?? new Set();
          owners.add(relative(deployedApp, full));
          wanted.set(name, owners);
        }
      }
    }
  };
  visit(join(deployedApp, "dist"), 0);
  visit(join(deployedApp, "node_modules"), 0);
  return wanted;
}

function completeWorkspaceRuntimeDependencies(deployedApp) {
  const workspace = workspacePackageMap();
  const copied = [];
  const skipped = new Set(["node_modules", "src", "test", "tests", "docs", ".git"]);
  for (let pass = 0; pass < 4; pass += 1) {
    const missing = scanRuntimeImports(deployedApp);
    if (missing.size === 0) break;
    let progress = false;
    for (const name of [...missing.keys()].sort()) {
      if (!name.startsWith("@tarness/")) continue;
      const source = workspace.get(name);
      if (source === undefined) continue;
      const destination = join(deployedApp, "node_modules", name);
      mkdirSync(dirname(destination), { recursive: true });
      cpSync(source, destination, {
        recursive: true,
        dereference: true,
        filter: (item) => {
          const rel = relative(source, item);
          if (rel.length === 0) return true;
          const top = rel.split(sep)[0];
          return !skipped.has(top) && !rel.endsWith(".tsbuildinfo");
        },
      });
      copied.push(name);
      progress = true;
    }
    if (!progress) break;
  }
  if (copied.length > 0) {
    console.log(`[desktop] copied ${copied.length} workspace runtime packages missing from pnpm deploy`);
    console.log(`[desktop]   ${copied.join(", ")}`);
  }
  const remaining = scanRuntimeImports(deployedApp);
  if (remaining.size > 0) {
    console.warn(`[desktop] warning: unresolved @tarness imports after deploy: ${[...remaining.keys()].join(", ")}`);
  }
}

function runPnpmDeploy(target) {
  const deployArgs = [
    "--config.node-linker=hoisted",
    "--config.strict-dep-builds=false",
    "--filter",
    "@tarness/workbench",
    "deploy",
    target,
    "--prod",
  ];
  const registry = process.env.TARNESS_DEPLOY_REGISTRY;
  if (registry) deployArgs.push(`--registry=${registry}`);
  const result = spawnSync(
    "pnpm",
    deployArgs,
    { cwd: repoRoot, stdio: "inherit", shell: process.platform === "win32" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) fail(`pnpm deploy failed with exit code ${result.status}`);
}

function humanSize(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export async function packageDesktop() {
  const args = process.argv.slice(2);
  if (!args.includes("--skip-build")) {
    await buildDesktop();
    buildDshRuntime();
  }

  const workbenchPackage = JSON.parse(readFileSync(join(repoRoot, "apps/workbench/package.json"), "utf8"));
  const version = workbenchPackage.version;
  const releaseLabel = `Preview ${version}`;
  const platform = process.platform;
  const arch = process.arch;
  const targetName = `${platform === "win32" ? "win32" : platform}-${arch}`;
  const packageName = `Tarness-${releaseLabel.replace(/\s+/g, "-")}-${targetName}`;

  const electronDist = join(repoRoot, "apps/workbench/node_modules/electron/dist");
  if (!existsSync(electronDist)) {
    fail(
      "Electron runtime is missing. Run `pnpm install --frozen-lockfile` (electron build script must be allowed) and retry.",
    );
  }
  const electronExeName = platform === "win32" ? "electron.exe" : platform === "darwin" ? "Electron.app" : "electron";
  if (!existsSync(join(electronDist, electronExeName))) {
    fail(`Electron runtime not found at ${join(electronDist, electronExeName)}`);
  }

  const vendoredEngines = join(defaultEngineCacheRoot, `${platform}-${arch}`);
  if (!existsSync(join(vendoredEngines, "manifest.json"))) {
    console.log("[desktop] vendoring bundled agent engines");
    await vendorDesktopEngines({ platform, arch });
  }

  mkdirSync(join(repoRoot, "..", "release"), { recursive: true });
  const releaseDir = resolve(repoRoot, "..", "release");
  const zipPath = join(releaseDir, `${packageName}.zip`);
  const stagingParent = mkdtempSync(join(tmpdir(), "tarness-package-"));
  const appDir = join(stagingParent, packageName);
  const resourcesDir = join(appDir, "resources");

  try {
    console.log(`[desktop] staging ${packageName}`);
    copyTree(electronDist, appDir);
    mkdirSync(resourcesDir, { recursive: true });
    rmSync(join(resourcesDir, "default_app.asar"), { force: true });

    if (platform === "win32") {
      const exePath = join(appDir, "Tarness.exe");
      renameSync(join(appDir, "electron.exe"), exePath);
      const rcedit = join(repoRoot, "scripts", "vendor", "rcedit", "rcedit-x64.exe");
      const iconPath = join(repoRoot, "apps", "workbench", "resources", "icon.ico");
      if (!existsSync(rcedit)) fail(`Windows icon tool is missing: ${rcedit}`);
      if (!existsSync(iconPath)) fail(`Windows icon is missing: ${iconPath}`);
      // Windows taskbar / Explorer read the PE icon resource embedded in the
      // executable, not resources/icon.ico loaded by Electron at runtime.
      run(rcedit, [
        exePath,
        "--set-icon", iconPath,
        "--set-file-version", `${version}.0`,
        "--set-product-version", `${version}.0`,
        "--set-version-string", "ProductName", "Tarness",
        "--set-version-string", "FileDescription", "Tarness",
        "--set-version-string", "OriginalFilename", "Tarness.exe",
        "--set-version-string", "CompanyName", "河北唐博科技有限公司",
        "--set-version-string", "LegalCopyright", "Copyright © 河北唐博科技有限公司",
        "--set-version-string", "ProductVersion", releaseLabel,
      ], { cwd: repoRoot });
    } else if (platform !== "darwin") {
      renameSync(join(appDir, "electron"), join(appDir, "Tarness"));
    }

    const deployedApp = join(resourcesDir, "app");
    console.log("[desktop] installing production dependencies into resources/app");
    runPnpmDeploy(deployedApp);
    completeWorkspaceRuntimeDependencies(deployedApp);
    // pnpm deploy 从内容寻址存储取回原始文件，需要再次把画布设置页签补丁应用到发布目录。
    run(
      process.execPath,
      [
        join(repoRoot, "scripts", "patch-infinite-canvas-ui.mjs"),
        join(deployedApp, "node_modules", "@basketikun", "infinite-canvas"),
      ],
      { cwd: repoRoot },
    );

    for (const relative of [
      "dist/src/main.js",
      "dist/preload.cjs",
      "dist/canvas-preload.cjs",
      "dist/web-host/host.mjs",
      "dist/remote-host/host.mjs",
      "node_modules/@tarness/dsh-runtime/lib/main.js",
      "node_modules/@tarness/dsh/lib/bin.js",
      "node_modules/@tarness/dsh-sdk-client/lib/index.js",
      "node_modules",
    ]) {
      if (!existsSync(join(deployedApp, relative))) {
        fail(`Deployed desktop app is missing ${relative}`);
      }
    }
    // Trim files that only matter in the monorepo checkout.
    for (const extra of ["src", "test", "tsconfig.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "resources", "resources-darwin"]) {
      rmSync(join(deployedApp, extra), { recursive: true, force: true });
    }

    console.log("[desktop] copying renderer bundle and desktop assets");
    copyTree(join(repoRoot, "apps/workbench-renderer/dist"), join(resourcesDir, "renderer/dist"));
    for (const icon of ["icon.png", "icon.ico"]) {
      const source = join(repoRoot, "apps/workbench/resources", icon);
      if (existsSync(source)) cpSync(source, join(resourcesDir, icon));
    }
    const askpass = join(repoRoot, "apps/workbench/ssh-askpass");
    if (existsSync(askpass)) {
      copyTree(askpass, join(resourcesDir, "ssh-askpass"));
    }

    console.log("[desktop] copying bundled domestic app runtime");
    const ofmSource = join(repoRoot, "vendor", "our-free-model");
    if (!existsSync(join(ofmSource, "packages", "standalone", "cli.mjs"))) {
      fail("Bundled domestic app runtime is missing at vendor/our-free-model/packages/standalone/cli.mjs");
    }
    copyTree(ofmSource, join(resourcesDir, "our-free-model"));

    console.log("[desktop] copying bundled agent engines");
    copyBundledEnginesInto({ sourceRoot: defaultEngineCacheRoot, resourcesDir, platform, arch });
    const nodeExecutable = platform === "win32" ? "node.exe" : "node";
    if (!existsSync(join(resourcesDir, "engines", targetName, "node", nodeExecutable))) {
      fail(`Bundled Node runtime is missing at resources/engines/${targetName}/node/${nodeExecutable}`);
    }

    console.log("[desktop] writing readme and zip");
    writeFileSync(
      join(appDir, "使用说明.txt"),
      [
        "Tarness 桌面端",
        "",
        "1. 将压缩包完整解压到一个固定目录（例如 D:\\Apps\\Tarness）。",
        "2. 双击 Tarness.exe 启动，首次启动默认中文，无需注册或登录应用账号。",
        "3. 首次打开可在引导中点击“跳过/关闭”，随后选择本地项目目录即可使用。",
        "4. 如需调用模型，请在“模型配置”中配置自己的模型供应商；GitHub/Linear 等外部服务按需授权。",
        "5. 桌面运行层已切换为内置 dsh 运行时，无需下载或安装 OMP Runtime。",
        "6. 已内置 Codex、Kimi、MiniMax 引擎运行时（resources/engines），无需自行安装 CLI；",
        "   引擎数据隔离在 ~/.tarness/engines，不会读取或修改系统里已有的 CLI 配置。",
        "",
        "本压缩包为免安装便携版，不会写入系统级安装信息；删除整个文件夹即可卸载。",
        "",
        `版本：${releaseLabel}`,
        "开发与维护：河北唐博科技有限公司",
      ].join("\r\n"),
      "utf8",
    );

    rmSync(zipPath, { force: true });
    const tarArgs = ["-a", "-c", "-f", zipPath, "-C", stagingParent, packageName];
    if (platform === "win32") {
      // Under Git Bash `tar.exe` resolves to GNU tar, which ignores `-a` for
      // `.zip` and writes an uncompressed tar, and treats drive-letter output
      // paths as remote hosts. Use Windows' bundled bsdtar explicitly.
      const systemTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
      run(existsSync(systemTar) ? systemTar : "tar.exe", tarArgs, { cwd: releaseDir });
    } else {
      run("tar", tarArgs, { cwd: releaseDir });
    }
    const size = statSync(zipPath).size;
    console.log(`[desktop] package ready: ${zipPath} (${humanSize(size)})`);
  } finally {
    rmSync(stagingParent, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await packageDesktop();