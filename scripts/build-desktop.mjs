import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function runPnpm(args) {
  const result = spawnSync("pnpm", args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`pnpm ${args.join(" ")} failed with exit code ${result.status}`);
  }
}

function loadEsbuild() {
  const require = createRequire(import.meta.url);
  const rendererRequire = createRequire(join(repoRoot, "apps/workbench-renderer/package.json"));
  const viteDir = dirname(realpathSync(rendererRequire.resolve("vite")));
  const viteRequire = createRequire(join(viteDir, "package.json"));
  return require(viteRequire.resolve("esbuild"));
}

async function bundleWorkbenchEntries() {
  const esbuild = loadEsbuild();
  const workbench = join(repoRoot, "apps/workbench");
  const dist = join(workbench, "dist");

  await esbuild.build({
    entryPoints: [join(workbench, "src/preload.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    outfile: join(dist, "preload.cjs"),
    external: ["electron"],
    logLevel: "info",
  });

  await esbuild.build({
    entryPoints: [join(workbench, "src/canvas-preload.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    outfile: join(dist, "canvas-preload.cjs"),
    external: ["electron"],
    logLevel: "info",
  });

  await esbuild.build({
    entryPoints: [join(workbench, "src/web/main.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    outfile: join(dist, "web-host/host.mjs"),
    packages: "external",
    external: ["electron", "node-pty", "bufferutil", "utf-8-validate"],
    logLevel: "info",
  });

  // Remote Host is uploaded to another machine as a single bundle, so bundle
  // its pure-JS dependencies instead of leaving bare package imports behind.
  await esbuild.build({
    entryPoints: [join(workbench, "src/remote/main.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    outfile: join(dist, "remote-host/host.mjs"),
    external: ["electron", "node-pty", "bufferutil", "utf-8-validate", "@parcel/watcher"],
    logLevel: "warning",
  });
  mkdirSync(join(dist, "remote-host"), { recursive: true });
  writeFileSync(join(dist, "remote-host/host.json"), `${JSON.stringify({ files: [] }, null, 2)}\n`);
}

export async function buildDesktop(options = {}) {
  const { skipRenderer = false } = options;
  if (!existsSync(join(repoRoot, "node_modules"))) {
    throw new Error("node_modules is missing. Run `pnpm install` from the repository root first.");
  }

  console.log("[desktop] building @tarness/canvas and workbench workspace packages");
  runPnpm(["--filter", "@tarness/canvas", "--filter", "./packages/workbench/*", "-r", "run", "build"]);

  if (!skipRenderer) {
    console.log("[desktop] building workbench renderer");
    runPnpm(["--dir", "apps/workbench-renderer", "run", "build"]);
  } else if (!existsSync(join(repoRoot, "apps/workbench-renderer/dist/index.html"))) {
    throw new Error("apps/workbench-renderer/dist is missing. Run `pnpm run build:desktop` without --skip-renderer.");
  }

  console.log("[desktop] building Electron main process");
  runPnpm(["--dir", "apps/workbench", "run", "build"]);

  console.log("[desktop] bundling preload, local host and remote host entries");
  await bundleWorkbenchEntries();
  console.log("[desktop] build complete");
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildDesktop();
}