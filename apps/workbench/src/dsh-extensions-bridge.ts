/**
 * Host-side Skillshare marketplace and MCP runtime views for the built-in dsh
 * runtime. The marketplace is backed by the open-source ClawHub registry
 * (https://clawhub.ai) plus packaged built-in skills; local installation
 * downloads the published ZIP and extracts it without executing package scripts.
 */

import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import type {
  SkillshareAction,
  SkillshareActionState,
  SkillshareFile,
  SkillshareHit,
  SkillshareInstalled,
  SkillshareResultMap,
  SkillshareReview,
  SkillshareVersion,
} from "@tarness/studio-protocol";
import {
  dshHomeDirectory,
  type DshCapabilityAdapters,
} from "./dsh-capabilities.js";

interface BuiltinSkillEntry {
  readonly name: string;
  readonly description: string;
  readonly directory: string;
  readonly bytes: number;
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
const CLAWHUB_SEARCH_LIMIT = 48;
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

function parseDescription(raw: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
  const line = /^description:\s*(.*)$/mu.exec(frontmatter?.[1] ?? "")?.[1]?.trim() ?? "";
  return line.length >= 2 && ((line.startsWith('"') && line.endsWith('"')) || (line.startsWith("'") && line.endsWith("'")))
    ? line.slice(1, -1)
    : line;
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
    try {
      raw = readFileSync(file, "utf8");
      bytes = statSync(file).size;
    } catch {
      continue;
    }
    entries.push({ name: entry.name, description: parseDescription(raw) || "内置工程技能", directory: join(root, entry.name), bytes });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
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
  };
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

  const builtinHit = (entry: BuiltinSkillEntry, version: string): SkillshareHit => ({
    package: entry.name,
    description: entry.description,
    version,
    downloads: 0,
    updatedAt: Date.now(),
  });

  const readBuiltinCatalog = (): BuiltinSkillEntry[] => readBuiltinSkills();

