import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
  const platform = process.platform;
  const arch = process.arch;
  const targetName = `${platform === "win32" ? "win32" : platform}-${arch}`;
  const packageName = `Tarness-${version}-${targetName}`;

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
        "--set-product-version", version,
        "--set-version-string", "ProductName", "Tarness",
        "--set-version-string", "FileDescription", "Tarness",
        "--set-version-string", "OriginalFilename", "Tarness.exe",
        "--set-version-string", "CompanyName", "河北唐博科技有限公司",
        "--set-version-string", "LegalCopyright", "Copyright © 河北唐博科技有限公司",
      ], { cwd: repoRoot });
    } else if (platform !== "darwin") {
      renameSync(join(appDir, "electron"), join(appDir, "Tarness"));
    }

    const deployedApp = join(resourcesDir, "app");
    console.log("[desktop] installing production dependencies into resources/app");
    runPnpmDeploy(deployedApp);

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
        `版本：${version}`,
        "开发与维护：河北唐博科技有限公司",
      ].join("\r\n"),
      "utf8",
    );

    rmSync(zipPath, { force: true });
    const tarArgs = ["-a", "-c", "-f", zipPath, "-C", stagingParent, packageName];
    if (platform === "win32") {
      run("tar.exe", tarArgs, { cwd: releaseDir });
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