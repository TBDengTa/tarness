/**
 * Host-side Skillshare marketplace and MCP runtime views for the built-in dsh
 * runtime. The marketplace is backed by the open-source ClawHub registry
 * (https://clawhub.ai) plus packaged built-in skills; local installation
 * downloads the published ZIP and extracts it without executing package scripts.
 */

import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { ConfigWriteResult } from "@tarness/client-contract";
import type {
  SkillshareAction,
  SkillshareActionState,
  SkillshareFile,
  SkillshareHit,
  SkillshareInstalled,
  SkillshareResultMap,
  SkillshareReview,
  SkillshareSource,
  SkillshareVersion,
} from "@tarness/studio-protocol";
import {
  CANVAS_MCP_NAME,
  canvasMcpMountFile,
  dshHomeDirectory,
  type DshCapabilityAdapters,
} from "./dsh-capabilities.js";

interface BuiltinSkillEntry {
  readonly name: string;
  readonly description: string;
  readonly directory: string;
  readonly bytes: number;
  readonly category: string;
  readonly tags: string[];
  readonly version: string;
  readonly raw: string;
  readonly updatedAt: number;
}

interface PendingAction {
  readonly id: string;
  readonly digest: string;
  readonly action: SkillshareAction;
  state: SkillshareActionState;
}

interface ClawRef {
  readonly owner?: string;
  readonly slug: string;
  readonly version?: string;
}

interface SkillshareSourceMeta {
  readonly registry?: string;
  readonly owner?: string;
  readonly slug?: string;
  readonly version?: string;
}

export interface DshSkillshareBridgeOptions {
  readonly profileDirectory: string;
  readonly getCwd: () => string | undefined;
  readonly registryUrl?: () => string | undefined;
}

const CLAWHUB_DEFAULT_REGISTRY = "https://clawhub.ai";
const CLAWHUB_LIST_LIMIT = 12;
const CLAWHUB_BROWSE_LIMIT = 48;
const CLAWHUB_SEARCH_LIMIT = 100;
const MAX_ARCHIVE_FILES = 800;
const MAX_ARCHIVE_BYTES = 60 * 1024 * 1024;
const MAX_ARCHIVE_FILE_BYTES = 32 * 1024 * 1024;

function resolveBuiltinSkillsDirectory(): string | undefined {
  const candidates: string[] = [];
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resources === "string" && resources.length > 0) {
    candidates.push(join(resources, "app", "node_modules", "@tarness", "dsh-skill-builtin", "assets"));
  }
  const here = join(process.cwd(), "node_modules", "@tarness", "dsh-skill-builtin", "assets");
  candidates.push(here);
  candidates.push(join(process.cwd(), "..", "..", "packages", "skill", "skill-builtin", "assets"));
  candidates.push(join(process.cwd(), "..", "packages", "skill", "skill-builtin", "assets"));
  return candidates.find(candidate => existsSync(candidate));
}

interface BuiltinFrontmatter {
  readonly description: string;
  readonly category: string;
  readonly tags: string[];
  readonly version: string;
}

function stripYamlQuotes(value: string): string {
  const trimmed = value.trim();
  return trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ? trimmed.slice(1, -1)
    : trimmed;
}

function parseTags(value: string): string[] {
  const trimmed = value.trim();
  const body = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  return body.split(",").map(tag => stripYamlQuotes(tag).trim()).filter(Boolean).slice(0, 12);
}

function parseBuiltinFrontmatter(raw: string): BuiltinFrontmatter {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)?.[1] ?? "";
  const values = new Map<string, string>();
  for (const line of frontmatter.split(/\r?\n/u)) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line);
    if (match !== null && !values.has(match[1]!)) values.set(match[1]!, match[2]!);
  }
  return {
    description: stripYamlQuotes(values.get("description") ?? ""),
    category: stripYamlQuotes(values.get("category") ?? ""),
    tags: parseTags(values.get("tags") ?? ""),
    version: stripYamlQuotes(values.get("version") ?? "") || "1.0.0",
  };
}

