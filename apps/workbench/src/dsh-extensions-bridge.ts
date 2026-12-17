/**
 * Host-side Skillshare marketplace and MCP runtime views for the built-in dsh
 * runtime. The legacy OMP runtime used to answer these commands; the desktop
 * Host now serves them directly, backed by packaged built-in skills and the
 * dsh capability preferences.
 */

import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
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

export interface DshSkillshareBridgeOptions {
  readonly profileDirectory: string;
  readonly getCwd: () => string | undefined;
  readonly registryUrl?: () => string | undefined;
}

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


async function fetchRegistryJson<T>(base: string, path: string, timeoutMs = 3500): Promise<T | undefined> {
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
    return typeof configured === "string" && configured.length > 0 ? configured : "https://skills.omp.sh";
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
        if (!entry.isDirectory() || !existsSync(join(root, entry.name, "SKILL.md"))) continue;
        const key = `${scope}:${entry.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        installed.push({
          package: entry.name,
          scope,
          version: builtinNames.has(entry.name) ? "0.2.3-alpha.4" : undefined,
          stored: true,
        });
      }
    }
    return installed;
  };

  const makeReview = (action: SkillshareAction): SkillshareReview => {
    const id = `skillshare-${randomUUID()}`;
    const files: SkillshareFile[] = [];
    const changes: SkillshareReview["changes"] = [];
    if (action.type === "install" || action.type === "update") {
      const catalog = readBuiltinCatalog();
      const rawNames = action.type === "install" ? action.specs : action.names;
      for (const spec of rawNames) {
        const name = safeSkillName(spec.split("@")[0] ?? "");
        if (name === undefined) continue;
        const entry = catalog.find(candidate => candidate.name === name);
        const root = skillTargetRoot(action.scope);
        if (entry === undefined || root === undefined) continue;
        files.push({ path: `${name}/SKILL.md`, size: entry.bytes, executable: false });
        changes.push({ package: name, range: "latest", ...(action.type === "update" ? { from: "0.2.3-alpha.4", to: "0.2.3-alpha.4" } : { to: "0.2.3-alpha.4" }) });
      }
    } else if (action.type === "uninstall") {
      for (const raw of action.names ?? []) {
        const name = safeSkillName(raw);
        if (name !== undefined) changes.push({ package: name });
      }
    }
    const digest = createHash("sha256").update(JSON.stringify({ id, action })).digest("hex");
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
      warnings: [],
    };
  };

  const executeAction = (action: SkillshareAction): SkillshareActionState => {
    const state: SkillshareActionState = { id: `action-${randomUUID()}`, type: action.type, state: "running" };
    const finish = (next: SkillshareActionState): SkillshareActionState => {
      finished.set(next.id, next);
      return next;
    };
    if (action.type === "install" || action.type === "update") {
      const root = skillTargetRoot(action.scope);
      if (root === undefined) return finish({ ...state, state: "failed", message: "请先打开一个项目后再安装到当前项目" });
      const catalog = readBuiltinCatalog();
      const installedNames: string[] = [];
      const missing: string[] = [];
      const rawNames = action.type === "install" ? action.specs : action.names;
      for (const spec of rawNames) {
        const name = safeSkillName(spec.split("@")[0] ?? "");
        const entry = name === undefined ? undefined : catalog.find(candidate => candidate.name === name);
        if (entry === undefined) {
          missing.push(spec);
          continue;
        }
        mkdirSync(root, { recursive: true });
        cpSync(entry.directory, join(root, entry.name), { recursive: true, force: true });
        installedNames.push(entry.name);
      }
      if (missing.length > 0 && installedNames.length === 0) {
        return finish({ ...state, state: "failed", message: `未在技能市场找到：${missing.join(", ")}` });
      }
      return finish({
        ...state,
        state: "completed",
        message: `已${action.type === "install" ? "安装" : "更新"} ${installedNames.join(", ")}${missing.length > 0 ? `；未找到 ${missing.join(", ")}` : ""}`,
      });
    }
    if (action.type === "uninstall") {
      const root = skillTargetRoot(action.scope);
      if (root === undefined) return finish({ ...state, state: "failed", message: "请先打开一个项目" });
      const removed: string[] = [];
      for (const raw of action.names ?? []) {
        const name = safeSkillName(raw);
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
    return finish({ ...state, state: "failed", message: "内置 dsh Runtime 技能市场支持浏览、安装、更新和移除本地/内置技能；发布与账号管理暂未接入。" });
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
          const hits = catalog.map(entry => builtinHit(entry, "0.2.3-alpha.4"));
          const remote = await fetchRegistryJson<Partial<SkillshareResultMap["skillshare.home"]>>(registryUrl(), "/api/home");
          const merge = (items: SkillshareHit[] | undefined, fallback: SkillshareHit[]): SkillshareHit[] => {
            if (items === undefined || !Array.isArray(items) || items.length === 0) return fallback;
            const names = new Set(items.map(item => item.package));
            return [...items, ...fallback.filter(item => !names.has(item.package))];
          };
          return {
            stats: remote?.stats ?? { packages: hits.length, versions: hits.length, publishers: 1, weeklyDownloads: 0 },
            recent: merge(remote?.recent, hits),
            popular: merge(remote?.popular, hits),
            trending: merge(remote?.trending, hits),
          } satisfies SkillshareResultMap["skillshare.home"];
        }
        case "skillshare.search": {
          const query = typeof input.query === "string" ? input.query.trim().toLowerCase() : "";
          const sort = input.sort === "downloads" || input.sort === "recent" ? input.sort : "relevance";
          const page = typeof input.page === "number" && input.page > 0 ? Math.floor(input.page) : 1;
          const perPage = 12;
          let hits = readBuiltinCatalog()
            .filter(entry => query.length === 0 || entry.name.toLowerCase().includes(query) || entry.description.toLowerCase().includes(query))
            .map(entry => builtinHit(entry, "0.2.3-alpha.4"));
          if (sort === "downloads") hits = [...hits].sort((a, b) => b.downloads - a.downloads);
          if (sort === "recent") hits = [...hits].sort((a, b) => b.updatedAt - a.updatedAt);
          const remote = await fetchRegistryJson<Partial<SkillshareResultMap["skillshare.search"]>>(registryUrl(), `/api/search?q=${encodeURIComponent(query)}&sort=${sort}&page=${page}`);
          if (Array.isArray(remote?.hits) && remote.hits.length > 0) {
            const names = new Set(hits.map(hit => hit.package));
            const merged = [...remote.hits.filter(hit => !names.has(hit.package)), ...hits];
            return { hits: merged.slice((page - 1) * perPage, page * perPage), total: (remote.total ?? merged.length), page, perPage } satisfies SkillshareResultMap["skillshare.search"];
          }
          const paged = hits.slice((page - 1) * perPage, page * perPage);
          return { hits: paged, total: hits.length, page, perPage } satisfies SkillshareResultMap["skillshare.search"];
        }
        case "skillshare.package": {
          const packageName = typeof input.package === "string" ? input.package : "";
          const entry = readBuiltinCatalog().find(candidate => candidate.name === packageName);
          if (entry === undefined) {
            const remote = await fetchRegistryJson<SkillshareResultMap["skillshare.package"]>(registryUrl(), `/api/packages/${encodeURIComponent(packageName)}`);
            if (remote !== undefined) return remote;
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
          const review = makeReview(action);
          pending.set(review.id, { id: review.id, digest: review.digest, action, state: { id: review.id, type: action.type, state: "ready" } });
          return { review } satisfies SkillshareResultMap["skillshare.prepare"];
        }
        case "skillshare.execute": {
          const id = typeof input.id === "string" ? input.id : "";
          const record = pending.get(id);
          if (record === undefined || record.digest !== input.digest) {
            throw new Error("技能市场操作已过期或不存在，请重新确认");
          }
          const result = executeAction(record.action);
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