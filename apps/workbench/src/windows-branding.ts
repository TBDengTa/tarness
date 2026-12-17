/**
 * Windows app identity helpers: Start Menu shortcut registration and window
 * app details. Windows toast notifications show the app name/icon from the
 * shortcut that matches the process AppUserModelId; without it Electron falls
 * back to "Electron" and the default icon.
 */

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { app, shell, type BrowserWindow } from "electron";

export interface WindowsBrandingOptions {
  readonly appName?: string;
  readonly appUserId: string;
  readonly iconPath: string | undefined;
}

export function registerWindowsAppIdentity(options: WindowsBrandingOptions): void {
  if (process.platform !== "win32") return;
  try {
    const appName = options.appName ?? "Tarness";
    const programs = join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
    mkdirSync(programs, { recursive: true });
    const shortcutPath = join(programs, `${appName}.lnk`);
    const details: Electron.ShortcutDetails = {
      target: process.execPath,
      cwd: dirname(process.execPath),
      description: `${appName} 工作台`,
      appUserModelId: options.appUserId,
      ...(options.iconPath === undefined ? {} : { icon: options.iconPath, iconIndex: 0 }),
    };
    if (!shell.writeShortcutLink(shortcutPath, "replace", details)) {
      console.warn(`[tarness] could not register Windows shortcut ${shortcutPath}`);
    }
  } catch (error) {
    console.warn(`[tarness] Windows identity registration failed: ${String(error)}`);
  }
}

export function applyWindowsWindowBranding(window: BrowserWindow, options: WindowsBrandingOptions): void {
  if (process.platform !== "win32") return;
  const surface = window as BrowserWindow & {
    setAppDetails?: (details: {
      appId?: string;
      appIconPath?: string;
      appIconIndex?: number;
      relaunchCommand?: string;
      relaunchDisplayName?: string;
    }) => void;
  };
  if (typeof surface.setAppDetails !== "function") return;
  try {
    surface.setAppDetails({
      appId: options.appUserId,
      ...(options.iconPath === undefined ? {} : { appIconPath: options.iconPath, appIconIndex: 0 }),
      relaunchCommand: `"${process.execPath}"`,
      relaunchDisplayName: options.appName ?? "Tarness",
    });
  } catch (error) {
    console.warn(`[tarness] Windows window branding failed: ${String(error)}`);
  }
}