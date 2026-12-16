import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Resolve the built renderer bundle next to the Electron app.
 *
 * Packaged builds use `resources/renderer/dist` (appPath is
 * `resources/app` or `resources/app.asar`), while a monorepo checkout
 * keeps the renderer in `apps/workbench-renderer/dist` beside
 * `apps/workbench`. Prefer the packaged layout when it exists and fall
 * back to the workspace sibling so `pnpm --dir apps/workbench dev` works
 * without symlinks.
 */
export function resolveRendererDist(
  appPath: string,
  exists: (path: string) => boolean = existsSync,
): string {
  const packaged = resolve(appPath, "..", "renderer", "dist");
  if (exists(packaged)) return packaged;
  const workspace = resolve(appPath, "..", "workbench-renderer", "dist");
  if (exists(workspace)) return workspace;
  return packaged;
}