function readBuiltinSkills(): BuiltinSkillEntry[] {
  const root = resolveBuiltinSkillsDirectory();
  if (root === undefined) return [];
  const entries: BuiltinSkillEntry[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = join(root, entry.name, "SKILL.md");
    if (!existsSync(file)) continue;
    let raw = "";
    let bytes = 0;
    let updatedAt = 0;
    try {
      raw = readFileSync(file, "utf8");
      const stats = statSync(file);
      bytes = stats.size;
      updatedAt = stats.mtimeMs;
    } catch {
      continue;
    }
    const meta = parseBuiltinFrontmatter(raw);
    entries.push({
      name: entry.name,
      description: meta.description || "DSH 内置精选技能",
      directory: join(root, entry.name),
      bytes,
      category: meta.category || "其他",
      tags: meta.tags,
      version: meta.version,
      raw,
      updatedAt,
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function copyDirectoryTree(source: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) copyDirectoryTree(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

function safeSkillName(value: string): string | undefined {
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(trimmed) ? trimmed : undefined;
}

function safeOwnerName(value: string): string | undefined {
  const trimmed = value.trim().replace(/^@/u, "");
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(trimmed) ? trimmed : undefined;
}

function textValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseClawRef(raw: string): ClawRef | undefined {
  let value = raw.trim();
  if (value.length === 0) return undefined;
  let version: string | undefined;
  const at = value.lastIndexOf("@");
  if (at > 0) {
    version = textValue(value.slice(at + 1));
    value = value.slice(0, at);
  }
  if (value.startsWith("@")) value = value.slice(1);
  const parts = value.split("/");
  if (parts.length === 1) {
    const slug = safeSkillName(parts[0] ?? "");
    return slug === undefined ? undefined : { slug, ...(version === undefined ? {} : { version }) };
  }
  if (parts.length !== 2) return undefined;
  const owner = safeOwnerName(parts[0] ?? "");
  const slug = safeSkillName(parts[1] ?? "");
  if (owner === undefined || slug === undefined) return undefined;
  return { owner, slug, ...(version === undefined ? {} : { version }) };
}

function clawHit(raw: unknown): SkillshareHit | undefined {
  const record = asRecord(raw);
  if (record === undefined) return undefined;
  const slug = textValue(record.slug);
  if (slug === undefined) return undefined;
  let owner = textValue(record.ownerHandle)
    ?? textValue(asRecord(record.owner)?.handle)
    ?? textValue(asRecord(record.owner)?.login)
    ?? textValue(asRecord(record.native)?.ownerHandle)
    ?? textValue(asRecord(record.publisher)?.handle);
  let resolvedSlug = slug;
  const installReference = textValue(asRecord(record.install)?.reference);
  if (installReference !== undefined) {
    // skills-sh:* 是 ClawHub 收录的外部目录索引（如 GitHub 上的 skills），无法通过 ClawHub 下载接口直接安装。
    if (installReference.includes(":")) return undefined;
    const reference = parseClawRef(installReference);
    if (reference?.owner !== undefined) {
      owner = reference.owner;
      resolvedSlug = reference.slug;
    }
  }
  const packageName = owner === undefined ? resolvedSlug : `${owner}/${resolvedSlug}`;
  const stats = asRecord(record.stats);
  const metrics = asRecord(record.metrics);
  const latest = asRecord(record.latestVersion);
  const tags = asRecord(record.tags);
  const updatedAt = numberValue(record.updatedAt) ?? numberValue(metrics?.updatedAt) ?? numberValue(record.createdAt) ?? Date.now();
  return {
    package: packageName,
    description: textValue(record.summary) ?? textValue(record.description) ?? "",
    version: textValue(latest?.version) ?? textValue(record.version) ?? textValue(tags?.latest) ?? "latest",
    downloads: numberValue(stats?.downloads) ?? numberValue(record.downloads) ?? 0,
    updatedAt,
    source: "clawhub",
  };
}

function parseSkillshareSource(value: unknown): SkillshareSource | undefined {
  return value === "dsh" || value === "clawhub" ? value : undefined;
}

function builtinMatches(entry: BuiltinSkillEntry, keyword: string): boolean {
  if (keyword.length === 0) return true;
  return [entry.name, entry.description, entry.category, ...entry.tags]
    .some(value => value.toLocaleLowerCase().includes(keyword));
}

function emptySkillsharePackage(packageName: string, source: SkillshareSource): SkillshareResultMap["skillshare.package"] {
  return { package: packageName, description: "", keywords: [], owners: [], tags: {}, versions: [], totalVersions: 0, source };
}

function dedupeHits(items: ReadonlyArray<SkillshareHit>): SkillshareHit[] {
  const byPackage = new Map<string, SkillshareHit>();
  for (const item of items) {
    if (!byPackage.has(item.package)) byPackage.set(item.package, item);
  }
  return [...byPackage.values()];
}

async function fetchRegistryJson<T>(base: string, path: string, timeoutMs = 8000): Promise<T | undefined> {
  if (base.length === 0) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${base.replace(/\/+$/u, "")}${path}`, {
      headers: { accept: "application/json", "user-agent": "Tarness-Desktop" },
      signal: controller.signal,
    });
    if (!response.ok) return undefined;
    return (await response.json()) as T;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchClawZip(base: string, ref: ClawRef, timeoutMs = 45000): Promise<Buffer> {
  const params = new URLSearchParams({ slug: ref.slug });
  if (ref.owner !== undefined) params.set("owner", ref.owner);
  if (ref.version !== undefined && ref.version !== "latest") params.set("version", ref.version);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${base.replace(/\/+$/u, "")}/api/v1/download?${params.toString()}`, {
      headers: { accept: "application/zip", "user-agent": "Tarness-Desktop" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`ClawHub 下载失败（HTTP ${response.status}）`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength === 0) throw new Error("ClawHub 返回了空的技能包");
    if (bytes.byteLength > MAX_ARCHIVE_BYTES) throw new Error("技能压缩包超过 60 MB 安全限制");
    return bytes;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("下载技能超时，请检查网络后重试");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function extractZipBuffer(buffer: Buffer, destination: string): SkillshareFile[] {
  let eocd = -1;
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 65557); index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("技能包不是有效的 ZIP 文件");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count > MAX_ARCHIVE_FILES) throw new Error("技能压缩包文件数量超过安全限制");
  const root = resolve(destination);
  mkdirSync(root, { recursive: true });
  const files: SkillshareFile[] = [];
  let totalBytes = 0;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("技能压缩包目录损坏");
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttributes = buffer.readUInt32LE(offset + 38);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const rawName = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;
    if ((flags & 1) !== 0) throw new Error("不支持加密的技能压缩包");
    const normalized = rawName.replace(/\\/gu, "/");
    if (normalized.length === 0 || normalized.endsWith("/")) continue;
    if (normalized.startsWith("/") || /^[A-Za-z]:/u.test(normalized)) throw new Error("技能压缩包包含不安全路径");
    const parts = normalized.split("/");
    if (parts.some(part => part.length === 0 || part === "." || part === "..")) throw new Error("技能压缩包包含不安全路径");
    // ZIP 的 Unix 符号链接文件类型：拒绝，避免把链接写到用户目录。
    if (((externalAttributes >>> 16) & 0o170000) === 0o120000) throw new Error("技能压缩包包含符号链接，已拒绝安装");
    const target = resolve(root, ...parts);
    if (!target.startsWith(`${root}${sep}`)) throw new Error("技能压缩包包含越界路径");
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("技能压缩包本地文件头损坏");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8) data = inflateRawSync(compressed);
    else throw new Error(`不支持的 ZIP 压缩方式：${method}`);
    if (data.length > MAX_ARCHIVE_FILE_BYTES) throw new Error("技能包内单个文件超过 32 MB 安全限制");
    totalBytes += data.length;
    if (totalBytes > MAX_ARCHIVE_BYTES) throw new Error("技能解压后体积超过 60 MB 安全限制");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
    files.push({ path: normalized, size: data.length, executable: (((externalAttributes >>> 16) & 0o111) !== 0) });
  }
  return files;
}

function readStoredRegistryUrl(profileDirectory: string): string | undefined {
  const settingsPath = join(profileDirectory, "settings.json");
  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as { "skills.registryUrl"?: unknown; skills?: { registryUrl?: unknown } };
    const direct = raw["skills.registryUrl"] ?? raw.skills?.registryUrl;
    if (typeof direct === "string" && direct.length > 0) return direct;
  } catch {
    // Settings file is optional.
  }
  return undefined;
}

function normalizeRegistry(raw: string | undefined): string {
  const value = textValue(raw) ?? CLAWHUB_DEFAULT_REGISTRY;
  // 旧版默认的 skills.omp.sh 已不可用，自动迁移到开源 ClawHub 市场。
  if (/^https?:\/\/(?:www\.)?skills\.omp\.sh\/?$/iu.test(value)) return CLAWHUB_DEFAULT_REGISTRY;
  return value.replace(/\/+$/u, "");
}

function readSourceMeta(directory: string): SkillshareSourceMeta | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(directory, ".tarness-source.json"), "utf8")) as SkillshareSourceMeta;
    return raw !== null && typeof raw === "object" ? raw : undefined;
  } catch {
    return undefined;
  }
}

