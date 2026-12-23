import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createUpdatePrefsStore, type UpdatePrefs } from "./update-prefs-store.js";

/** 安装器写入 HKCU\Software\Tarness 的更新相关默认值 */
export interface WindowsInstallerDefaults {
  readonly autoUpdate?: boolean;
  readonly channel?: "stable" | "canary";
}

const INSTALLER_REGISTRY_KEY = "HKCU\\Software\\Tarness";
const REGISTRY_QUERY_TIMEOUT_MS = 4_000;

function parseAutoUpdate(raw: string | undefined): boolean | undefined {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return undefined;
}

function parseChannel(raw: string | undefined): "stable" | "canary" | undefined {
  const normalized = raw?.toLowerCase();
  if (normalized === "canary") return "canary";
  if (normalized === "stable") return "stable";
  return undefined;
}

/**
 * 解析 `reg.exe query HKCU\Software\Tarness` 的输出。
 * 例："    AutoUpdate    REG_SZ    1"
 */
export function parseInstallerDefaultsOutput(output: string): WindowsInstallerDefaults {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/u)) {
    const match = /^\s*(\S+)\s+REG_[A-Z_]+\s+(.*)$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      values.set(match[1].toLowerCase(), match[2].trim());
    }
  }
  const autoUpdate = parseAutoUpdate(values.get("autoupdate"));
  const channel = parseChannel(values.get("updatechannel"));
  const result: { autoUpdate?: boolean; channel?: "stable" | "canary" } = {};
  if (autoUpdate !== undefined) result.autoUpdate = autoUpdate;
  if (channel !== undefined) result.channel = channel;
  return result;
}

/**
 * 读取定制安装壳写入的 HKCU\Software\Tarness（AutoUpdate / UpdateChannel）。
 * 非 Windows 或注册表不存在时返回空对象。
 */
export function readWindowsInstallerDefaults(): WindowsInstallerDefaults {
  if (process.platform !== "win32") return {};
  let output: string;
  try {
    output = execFileSync("reg.exe", ["query", INSTALLER_REGISTRY_KEY], {
      encoding: "utf8",
      timeout: REGISTRY_QUERY_TIMEOUT_MS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return {};
  }
  return parseInstallerDefaultsOutput(output);
}

/**
 * 首次启动时把安装器的更新选项写入 update-prefs.json 初值。
 * 仅当 update-prefs.json 尚不存在时生效，之后以应用内设置为准。
 */
export async function seedUpdatePrefsFromInstaller(input: {
  readonly appDataDirectory: string;
  readonly readDefaults?: () => WindowsInstallerDefaults;
}): Promise<UpdatePrefs | undefined> {
  const prefsPath = join(input.appDataDirectory, "update-prefs.json");
  if (existsSync(prefsPath)) return undefined;
  const defaults = (input.readDefaults ?? readWindowsInstallerDefaults)();
  const patch: Partial<UpdatePrefs> = {
    ...(defaults.autoUpdate === undefined
      ? {}
      : { autoCheck: defaults.autoUpdate, autoDownload: defaults.autoUpdate }),
    ...(defaults.channel === undefined ? {} : { runtimeChannel: defaults.channel }),
  };
  if (Object.keys(patch).length === 0) return undefined;
  try {
    return await createUpdatePrefsStore({ appDataDirectory: input.appDataDirectory }).write(patch);
  } catch {
    return undefined;
  }
}