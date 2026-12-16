/**
 * 画布原生文件夹 / 文件选择器的纯逻辑（不 import electron，可单测）。
 */

import { statSync } from "node:fs";
import { basename, extname, resolve } from "node:path";

export interface PickerDefaultPathInput {
  readonly lastDirectory?: string;
  readonly workspaceDirectory?: string;
  readonly home: string;
  readonly existsDirectory?: (path: string) => boolean;
}

export function isDirectoryPath(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** 上次目录（仍有效）→ Tarness 当前项目/工作区目录 → 用户主目录。 */
export function resolvePickerDefaultPath(input: PickerDefaultPathInput): string | undefined {
  const exists = input.existsDirectory ?? isDirectoryPath;
  const candidates = [input.lastDirectory, input.workspaceDirectory, input.home];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (trimmed.length === 0) continue;
    const normalized = resolve(trimmed);
    const key = process.platform === "win32" ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    if (exists(normalized)) return normalized;
  }
  return undefined;
}

export function normalizePickedPath(path: string): string {
  return resolve(path.trim());
}

export function pickedPathName(path: string): string {
  return basename(path) || path;
}

const MIME_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  "image/*": ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif", "heic"],
  "video/*": ["mp4", "webm", "mov", "m4v", "mkv", "avi"],
  "audio/*": ["mp3", "wav", "m4a", "ogg", "flac", "aac"],
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "image/svg+xml": ["svg"],
  "video/mp4": ["mp4"],
  "video/webm": ["webm"],
  "video/quicktime": ["mov"],
  "audio/mpeg": ["mp3"],
  "audio/wav": ["wav"],
  "audio/x-wav": ["wav"],
  "audio/ogg": ["ogg"],
  "audio/flac": ["flac"],
  "application/json": ["json"],
  "application/pdf": ["pdf"],
  "text/plain": ["txt"],
  "text/markdown": ["md"],
};

/** 把 `<input accept>` 转成 Electron 原生 dialog filters。 */
export function parseAcceptToFilters(accept: string | undefined): Array<{ name: string; extensions: string[] }> | undefined {
  if (typeof accept !== "string" || accept.trim().length === 0) return undefined;
  const extensions: string[] = [];
  const add = (value: string): void => {
    const cleaned = value.trim().replace(/^\./, "").toLowerCase();
    if (/^[a-z0-9]+$/.test(cleaned) && !extensions.includes(cleaned)) extensions.push(cleaned);
  };
  for (const raw of accept.split(",")) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token.startsWith(".")) {
      add(token);
      continue;
    }
    const mapped = MIME_EXTENSIONS[token];
    if (mapped) {
      for (const ext of mapped) add(ext);
      continue;
    }
    if (token.includes("/")) {
      const [family] = token.split("/");
      const wildcard = MIME_EXTENSIONS[`${family}/*`];
      if (wildcard) for (const ext of wildcard) add(ext);
    }
  }
  if (extensions.length === 0) return undefined;
  return [{ name: "支持的文件", extensions }];
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

export function mimeTypeForPath(path: string): string {
  return MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "application/octet-stream";
}