function readZipVersion(extractedDirectory: string): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(extractedDirectory, "_meta.json"), "utf8")) as { version?: unknown };
    return textValue(raw.version);
  } catch {
    return undefined;
  }
}

export interface HostDshExtensionBridge {
  readonly skillshare: { command(kind: string, input: unknown): Promise<unknown> };
  readonly mcpRuntime: { command(kind: string, input: unknown): Promise<unknown> };
}

export function createDshExtensionBridge(options: DshSkillshareBridgeOptions & { readonly capabilities: DshCapabilityAdapters }): HostDshExtensionBridge {
  const { profileDirectory, getCwd, capabilities } = options;
  const pending = new Map<string, PendingAction>();
  const finished = new Map<string, SkillshareActionState>();

  const registryUrl = (): string => {
    const configured = options.registryUrl?.() ?? process.env.TARNESS_SKILLSHARE_REGISTRY ?? readStoredRegistryUrl(profileDirectory);
    return normalizeRegistry(configured);
  };

  const skillTargetRoot = (scope: "project" | "user"): string | undefined => {
    if (scope === "project") {
      const cwd = getCwd();
      return cwd === undefined ? undefined : join(cwd, ".dsh", "skills");
    }
    return join(dshHomeDirectory(profileDirectory), "skills");
  };

  const builtinHit = (entry: BuiltinSkillEntry): SkillshareHit => ({
    package: entry.name,
    description: entry.description,
    version: entry.version,
    downloads: 0,
    updatedAt: entry.updatedAt,
    source: "dsh",
    category: entry.category,
    tags: entry.tags,
    author: "DSH",
  });

  const readBuiltinCatalog = (): BuiltinSkillEntry[] => readBuiltinSkills();

  const listInstalled = (): SkillshareInstalled[] => {
    const installed: SkillshareInstalled[] = [];
    const seen = new Set<string>();
    const builtinNames = new Map(readBuiltinCatalog().map(entry => [entry.name, entry.version]));
    for (const scope of ["project", "user"] as const) {
      const root = skillTargetRoot(scope);
      if (root === undefined || !existsSync(root)) continue;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || !existsSync(join(root, entry.name, "SKILL.md"))) continue;
        const key = `${scope}:${entry.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const meta = readSourceMeta(join(root, entry.name));
        const version = meta?.version ?? builtinNames.get(entry.name);
        installed.push({
          package: entry.name,
          scope,
          ...(version === undefined ? {} : { version }),
          stored: true,
        });
      }
    }
    return installed;
  };

  const clawListPage = async (sort: string, limit: number, cursor?: string): Promise<{ readonly hits: SkillshareHit[]; readonly nextCursor?: string }> => {
    const params = new URLSearchParams({ limit: String(limit), sort });
    if (cursor !== undefined && cursor.trim().length > 0) params.set("cursor", cursor.trim());
    const data = await fetchRegistryJson<{ items?: unknown[]; nextCursor?: unknown }>(registryUrl(), `/api/v1/skills?${params.toString()}`);
    if (data === undefined || !Array.isArray(data.items)) return { hits: [] };
    const nextCursor = textValue(data.nextCursor);
    return {
      hits: dedupeHits(data.items.map(clawHit).filter((hit): hit is SkillshareHit => hit !== undefined)),
      ...(nextCursor === undefined ? {} : { nextCursor }),
    };
  };

  const clawList = async (sort: string, limit: number): Promise<SkillshareHit[]> => (await clawListPage(sort, limit)).hits;

  const clawSearch = async (query: string): Promise<SkillshareHit[]> => {
    const data = await fetchRegistryJson<{ results?: unknown[]; items?: unknown[] }>(
      registryUrl(),
      `/api/v1/search?q=${encodeURIComponent(query)}&limit=${CLAWHUB_SEARCH_LIMIT}`,
    );
    const rows = Array.isArray(data?.results) ? data.results : Array.isArray(data?.items) ? data.items : [];
    return dedupeHits(rows.map(clawHit).filter((hit): hit is SkillshareHit => hit !== undefined));
  };

  const builtinSearch = (query: string, sort: "relevance" | "downloads" | "recent"): SkillshareHit[] => {
    const keyword = query.trim().toLocaleLowerCase();
    const hits = readBuiltinCatalog().filter(entry => builtinMatches(entry, keyword)).map(builtinHit);
    if (sort === "recent") return [...hits].sort((a, b) => b.updatedAt - a.updatedAt);
    return hits;
  };

  const clawDetail = async (ref: ClawRef): Promise<{
    readonly description: string;
    readonly version: string;
    readonly license?: string;
    readonly keywords: string[];
    readonly publishedAt: number;
  } | undefined> => {
    if (ref.owner === undefined) return undefined;
    const data = await fetchRegistryJson<Record<string, unknown>>(
      registryUrl(),
      `/api/v1/skills/${encodeURIComponent(ref.slug)}?owner=${encodeURIComponent(ref.owner)}`,
    );
    if (data === undefined) return undefined;
    const skill = asRecord(data.skill);
    const latest = asRecord(data.latestVersion);
    if (skill === undefined) return undefined;
    const tags = asRecord(skill.tags);
    const version = textValue(latest?.version) ?? textValue(tags?.latest) ?? ref.version ?? "latest";
    const topics = Array.isArray(skill.topics) ? skill.topics.filter((item): item is string => typeof item === "string") : [];
    return {
      description: textValue(skill.summary) ?? textValue(skill.description) ?? "",
      version,
      ...(textValue(latest?.license) === undefined ? {} : { license: textValue(latest?.license) }),
      keywords: topics,
      publishedAt: numberValue(latest?.createdAt) ?? numberValue(skill.updatedAt) ?? 0,
    };
  };

  const resolveActionRef = (raw: string, action: SkillshareAction, root: string | undefined, source?: SkillshareSource): { ref?: ClawRef; builtin?: BuiltinSkillEntry } => {
    const parsed = parseClawRef(raw);
    if (parsed === undefined) return {};
    const meta = parsed.owner === undefined && root !== undefined ? readSourceMeta(join(root, parsed.slug)) : undefined;
    const metaOwner = meta?.owner === undefined ? undefined : safeOwnerName(meta.owner);
    if (source === "dsh") {
      if (parsed.owner !== undefined) return {};
      const builtin = readBuiltinCatalog().find(entry => entry.name === parsed.slug);
      return builtin === undefined ? {} : { builtin };
    }
    if (source === "clawhub") {
      if (parsed.owner !== undefined) return { ref: parsed };
      if (metaOwner !== undefined) {
        const version = parsed.version ?? meta?.version;
        return { ref: { owner: metaOwner, slug: safeSkillName(meta?.slug ?? parsed.slug) ?? parsed.slug, ...(version === undefined ? {} : { version }) } };
      }
      return { ref: parsed };
    }
    if (parsed.owner !== undefined) return { ref: parsed };
    const builtin = readBuiltinCatalog().find(entry => entry.name === parsed.slug);
    if (builtin !== undefined) return { builtin };
    if (metaOwner !== undefined) {
      const version = parsed.version ?? meta?.version;
      return { ref: { owner: metaOwner, slug: safeSkillName(meta?.slug ?? parsed.slug) ?? parsed.slug, ...(version === undefined ? {} : { version }) } };
    }
    const installed = action.type === "update" ? parsed : undefined;
    return installed === undefined ? {} : { ref: parsed };
  };

  const makeReview = async (action: SkillshareAction, explicitSource?: SkillshareSource): Promise<SkillshareReview> => {
    const id = `skillshare-${randomUUID()}`;
    const files: SkillshareFile[] = [];
    const changes: SkillshareReview["changes"] = [];
    const warnings: string[] = [];
    const actionSource = action.type === "install" || action.type === "update" ? action.source : undefined;
    const requestedSource = explicitSource ?? actionSource;
    if (action.type === "install" || action.type === "update") {
      const root = skillTargetRoot(action.scope);
      const rawNames = action.type === "install" ? action.specs : action.names;
      for (const spec of rawNames) {
        const resolved = resolveActionRef(spec, action, root, requestedSource);
        if (resolved.builtin !== undefined) {
          const entry = resolved.builtin;
          if (root === undefined) continue;
          files.push({ path: `${entry.name}/SKILL.md`, size: entry.bytes, executable: false });
          changes.push({ package: entry.name, range: "latest", ...(action.type === "update" ? { from: entry.version, to: entry.version } : { to: entry.version }) });
          continue;
        }
        if (resolved.ref === undefined || resolved.ref.owner === undefined) continue;
        const ref = resolved.ref;
        const detail = await clawDetail(ref);
        const version = ref.version ?? detail?.version ?? "latest";
        const packageName = `${ref.owner}/${ref.slug}`;
        changes.push({
          package: packageName,
          range: "latest",
          ...(action.type === "update" ? { from: readSourceMeta(join(root ?? "", ref.slug))?.version ?? "unknown" } : {}),
          to: version,
        });
        files.push({ path: `${ref.slug}/SKILL.md`, size: 0, executable: false });
        if (detail?.description) warnings.push(`${packageName}：${detail.description.slice(0, 180)}${detail.description.length > 180 ? "…" : ""}`);
      }
    } else if (action.type === "uninstall") {
      for (const raw of action.names ?? []) {
        const parsed = parseClawRef(raw);
        const name = parsed?.slug ?? safeSkillName(raw);
        if (name !== undefined) changes.push({ package: name });
      }
    }
    const digest = createHash("sha256").update(JSON.stringify({ id, action, changes })).digest("hex");
    return {
      id,
      digest,
      expiresAt: Date.now() + 5 * 60_000,
      action,
      registry: registryUrl(),
      remoteWrite: action.type === "publish" || action.type === "version" || action.type === "token.create" || action.type === "token.revoke" || action.type === "owner.add" || action.type === "owner.remove" || action.type === "tag.set" || action.type === "tag.remove" || action.type === "yank" || action.type === "deprecate",
      ...(requestedSource === undefined ? {} : { source: requestedSource }),
      changes,
      files,
      filesTotal: files.length,
      scripts: [],
      secrets: [],
      warnings,
    };
  };

  const executeAction = async (action: SkillshareAction): Promise<SkillshareActionState> => {
    const state: SkillshareActionState = { id: `action-${randomUUID()}`, type: action.type, state: "running" };
    const finish = (next: SkillshareActionState): SkillshareActionState => {
      finished.set(next.id, next);
      return next;
    };
    if (action.type === "install" || action.type === "update") {
      const root = skillTargetRoot(action.scope);
      if (root === undefined) return finish({ ...state, state: "failed", message: "请先打开一个项目或设置默认对话工作区后再安装到当前项目" });
      mkdirSync(root, { recursive: true });
      const installedDsh: string[] = [];
      const installedClaw: string[] = [];
      const failures: string[] = [];
      const actionSource = action.source;
      const rawNames = action.type === "install" ? action.specs : action.names;
      for (const spec of rawNames) {
        const resolved = resolveActionRef(spec, action, root, actionSource);
        if (resolved.builtin !== undefined) {
          const entry = resolved.builtin;
          copyDirectoryTree(entry.directory, join(root, entry.name));
          installedDsh.push(entry.name);
          continue;
        }
        const ref = resolved.ref;
        if (ref === undefined) {
          failures.push(`${spec}（${actionSource === "dsh" ? "DSH 市场中未找到该技能" : "无效的技能标识"}）`);
          continue;
        }
        if (ref.owner === undefined) {
          failures.push(`${spec}（${actionSource === "dsh" ? "DSH 市场中未找到该技能" : "ClawHub 需要 owner/slug 格式的技能标识"}）`);
          continue;
        }
        const destination = join(root, ref.slug);
        const temporary = join(root, `.${ref.slug}.download-${randomUUID().slice(0, 8)}`);
        const backup = join(root, `.${ref.slug}.backup-${randomUUID().slice(0, 8)}`);
        try {
          const zip = await fetchClawZip(registryUrl(), ref);
          rmSync(temporary, { recursive: true, force: true });
          extractZipBuffer(zip, temporary);
          if (!existsSync(join(temporary, "SKILL.md"))) throw new Error("技能包内缺少 SKILL.md");
          const version = ref.version ?? readZipVersion(temporary) ?? "latest";
          writeFileSync(join(temporary, ".tarness-source.json"), `${JSON.stringify({
            registry: registryUrl(),
            owner: ref.owner,
            slug: ref.slug,
            version,
          }, null, 2)}\n`, "utf8");
          let hadExisting = false;
          if (existsSync(destination)) {
            rmSync(backup, { recursive: true, force: true });
            renameSync(destination, backup);
            hadExisting = true;
          }
          try {
            renameSync(temporary, destination);
          } catch (error) {
            if (hadExisting && !existsSync(destination) && existsSync(backup)) renameSync(backup, destination);
            throw error;
          }
          if (hadExisting) rmSync(backup, { recursive: true, force: true });
          installedClaw.push(`${ref.owner}/${ref.slug}`);
        } catch (error) {
          rmSync(temporary, { recursive: true, force: true });
          failures.push(`${spec}（${error instanceof Error ? error.message : String(error)}）`);
        }
      }
      const installedNames = [...installedDsh, ...installedClaw];
      if (failures.length > 0 && installedNames.length === 0) {
        return finish({ ...state, state: "failed", message: `技能${action.type === "install" ? "安装" : "更新"}失败：${failures.join("；")}` });
      }
      const installedParts: string[] = [];
      if (installedDsh.length > 0) installedParts.push(`DSH 市场：${installedDsh.join(", ")}`);
      if (installedClaw.length > 0) installedParts.push(`ClawHub：${installedClaw.join(", ")}`);
      return finish({
        ...state,
        state: "completed",
        message: `已${action.type === "install" ? "安装" : "更新"} ${installedParts.join("；")}${failures.length > 0 ? `；失败 ${failures.join("；")}` : ""}，新会话即可使用`,
      });
    }
    if (action.type === "uninstall") {
      const root = skillTargetRoot(action.scope);
      if (root === undefined) return finish({ ...state, state: "failed", message: "请先打开一个项目" });
      const removed: string[] = [];
      for (const raw of action.names ?? []) {
        const name = parseClawRef(raw)?.slug ?? safeSkillName(raw);
        if (name === undefined) continue;
        const dir = join(root, name);
        if (existsSync(dir)) {
          rmSync(dir, { recursive: true, force: true });
          removed.push(name);
        }
      }
      return finish({ ...state, state: "completed", message: removed.length > 0 ? `已移除 ${removed.join(", ")}` : "没有可移除的技能" });
    }
    if (action.type === "reload") {
      return finish({ ...state, state: "completed", message: "技能列表已刷新" });
    }
    return finish({ ...state, state: "failed", message: "ClawHub 开源市场支持搜索、下载、安装、更新和移除技能；在 ClawHub 上发布与账号管理请前往其官方网站。" });
  };

  const skillshare = {
    async command(kind: string, rawInput: unknown): Promise<unknown> {
      const input = (rawInput ?? {}) as Record<string, unknown>;
      switch (kind) {
        case "skillshare.status": {
          const actions = [...finished.values(), ...[...pending.values()].map(entry => entry.state)].slice(-20);
          return { registry: registryUrl(), accountAuthenticated: false, publishAuthenticated: false, privateTokenChannel: false, actions } satisfies SkillshareResultMap["skillshare.status"];
        }
        case "skillshare.home": {
          const source = parseSkillshareSource(input.source) ?? "dsh";
          if (source === "dsh") {
            const builtins = readBuiltinCatalog().map(builtinHit);
            const recent = [...builtins].sort((a, b) => b.updatedAt - a.updatedAt);
            return {
              stats: { packages: builtins.length, versions: builtins.length, publishers: 1, weeklyDownloads: 0 },
              totalKind: "exact",
              recent,
              popular: builtins,
              trending: builtins,
            } satisfies SkillshareResultMap["skillshare.home"];
          }
          const [popularRemote, recentRemote, trendingRemote] = await Promise.all([
            clawList("downloads", CLAWHUB_LIST_LIMIT),
            clawList("updated", CLAWHUB_LIST_LIMIT),
            clawList("stars", CLAWHUB_LIST_LIMIT),
          ]);
          const recent = dedupeHits(recentRemote);
          const popular = dedupeHits(popularRemote);
          const trending = dedupeHits(trendingRemote);
          const all = dedupeHits([...trendingRemote, ...popularRemote, ...recentRemote]);
          const owners = new Set(all.map(hit => hit.package.includes("/") ? hit.package.split("/")[0] : "ClawHub"));
          const weeklyDownloads = popular.reduce((sum, hit) => sum + hit.downloads, 0);
          return {
            stats: { publishers: owners.size, weeklyDownloads },
            totalKind: "unknown",
            recent,
            popular,
            trending,
          } satisfies SkillshareResultMap["skillshare.home"];
        }
        case "skillshare.search": {
          const query = typeof input.query === "string" ? input.query.trim() : "";
          const sort = input.sort === "downloads" || input.sort === "recent" ? input.sort : "relevance";
          const source = parseSkillshareSource(input.source) ?? "dsh";
          if (source === "dsh") {
            const hits = builtinSearch(query, sort);
            return { hits, total: hits.length, totalKind: "exact", page: 1, perPage: itemsPerPage(hits.length), hasMore: false } satisfies SkillshareResultMap["skillshare.search"];
          }
          if (query.length > 0) {
            const hits = await clawSearch(query);
            return { hits, totalKind: "capped", searchCapped: true, page: 1, perPage: itemsPerPage(hits.length), hasMore: false } satisfies SkillshareResultMap["skillshare.search"];
          }
          const cursor = typeof input.cursor === "string" ? input.cursor : undefined;
          const requestedLimit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.floor(input.limit) : CLAWHUB_BROWSE_LIMIT;
          const limit = Math.min(100, Math.max(1, requestedLimit));
          const page = typeof input.page === "number" && Number.isFinite(input.page) && input.page >= 1 ? Math.floor(input.page) : 1;
          const pageResult = await clawListPage(sort === "recent" ? "updated" : "downloads", limit, cursor);
          return {
            hits: pageResult.hits,
            totalKind: "unknown",
            page,
            perPage: limit,
            ...(pageResult.nextCursor === undefined ? {} : { nextCursor: pageResult.nextCursor }),
            hasMore: pageResult.nextCursor !== undefined,
          } satisfies SkillshareResultMap["skillshare.search"];
        }
        case "skillshare.package": {
          const packageName = typeof input.package === "string" ? input.package : "";
          const ref = parseClawRef(packageName);
          const source = parseSkillshareSource(input.source) ?? (ref?.owner === undefined ? "dsh" : "clawhub");
          if (source === "clawhub") {
            if (ref?.owner !== undefined) {
              const detail = await clawDetail(ref);
              if (detail !== undefined) {
                const version: SkillshareVersion = {
                  version: detail.version,
                  integrity: `clawhub:${ref.owner}/${ref.slug}@${detail.version}`,
                  bytes: 0,
                  fileCount: 0,
                  hasScripts: false,
                  yanked: false,
                  publishedAt: detail.publishedAt,
                };
                return {
                  package: `${ref.owner}/${ref.slug}`,
                  description: detail.description,
                  keywords: detail.keywords,
                  owners: [ref.owner],
                  tags: { latest: detail.version },
                  versions: [version],
                  totalVersions: 1,
                  source: "clawhub",
                  selected: {
                    version,
                    files: [],
                    publisher: ref.owner,
                    provenance: detail.license === undefined ? "ClawHub 开源技能市场" : `ClawHub · ${detail.license}`,
                  },
                } satisfies SkillshareResultMap["skillshare.package"];
              }
            }
            return emptySkillsharePackage(packageName, "clawhub");
          }
          const entry = readBuiltinCatalog().find(candidate => candidate.name === (ref?.slug ?? packageName));
          if (entry === undefined) return emptySkillsharePackage(packageName, "dsh");
          const version: SkillshareVersion = {
            version: entry.version,
            integrity: "bundled:dsh",
            bytes: entry.bytes,
            fileCount: 1,
            hasScripts: false,
            yanked: false,
            publishedAt: entry.updatedAt,
          };
          return {
            package: entry.name,
            description: entry.description,
            keywords: [entry.category, ...entry.tags],
            owners: ["DSH"],
            tags: { latest: version.version },
            versions: [version],
            totalVersions: 1,
            source: "dsh",
            category: entry.category,
            readme: entry.raw,
            selected: {
              version,
              files: [{ path: "SKILL.md", size: entry.bytes, executable: false }],
              publisher: "DSH",
              provenance: "DSH 内置精选技能",
            },
          } satisfies SkillshareResultMap["skillshare.package"];
        }
        case "skillshare.installed": {
          const skills = listInstalled();
          const total = skills.length;
          const offset = typeof input.offset === "number" && input.offset > 0 ? Math.floor(input.offset) : 0;
          return { skills: skills.slice(offset, offset + 50), total } satisfies SkillshareResultMap["skillshare.installed"];
        }
        case "skillshare.tokens":
          return { tokens: [] } satisfies SkillshareResultMap["skillshare.tokens"];
        case "skillshare.prepare": {
          const action = input.action as SkillshareAction | undefined;
          if (action === undefined || typeof action !== "object" || typeof action.type !== "string") {
            throw new Error("skillshare.prepare requires an action");
          }
          const review = await makeReview(action, parseSkillshareSource(input.source));
          pending.set(review.id, { id: review.id, digest: review.digest, action, state: { id: review.id, type: action.type, state: "ready" } });
          return { review } satisfies SkillshareResultMap["skillshare.prepare"];
        }
        case "skillshare.execute": {
          const id = typeof input.id === "string" ? input.id : "";
          const record = pending.get(id);
          if (record === undefined || record.digest !== input.digest) {
            throw new Error("技能市场操作已过期或不存在，请重新确认");
          }
          const result = await executeAction(record.action);
          pending.delete(id);
          finished.set(id, result);
          return { action: result } satisfies SkillshareResultMap["skillshare.execute"];
        }
        case "skillshare.action": {
          const id = typeof input.id === "string" ? input.id : "";
          const state = finished.get(id) ?? pending.get(id)?.state;
          if (state === undefined) throw new Error("找不到该技能市场操作");
          return { action: state } satisfies SkillshareResultMap["skillshare.action"];
        }
        case "skillshare.discard": {
          const id = typeof input.id === "string" ? input.id : "";
          const discarded = pending.delete(id) || finished.delete(id);
          return { discarded } satisfies SkillshareResultMap["skillshare.discard"];
        }
        default:
          throw new Error(`Unknown skillshare command: ${kind}`);
      }
    },
  };

  /** 记录/移除请求挂载无限画布 MCP 的会话；Runtime 内核（syncCanvas）会在该会话下一次提问时注册画布端点。 */
  const setCanvasSessionMounted = (sessionId: string, mounted: boolean): void => {
    const id = sessionId.trim();
    if (id.length === 0) return;
    const file = canvasMcpMountFile(profileDirectory);
    let sessions: string[] = [];
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as { sessions?: unknown };
      if (Array.isArray(raw.sessions)) sessions = raw.sessions.filter((entry): entry is string => typeof entry === "string");
    } catch {
      // 尚无挂载记录。
    }
    const next = mounted ? [...new Set([...sessions, id])] : sessions.filter(entry => entry !== id);
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ sessions: next.slice(-64) }), { encoding: "utf8", mode: 0o600 });
    } catch {
      // 写挂载记录失败时仍返回配置结果，由 Runtime 侧自然降级（不挂载画布）。
    }
  };

  /** 当前会话是否已连接无限画布 MCP（画布页联动会话，或在能力中心一键连接过的会话）。 */
  const canvasSessionLinked = (sessionId: string | undefined): boolean => {
    if (sessionId === undefined || sessionId.length === 0) return true;
    const directory = dshHomeDirectory(profileDirectory);
    try {
      const targets = JSON.parse(readFileSync(join(directory, "canvas-targets.json"), "utf8"));
      if (targets.pid === process.pid && Object.hasOwn(targets.sessions, sessionId)) return !!targets.sessions[sessionId];
    } catch { /* no window-specific selection */ }
    try {
      const mounted = JSON.parse(readFileSync(join(directory, "canvas-mcp.sessions.json"), "utf8")) as { sessions?: unknown };
      if (Array.isArray(mounted.sessions) && mounted.sessions.includes(sessionId)) return true;
    } catch {
      // 尚未写入会话挂载记录。
    }
    try {
      const chat = JSON.parse(readFileSync(join(directory, "canvas-chat.json"), "utf8")) as { id?: unknown };
      if (chat.id === sessionId) return true;
    } catch {
      // 画布未打开或不在此会话。
    }
    return false;
  };

  const mcpSummary = async (sessionId?: string) => {
    const model = await capabilities.mcp.get();
    return model.servers.map(server => {
      // 画布 MCP 按会话动态挂载：配置启用不代表当前会话已连接。
      const connected = server.name === CANVAS_MCP_NAME && sessionId !== undefined && sessionId.length > 0
        ? server.enabled && canvasSessionLinked(sessionId)
        : server.enabled;
      const disabledReason = server.name === CANVAS_MCP_NAME && server.enabled ? "当前会话未连接画布" : "已停用";
      return {
        name: server.name,
        scope: "configured" as const,
        transport: server.transport,
        status: connected ? "connected" as const : "disconnected" as const,
        tools: [] as string[],
        ...(connected ? {} : { error: disabledReason }),
        _lastProbe: server.lastProbe,
      };
    });
  };

  const mcpRuntime = {
    async command(kind: string, rawInput: unknown): Promise<unknown> {
      const input = (rawInput ?? {}) as Record<string, unknown>;
      const sessionId = typeof input.sessionId === "string" ? input.sessionId : undefined;
      if (kind === "mcp.runtime.status") {
        const summaries = await mcpSummary(sessionId);
        return {
          available: true,
          startupTimeoutMs: 5000,
          ready: summaries.every(server => server.status === "connected"),
          settled: true,
          shared: true,
          servers: summaries.map(server => ({
            name: server.name,
            scope: server.scope,
            availability: server.status === "connected" ? "connected" : "disallowed",
            state: server.status === "connected" ? "ready" : "disconnected",
            tools: server.tools.length,
            transport: server.transport,
            source: { providerName: "Tarness 内置", level: "native" as const },
            ...(server.error === undefined ? {} : { error: server.error }),
            toolInfo: server._lastProbe?.toolCount === undefined ? [] : [],
          })),
          total: summaries.length,
        };
      }
      if (kind === "mcp.runtime.list") {
        const summaries = await mcpSummary(sessionId);
        return { servers: summaries.map(({ _lastProbe: _probe, ...server }) => server) };
      }
      if (kind === "mcp.runtime.describe") {
        const name = typeof input.name === "string" ? input.name : "";
        const server = (await mcpSummary(sessionId)).find(entry => entry.name === name);
        if (server === undefined) return { server: undefined };
        const { _lastProbe: _probe, ...summary } = server;
        return { server: { ...summary, resources: 0, resourceTemplates: 0, prompts: 0 } };
      }
      if (kind === "mcp.runtime.mount" || kind === "mcp.runtime.unmount" || kind === "mcp.runtime.restart") {
        const name = typeof input.name === "string" ? input.name : "";
        const sessionId = typeof input.sessionId === "string" ? input.sessionId : "";
        let write: ConfigWriteResult | undefined;
        if (kind === "mcp.runtime.mount") write = await capabilities.mcp.setEnabled({ name, enabled: true });
        if (kind === "mcp.runtime.unmount") write = await capabilities.mcp.setEnabled({ name, enabled: false });
        if (kind === "mcp.runtime.restart") await capabilities.mcp.test({ name });
        if (write !== undefined && !write.applied) {
          throw new Error(write.message || `无法操作 MCP 服务：${name}`);
        }
        if (name === CANVAS_MCP_NAME && kind !== "mcp.runtime.restart") {
          setCanvasSessionMounted(sessionId, kind === "mcp.runtime.mount");
        }
        const server = (await mcpSummary(sessionId)).find(entry => entry.name === name);
        if (kind === "mcp.runtime.unmount") return { name, unmounted: true };
        return { server: server === undefined ? { name, scope: "configured", transport: name === CANVAS_MCP_NAME ? "http" : "stdio", status: "disconnected", tools: [] } : (({ _lastProbe: _probe, ...rest }) => rest)(server) };
      }
      throw new Error(`Unknown MCP runtime command: ${kind}`);
    },
  };

  return { skillshare, mcpRuntime };
}

function itemsPerPage(total: number): number {
  return Math.max(1, total);
}