  const listInstalled = (): SkillshareInstalled[] => {
    const installed: SkillshareInstalled[] = [];
    const seen = new Set<string>();
    const builtinNames = new Set(readBuiltinCatalog().map(entry => entry.name));
    for (const scope of ["project", "user"] as const) {
      const root = skillTargetRoot(scope);
      if (root === undefined || !existsSync(root)) continue;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || !existsSync(join(root, entry.name, "SKILL.md"))) continue;
        const key = `${scope}:${entry.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const meta = readSourceMeta(join(root, entry.name));
        const version = meta?.version ?? (builtinNames.has(entry.name) ? "0.2.3-alpha.4" : undefined);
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

  const clawList = async (sort: string, limit: number): Promise<SkillshareHit[]> => {
    const data = await fetchRegistryJson<{ items?: unknown[] }>(registryUrl(), `/api/v1/skills?limit=${limit}&sort=${encodeURIComponent(sort)}`);
    if (data === undefined || !Array.isArray(data.items)) return [];
    return data.items.map(clawHit).filter((hit): hit is SkillshareHit => hit !== undefined);
  };

  const clawSearch = async (query: string): Promise<SkillshareHit[]> => {
    const data = await fetchRegistryJson<{ results?: unknown[]; items?: unknown[] }>(
      registryUrl(),
      `/api/v1/search?q=${encodeURIComponent(query)}&limit=${CLAWHUB_SEARCH_LIMIT}`,
    );
    const rows = Array.isArray(data?.results) ? data.results : Array.isArray(data?.items) ? data.items : [];
    const remote = rows.map(clawHit).filter((hit): hit is SkillshareHit => hit !== undefined);
    const keyword = query.toLocaleLowerCase();
    const builtin = readBuiltinCatalog()
      .filter(entry => entry.name.toLocaleLowerCase().includes(keyword) || entry.description.toLocaleLowerCase().includes(keyword))
      .map(entry => builtinHit(entry, "0.2.3-alpha.4"));
    return dedupeHits([...remote, ...builtin]);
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

  const resolveActionRef = (raw: string, action: SkillshareAction, root: string | undefined): { ref?: ClawRef; builtin?: BuiltinSkillEntry } => {
    const parsed = parseClawRef(raw);
    if (parsed === undefined) return {};
    if (parsed.owner !== undefined) return { ref: parsed };
    const builtin = readBuiltinCatalog().find(entry => entry.name === parsed.slug);
    if (builtin !== undefined) return { builtin };
    const dir = root === undefined ? undefined : join(root, parsed.slug);
    const meta = dir === undefined ? undefined : readSourceMeta(dir);
    if (meta?.owner !== undefined) {
      const owner = safeOwnerName(meta.owner);
      if (owner !== undefined) {
        const version = parsed.version ?? meta.version;
        return { ref: { owner, slug: safeSkillName(meta.slug ?? parsed.slug) ?? parsed.slug, ...(version === undefined ? {} : { version }) } };
      }
    }
    const installed = action.type === "update" ? parsed : undefined;
    return installed === undefined ? {} : { ref: parsed };
  };

  const makeReview = async (action: SkillshareAction): Promise<SkillshareReview> => {
    const id = `skillshare-${randomUUID()}`;
    const files: SkillshareFile[] = [];
    const changes: SkillshareReview["changes"] = [];
    const warnings: string[] = [];
    if (action.type === "install" || action.type === "update") {
      const catalog = readBuiltinCatalog();
      const root = skillTargetRoot(action.scope);
      const rawNames = action.type === "install" ? action.specs : action.names;
      for (const spec of rawNames) {
        const resolved = resolveActionRef(spec, action, root);
        if (resolved.builtin !== undefined) {
          const entry = resolved.builtin;
          if (root === undefined) continue;
          files.push({ path: `${entry.name}/SKILL.md`, size: entry.bytes, executable: false });
          changes.push({ package: entry.name, range: "latest", ...(action.type === "update" ? { from: "0.2.3-alpha.4", to: "0.2.3-alpha.4" } : { to: "0.2.3-alpha.4" }) });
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
      const installedNames: string[] = [];
      const failures: string[] = [];
      const rawNames = action.type === "install" ? action.specs : action.names;
      for (const spec of rawNames) {
        const resolved = resolveActionRef(spec, action, root);
        if (resolved.builtin !== undefined) {
          const entry = resolved.builtin;
          cpSync(entry.directory, join(root, entry.name), { recursive: true, force: true });
          installedNames.push(entry.name);
          continue;
        }
        const ref = resolved.ref;
        if (ref === undefined) {
          failures.push(`${spec}（无效的技能标识）`);
          continue;
        }
        if (ref.owner === undefined) {
          failures.push(`${spec}（内置市场未找到该技能）`);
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
          installedNames.push(`${ref.owner}/${ref.slug}`);
        } catch (error) {
          rmSync(temporary, { recursive: true, force: true });
          failures.push(`${spec}（${error instanceof Error ? error.message : String(error)}）`);
        }
      }
      if (failures.length > 0 && installedNames.length === 0) {
        return finish({ ...state, state: "failed", message: `技能${action.type === "install" ? "安装" : "更新"}失败：${failures.join("；")}` });
      }
      return finish({
        ...state,
        state: "completed",
        message: `已从 ClawHub ${action.type === "install" ? "安装" : "更新"} ${installedNames.join(", ")}${failures.length > 0 ? `；失败 ${failures.join("；")}` : ""}，新会话即可使用`,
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
          const catalog = readBuiltinCatalog();
          const builtins = catalog.map(entry => builtinHit(entry, "0.2.3-alpha.4"));
          const [popularRemote, recentRemote, trendingRemote] = await Promise.all([
            clawList("downloads", CLAWHUB_LIST_LIMIT),
            clawList("updated", CLAWHUB_LIST_LIMIT),
            clawList("stars", CLAWHUB_LIST_LIMIT),
          ]);
          const merge = (remote: SkillshareHit[]): SkillshareHit[] => dedupeHits([...remote, ...builtins]);
          const recent = merge(recentRemote);
          const popular = merge(popularRemote);
          const trending = merge(trendingRemote);
          const all = dedupeHits([...trendingRemote, ...popularRemote, ...recentRemote, ...builtins]);
          const owners = new Set(all.map(hit => hit.package.includes("/") ? hit.package.split("/")[0] : "Tarness"));
          const weeklyDownloads = popular.reduce((sum, hit) => sum + hit.downloads, 0);
          return {
            stats: { packages: all.length, versions: all.length, publishers: owners.size, weeklyDownloads },
            recent,
            popular,
            trending,
          } satisfies SkillshareResultMap["skillshare.home"];
        }
        case "skillshare.search": {
          const query = typeof input.query === "string" ? input.query.trim() : "";
          const sort = input.sort === "downloads" || input.sort === "recent" ? input.sort : "relevance";
          let hits = query.length > 0
            ? await clawSearch(query)
            : dedupeHits([...await clawList(sort === "recent" ? "updated" : "downloads", CLAWHUB_SEARCH_LIMIT)]);
          if (sort === "downloads") hits = [...hits].sort((a, b) => b.downloads - a.downloads);
          if (sort === "recent") hits = [...hits].sort((a, b) => b.updatedAt - a.updatedAt);
          return { hits, total: hits.length, page: 1, perPage: itemsPerPage(hits.length) } satisfies SkillshareResultMap["skillshare.search"];
        }
        case "skillshare.package": {
          const packageName = typeof input.package === "string" ? input.package : "";
          const ref = parseClawRef(packageName);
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
                selected: {
                  version,
                  files: [],
                  publisher: ref.owner,
                  provenance: detail.license === undefined ? "ClawHub 开源技能市场" : `ClawHub · ${detail.license}`,
                },
              } satisfies SkillshareResultMap["skillshare.package"];
            }
          }
          const entry = readBuiltinCatalog().find(candidate => candidate.name === (ref?.slug ?? packageName));
          if (entry === undefined) {
            return { package: packageName, description: "", keywords: [], owners: [], tags: {}, versions: [], totalVersions: 0 } satisfies SkillshareResultMap["skillshare.package"];
          }
          const version: SkillshareVersion = {
            version: "0.2.3-alpha.4",
            integrity: "bundled",
            bytes: entry.bytes,
            fileCount: 1,
            hasScripts: false,
            yanked: false,
            publishedAt: 0,
          };
          return {
            package: entry.name,
            description: entry.description,
            keywords: ["builtin", "tarness"],
            owners: ["Tarness"],
            tags: { latest: version.version },
            versions: [version],
            totalVersions: 1,
            selected: {
              version,
              files: [{ path: "SKILL.md", size: entry.bytes, executable: false }],
              publisher: "Tarness",
              provenance: "bundled",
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
          const review = await makeReview(action);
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

  const mcpSummary = async () => {
    const model = await capabilities.mcp.get();
    return model.servers.map(server => {
      const connected = server.enabled;
      return {
        name: server.name,
        scope: "configured" as const,
        transport: server.transport,
        status: connected ? "connected" as const : "disconnected" as const,
        tools: [] as string[],
        ...(connected ? {} : { error: "已停用" }),
        _lastProbe: server.lastProbe,
      };
    });
  };

  const mcpRuntime = {
    async command(kind: string, rawInput: unknown): Promise<unknown> {
      const input = (rawInput ?? {}) as Record<string, unknown>;
      if (kind === "mcp.runtime.status") {
        const summaries = await mcpSummary();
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
        const summaries = await mcpSummary();
        return { servers: summaries.map(({ _lastProbe: _probe, ...server }) => server) };
      }
      if (kind === "mcp.runtime.describe") {
        const name = typeof input.name === "string" ? input.name : "";
        const server = (await mcpSummary()).find(entry => entry.name === name);
        if (server === undefined) return { server: undefined };
        const { _lastProbe: _probe, ...summary } = server;
        return { server: { ...summary, resources: 0, resourceTemplates: 0, prompts: 0 } };
      }
      if (kind === "mcp.runtime.mount" || kind === "mcp.runtime.unmount" || kind === "mcp.runtime.restart") {
        const name = typeof input.name === "string" ? input.name : "";
        if (kind === "mcp.runtime.mount") await capabilities.mcp.setEnabled({ name, enabled: true });
        if (kind === "mcp.runtime.unmount") await capabilities.mcp.setEnabled({ name, enabled: false });
        if (kind === "mcp.runtime.restart") await capabilities.mcp.test({ name });
        const server = (await mcpSummary()).find(entry => entry.name === name);
        if (kind === "mcp.runtime.unmount") return { name, unmounted: true };
        return { server: server === undefined ? { name, scope: "configured", transport: "stdio", status: "disconnected", tools: [] } : (({ _lastProbe: _probe, ...rest }) => rest)(server) };
      }
      throw new Error(`Unknown MCP runtime command: ${kind}`);
    },
  };

  return { skillshare, mcpRuntime };
}

function itemsPerPage(total: number): number {
  return Math.max(1, total);
}