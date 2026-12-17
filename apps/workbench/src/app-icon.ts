/**
 * Resolve the native app icon for Electron windows.
 *
 * Development loads the desktop package directly, while packaged builds load
 * from `resources/app.asar` and place the same files next to the asar via
 * electron-builder `extraResources`. Prefer the unpacked path so Windows can
 * read the ICO from the real filesystem for taskbar/window identity.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

/** Must match the packaged Windows app identity (Start Menu shortcut + toast). */
export const APP_USER_MODEL_ID = "com.tarness.workbench";

/** Override for dev/preview runs so their taskbar identity never shares the packaged app's. */
export function resolveAppUserModelId(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.TARNESS_APP_USER_MODEL_ID ?? env.OMP_APP_USER_MODEL_ID;
  return override !== undefined && override.length > 0 ? override : APP_USER_MODEL_ID;
}

export function resolveAppIconPath(options: {
  readonly appPath: string;
  readonly platform: NodeJS.Platform;
  readonly exists?: (path: string) => boolean;
}): string | undefined {
  const exists = options.exists ?? existsSync;
  const candidates = (fileName: string): string[] => [
    // Packaged: appPath is .../resources/app.asar.
    join(options.appPath, "..", fileName),
    // Development and asar-local fallback: appPath is apps/desktop.
    join(options.appPath, "resources", fileName),
    // Development workspace root: appPath is repository root.
    join(options.appPath, "apps", "desktop", "resources", fileName),
  ];
  const preferred = options.platform === "win32" ? ["icon.ico", "icon.png"] : ["icon.png", "icon.ico"];
  for (const fileName of preferred) {
    for (const path of candidates(fileName)) {
      if (exists(path)) return path;
    }
  }
  return undefined;
}

/**
 * Tray icon. macOS menu bars need a monochrome template image
 * (`resources-darwin/trayTemplate.png` + `@2x`, packaged under
 * `Resources/darwin`); the "Template" suffix lets the system tint it. Other
 * platforms reuse the app icon.
 */
/** PNG variant of the app icon, used as fallback when an ICO cannot be decoded. */
export function resolveAppPngPath(options: {
  readonly appPath: string;
  readonly exists?: (path: string) => boolean;
}): string | undefined {
  const exists = options.exists ?? existsSync;
  const candidates = [
    join(options.appPath, "..", "icon.png"),
    join(options.appPath, "resources", "icon.png"),
    join(options.appPath, "apps", "workbench", "resources", "icon.png"),
    join(options.appPath, "apps", "desktop", "resources", "icon.png"),
  ];
  return candidates.find(path => exists(path));
}

export function resolveTrayIconPath(options: {
  readonly appPath: string;
  readonly platform: NodeJS.Platform;
  readonly exists?: (path: string) => boolean;
}): string | undefined {
  if (options.platform !== "darwin") return resolveAppIconPath(options);
  const exists = options.exists ?? existsSync;
  const candidates = [
    join(options.appPath, "..", "darwin", "trayTemplate.png"),
    join(options.appPath, "resources-darwin", "trayTemplate.png"),
    join(options.appPath, "apps", "desktop", "resources-darwin", "trayTemplate.png"),
  ];
  return candidates.find((path) => exists(path)) ?? resolveAppIconPath(options);
}
