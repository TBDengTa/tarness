/**
 * Native dsh capability inventory for the desktop Host.
 *
 * Replaces the legacy OMP disk adapters while the built-in dsh runtime is
 * active: built-in engineering skills and MCP servers are listed from the
 * packaged `@tarness/*` packages, project/user skills come from dsh skill
 * directories, and enable/disable state lives in the desktop dsh home instead
 * of `~/.omp`.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ConfigWriteResult,
  ExtensibilityReadModel,
  McpCatalogEntry,
  McpLastProbe,
  McpLogsReadModel,
  McpReadModel,
  McpServerRecord,
  McpTestResult,
  PluginMarketEntry,
  PluginMarketReadModel,
  PluginMarketSource,
  PluginRecord,
  SkillRecord,
} from "@tarness/client-contract";

export interface DshCapabilityPrefs {
  readonly disabledSkills?: ReadonlyArray<string>;
  readonly disabledMcp?: ReadonlyArray<string>;
  readonly customMcp?: Readonly<Record<string, CustomMcpServerRecord>>;
  readonly disabledLocalPlugins?: ReadonlyArray<string>;
  readonly disabledPlugins?: ReadonlyArray<string>;
  readonly [key: string]: unknown;
}

export interface CustomMcpServerRecord {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly description?: string;
  readonly packageName?: string;
  readonly version?: string;
  readonly entryPath?: string;
  readonly addedAt?: string;
}

export const BUILTIN_MCP_PACKAGES: ReadonlyArray<{ readonly name: string; readonly packageName: string; readonly description: string }> = [
  { name: "tarness", packageName: "@tarness/dsh-mcp-server-tarness", description: "内置技能与工作区协作工具" },
  { name: "tarness-database", packageName: "@tarness/dsh-mcp-server-database", description: "数据库结构检查、查询与调优工具" },
  { name: "tarness-api", packageName: "@tarness/dsh-mcp-server-api", description: "接口定义解析与 HTTP 调试工具" },
  { name: "tarness-design", packageName: "@tarness/dsh-mcp-server-design", description: "设计系统、配色与界面审查工具" },
];

/** Built-in dsh plugin modules that are always loaded by the bundled runtime. */
export const BUILTIN_PLUGIN_MODULES: ReadonlyArray<{ readonly id: string; readonly name: string; readonly module: string; readonly packageName?: string; readonly description: string }> = [
  { id: "skill-builtin", name: "@tarness/dsh-skill-builtin", module: "@tarness/dsh-skill-builtin", description: "内置技能库：数据库、后端、设计、办公文档、测试与运维等中文技能" },
  { id: "harness-registry", name: "@tarness/dsh-harness", module: "@tarness/dsh-harness/plugin", description: "Tarness 内置多模型引擎的注册与选择中心" },
  { id: "harness-sessions", name: "@tarness/dsh-harness-session-registry", module: "@tarness/dsh-harness-session-registry/plugin", description: "管理会话与模型引擎的绑定关系" },
  { id: "harness-routes", name: "@tarness/dsh-harness-routes", module: "@tarness/dsh-harness-routes/plugin", description: "按规则为任务选择模型引擎和回退链路" },
  { id: "harness-dispatch", name: "@tarness/dsh-harness-dispatch", module: "@tarness/dsh-harness-dispatch/plugin", description: "把模型请求分发到对应引擎并汇总执行结果" },
  { id: "engine-native", name: "@tarness/dsh-harness-native", module: "@tarness/dsh-harness-native/plugin", description: "内置原生模型引擎，开箱即用，无需额外窗口" },
  { id: "engine-codex", name: "@tarness/dsh-harness-codex", module: "@tarness/dsh-harness-codex/plugin", description: "Codex 模型引擎适配插件" },
  { id: "engine-kimi", name: "@tarness/dsh-harness-acp-plugin (kimi)", module: "@tarness/dsh-harness-acp-plugin", packageName: "@tarness/dsh-harness-acp-plugin", description: "Kimi 模型引擎适配插件" },
  { id: "engine-minimax", name: "@tarness/dsh-harness-acp-plugin (minimax)", module: "@tarness/dsh-harness-acp-plugin", packageName: "@tarness/dsh-harness-acp-plugin", description: "MiniMax 模型引擎适配插件" },
  { id: "harness-loop-bridge", name: "@tarness/dsh-harness-loop-bridge", module: "@tarness/dsh-harness-loop-bridge/plugin", description: "连接工作台主循环与内置运行时的桥接插件" },
];

const BASE_PROFILE_BUNDLES: ReadonlySet<string> = new Set([
  "@tarness/dsh-base",
  "@tarness/dsh-sdk-app",
  "@tarness/dsh-web-app",
]);

/** Public, community-maintained dsh plugin market index used as the built-in source. */
export const BUILTIN_PLUGIN_MARKET_URL = "https://cdn.dsh.so/market/index.json";
export const BUILTIN_PLUGIN_MARKET_TITLE = "DSH.SO 安装验证与安全审计插件市场";
export const CLAWHUB_DEFAULT_REGISTRY = "https://clawhub.ai";
export const CLAWHUB_PLUGIN_MARKET_TITLE = "ClawHub 插件市场";
const MARKET_CACHE_TTL_MS = 10 * 60 * 1000;
const MARKET_PAGE_SIZE = 30;

type McpFieldTarget = "env" | "arg" | "flag";

export interface McpCatalogFieldDef {
  readonly key: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly required: boolean;
  readonly secret?: boolean;
  readonly defaultValue?: string;
  readonly target: McpFieldTarget;
  readonly envVar?: string;
  readonly flag?: string;
}

export interface McpCatalogEntryDef {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly category: string;
  readonly packageName: string;
  readonly requirement?: string;
  readonly fields: ReadonlyArray<McpCatalogFieldDef>;
}

/** Curated one-click installable MCP servers. Packages are installed into the profile directory and launched with Node. */
export const MCP_CATALOG: ReadonlyArray<McpCatalogEntryDef> = [
  {
    id: "filesystem",
    name: "filesystem",
    label: "文件系统",
    description: "读写本地目录中的文件与目录树，默认工作区目录。",
    category: "文件",
    packageName: "@modelcontextprotocol/server-filesystem",
    requirement: "安装到用户配置目录，由 Node 直接启动",
    fields: [
      { key: "directory", label: "允许访问的目录", placeholder: "留空使用当前工作区（.）", required: false, defaultValue: ".", target: "arg" },
    ],
  },
  {
    id: "memory",
    name: "memory",
    label: "记忆图谱",
    description: "基于知识图谱的持久化记忆存储。",
    category: "知识",
    packageName: "@modelcontextprotocol/server-memory",
    fields: [],
  },
  {
    id: "sequential-thinking",
    name: "sequential-thinking",
    label: "顺序思考",
    description: "动态分步推理与思路修订工具。",
    category: "推理",
    packageName: "@modelcontextprotocol/server-sequential-thinking",
    fields: [],
  },
  {
    id: "playwright",
    name: "playwright",
    label: "Playwright 浏览器",
    description: "浏览器自动化与网页交互（需要本机已安装浏览器）。",
    category: "浏览器",
    packageName: "@playwright/mcp",
    fields: [],
  },
  {
    id: "chrome-devtools",
    name: "chrome-devtools",
    label: "Chrome DevTools",
    description: "通过 DevTools 协议调试与检查 Chrome 页面。",
    category: "浏览器",
    packageName: "chrome-devtools-mcp",
    fields: [],
  },
  {
    id: "context7",
    name: "context7",
    label: "Context7 文档",
    description: "按库名检索最新官方文档与代码示例。",
    category: "开发",
    packageName: "@upstash/context7-mcp",
    fields: [
      { key: "apiKey", label: "API Key（可选）", placeholder: "ctx7sk_...", required: false, secret: true, target: "flag", flag: "--api-key" },
    ],
  },
  {
    id: "github",
    name: "github",
    label: "GitHub",
    description: "检索仓库、Issue 与 Pull Request。",
    category: "开发",
    packageName: "@modelcontextprotocol/server-github",
    fields: [
      { key: "token", label: "Personal Access Token", placeholder: "ghp_...", required: true, secret: true, target: "env", envVar: "GITHUB_PERSONAL_ACCESS_TOKEN" },
    ],
  },
  {
    id: "brave-search",
    name: "brave-search",
    label: "Brave 搜索",
    description: "Brave Search 网页与新闻搜索。",
    category: "搜索",
    packageName: "@modelcontextprotocol/server-brave-search",
    fields: [
      { key: "apiKey", label: "Brave API Key", placeholder: "BSA...", required: true, secret: true, target: "env", envVar: "BRAVE_API_KEY" },
    ],
  },
  {
    id: "notion",
    name: "notion",
    label: "Notion",
    description: "搜索与读写 Notion 页面及数据库。",
    category: "协作",
    packageName: "@notionhq/notion-mcp-server",
    fields: [
      { key: "token", label: "Integration Token", placeholder: "ntn_...", required: true, secret: true, target: "env", envVar: "NOTION_TOKEN" },
    ],
  },
  {
    id: "postgres",
    name: "postgres",
    label: "PostgreSQL",
    description: "以只读方式检查 PostgreSQL 数据库结构并执行查询。",
    category: "数据库",
    packageName: "@modelcontextprotocol/server-postgres",
    fields: [
      { key: "connectionString", label: "连接串", placeholder: "postgresql://user:pass@localhost:5432/db", required: true, secret: true, target: "arg" },
    ],
  },
];

export function dshHomeDirectory(profileDirectory: string): string {
  return join(profileDirectory, "dsh-home");
}

export function dshCapabilityPrefsPath(profileDirectory: string): string {
  return join(dshHomeDirectory(profileDirectory), "tarness-capabilities.json");
}

export function dshProfileDirectory(profileDirectory: string): string {
  return join(dshHomeDirectory(profileDirectory), "profiles", "sdk");
}

export async function readDshCapabilityPrefs(profileDirectory: string): Promise<DshCapabilityPrefs> {
  try {
    const raw = JSON.parse(await readFile(dshCapabilityPrefsPath(profileDirectory), "utf8")) as unknown;
    return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as DshCapabilityPrefs) : {};
  } catch {
    return {};
  }
}

async function writeDshCapabilityPrefs(profileDirectory: string, prefs: DshCapabilityPrefs): Promise<void> {
  const path = dshCapabilityPrefsPath(profileDirectory);
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(prefs, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temp, path);
}

/** Name used by the canvas MCP server (streamable-http, registered by the canvas service). */
export const CANVAS_MCP_NAME = "tarness-canvas";

/** Session-level mount registry consumed by the Runtime kernel (see packages/sdk/server `syncCanvas`). */
export function canvasMcpMountFile(profileDirectory: string): string {
  return join(dshHomeDirectory(profileDirectory), "canvas-mcp.sessions.json");
}

/** MCP endpoint URL currently written by the canvas service, if its local server is up. */
export function readCanvasMcpUrl(profileDirectory: string): string | undefined {
  try {
    const raw = readFileSync(join(dshHomeDirectory(profileDirectory), "canvas-mcp.url"), "utf8").trim();
    return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/mcp$/u.test(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

interface ResolvedBuiltinMcp {
  readonly name: string;
  readonly script: string;
  readonly env: Record<string, string>;
}

interface ResolvedMcpProcess {
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Record<string, string>;
}

function resolveBuiltinAssetsDirectory(): string | undefined {
  const require = createRequire(import.meta.url);
  const candidates: string[] = [];
  try {
    candidates.push(join(dirname(require.resolve("@tarness/dsh-skill-builtin/package.json")), "assets"));
  } catch {
    // Fall back to explicit packaged locations below.
  }
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resources === "string" && resources.length > 0) {
    candidates.push(join(resources, "app", "node_modules", "@tarness", "dsh-skill-builtin", "assets"));
  }
  candidates.push(join(process.cwd(), "node_modules", "@tarness", "dsh-skill-builtin", "assets"));
  candidates.push(join(process.cwd(), "packages", "skill", "skill-builtin", "assets"));
  candidates.push(resolve(dirname(fileURLToPath(import.meta.url)), "../../../..", "packages", "skill", "skill-builtin", "assets"));
  return candidates.find(candidate => existsSync(candidate));
}

function resolveBuiltinMcpServers(): ResolvedBuiltinMcp[] {
  const require = createRequire(import.meta.url);
  const assets = resolveBuiltinAssetsDirectory();
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const servers: ResolvedBuiltinMcp[] = [];
  for (const entry of BUILTIN_MCP_PACKAGES) {
    let script: string;
    try {
      script = require.resolve(`${entry.packageName}/stdio`);
    } catch {
      const devScript = join(repoRoot, "packages", "mcp", entry.packageName.replace("@tarness/dsh-", ""), "lib", "stdio.js");
      if (!existsSync(devScript)) continue;
      script = devScript;
    }
    if (!existsSync(script)) continue;
    const env: Record<string, string> = {};
    if (entry.name === "tarness" && assets !== undefined) {
      const configured = process.env.TARNESS_MCP_SKILLS_DIR;
      env.TARNESS_MCP_SKILLS_DIR = configured && configured.length > 0 ? `${assets}${delimiter}${configured}` : assets;
    }
    servers.push({ name: entry.name, script, env });
  }
  return servers;
}

interface ParsedSkill {
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly path: string;
  readonly dir: string;
}

function parseSkillFile(path: string, fallbackName: string): ParsedSkill | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
  const metadata = frontmatter?.[1] ?? "";
  const descriptionLine = /^description:\s*(.*)$/mu.exec(metadata)?.[1]?.trim() ?? "";
  const description = descriptionLine.length >= 2 &&
    ((descriptionLine.startsWith('"') && descriptionLine.endsWith('"')) || (descriptionLine.startsWith("'") && descriptionLine.endsWith("'")))
    ? descriptionLine.slice(1, -1)
    : descriptionLine;
  const name = /^name:\s*(.*)$/mu.exec(metadata)?.[1]?.trim() || fallbackName;
  const enabled = !/^enabled:\s*false\s*$/mu.test(metadata);
  return { name, description: description || "（无描述）", enabled, path, dir: dirname(path) };
}

function scanSkillDirectory(root: string): ParsedSkill[] {
  if (!existsSync(root)) return [];
  const skills: ParsedSkill[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = join(root, entry.name, "SKILL.md");
    if (!existsSync(file)) continue;
    const parsed = parseSkillFile(file, entry.name);
    if (parsed !== undefined) skills.push(parsed);
  }
  return skills;
}

function listSkillRoots(profileDirectory: string, cwd: string | undefined): {
  readonly builtin: string | undefined;
  readonly global: string;
  readonly project: string[];
} {
  const home = dshHomeDirectory(profileDirectory);
  return {
    builtin: resolveBuiltinAssetsDirectory(),
    global: join(home, "skills"),
    project: cwd === undefined ? [] : [
      join(cwd, ".dsh", "skills"),
      join(cwd, ".tarness", "skills"),
      join(cwd, ".agents", "skills"),
    ],
  };
}

function skillKey(scope: "builtin" | "global" | "project", name: string): string {
  return `${scope}:${name}`;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

interface ProfileManifest {
  name?: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  dsh?: {
    profile?: {
      bundles?: string[];
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

function readProfileManifest(profileDirectory: string): ProfileManifest | undefined {
  const path = join(dshProfileDirectory(profileDirectory), "package.json");
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as ProfileManifest) : undefined;
  } catch {
    return undefined;
  }
}

async function writeProfileManifest(profileDirectory: string, manifest: ProfileManifest): Promise<void> {
  const path = join(dshProfileDirectory(profileDirectory), "package.json");
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function profileBundles(manifest: ProfileManifest | undefined): string[] {
  const bundles = manifest?.dsh?.profile?.bundles;
  return Array.isArray(bundles) ? bundles.filter((item): item is string => typeof item === "string") : [];
}

async function setProfileBundleEnabled(profileDirectory: string, name: string, enabled: boolean): Promise<ProfileManifest> {
  const manifest = readProfileManifest(profileDirectory);
  if (manifest === undefined) throw new Error("请先启动一次内置 Runtime 以初始化配置目录");
  const bundles = profileBundles(manifest);
  const next = enabled ? (bundles.includes(name) ? bundles : [...bundles, name]) : bundles.filter(item => item !== name);
  const updated: ProfileManifest = {
    ...manifest,
    dsh: {
      ...(manifest.dsh ?? {}),
      profile: {
        ...(manifest.dsh?.profile ?? {}),
        bundles: next,
      },
    },
  };
  await writeProfileManifest(profileDirectory, updated);
  return updated;
}

function resolvePackageVersion(packageName: string): string {
  try {
    const require = createRequire(import.meta.url);
    const manifest = JSON.parse(readFileSync(require.resolve(`${packageName}/package.json`), "utf8")) as { version?: unknown };
    if (typeof manifest.version === "string" && manifest.version.length > 0) return manifest.version;
  } catch {
    // Fall through to the bundled runtime version.
  }
  return "0.2.5";
}

function installedExternalPlugins(profileDirectory: string): Array<{ readonly name: string; readonly version: string; readonly enabled: boolean; readonly description?: string; readonly local?: boolean }> {
  const manifest = readProfileManifest(profileDirectory);
  const deps = manifest?.dependencies ?? {};
  const bundles = profileBundles(manifest);
  const builtinNames = new Set(BUILTIN_PLUGIN_MODULES.map(entry => entry.name));
  const result = new Map<string, { readonly name: string; readonly version: string; readonly enabled: boolean; readonly description?: string; readonly local?: boolean }>();
  for (const name of Object.keys(deps)) {
    if (BASE_PROFILE_BUNDLES.has(name) || builtinNames.has(name) || name.startsWith("@tarness/")) continue;
    let version = deps[name]?.replace(/^[^\d]*/u, "") || "unknown";
    let description: string | undefined;
    try {
      const manifestPath = join(dshProfileDirectory(profileDirectory), "node_modules", ...name.split("/"), "package.json");
      const installed = JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: unknown; description?: unknown };
      if (typeof installed.version === "string") version = installed.version;
      if (typeof installed.description === "string" && installed.description.trim().length > 0) description = installed.description.trim();
    } catch {
      // Keep the dependency spec as a fallback label.
    }
    result.set(name, { name, version, enabled: bundles.includes(name), ...(description === undefined ? {} : { description }) });
  }
  let disabledLocal: ReadonlyArray<string> = [];
  try {
    const prefs = JSON.parse(readFileSync(dshCapabilityPrefsPath(profileDirectory), "utf8")) as DshCapabilityPrefs;
    if (Array.isArray(prefs.disabledLocalPlugins)) disabledLocal = prefs.disabledLocalPlugins.filter((item): item is string => typeof item === "string");
  } catch {
    // No local plugin preferences yet.
  }
  const localRoot = join(dshHomeDirectory(profileDirectory), "local-plugins");
  try {
    for (const entry of readdirSync(localRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const installed = JSON.parse(readFileSync(join(localRoot, entry.name, "package.json"), "utf8")) as { name?: unknown; version?: unknown; description?: unknown };
        if (typeof installed.name !== "string" || installed.name.length === 0) continue;
        const description = typeof installed.description === "string" && installed.description.trim().length > 0 ? installed.description.trim() : `${installed.name} 本地插件`;
        result.set(installed.name, {
          name: installed.name,
          version: typeof installed.version === "string" ? installed.version : "1.0.0",
          enabled: !disabledLocal.includes(installed.name),
          description,
          local: true,
        });
      } catch {
        // Ignore incomplete local plugin directories.
      }
    }
  } catch {
    // No local plugins directory yet.
  }
  return [...result.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function localizedText(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (value !== null && typeof value === "object") {
    const record = value as { zh?: unknown; en?: unknown };
    for (const candidate of [record.zh, record.en]) {
      if (typeof candidate === "string" && candidate.trim().length > 0) return candidate.trim();
    }
  }
  return undefined;
}

type DshMarketInstallTarget =
  | { readonly kind: "npm"; readonly version: string }
  | { readonly kind: "git"; readonly url: string; readonly commit: string };

interface DshMarketEntryInternal extends PluginMarketEntry {
  readonly stars: number;
  readonly verified: boolean;
  readonly dshCompatible: boolean;
  readonly installable: boolean;
  readonly installUnavailableReason?: string;
  readonly installTarget?: DshMarketInstallTarget;
}

interface MarketCacheState {
  readonly at: number;
  readonly title: string;
  readonly plugins: ReadonlyArray<DshMarketEntryInternal>;
  readonly categories: ReadonlyArray<{ readonly id: string; readonly count: number }>;
}

const SAFE_GIT_URL = /^https:\/\/[^\s"'\x60$;|&<>]+$/u;
const PINNED_GIT_COMMIT = /^[0-9a-f]{40}$/iu;
const SAFE_PACKAGE_VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/u;

function resolveGitInstallTarget(url: unknown, commit: unknown, path: unknown): { readonly target?: { readonly url: string; readonly commit: string }; readonly reason?: string } {
  if (typeof path === "string" && path.trim().length > 0) return { reason: "暂不支持带子目录路径的 Git 插件" };
  if (typeof url !== "string") return { reason: "Git 插件缺少仓库地址" };
  const trimmedUrl = url.trim().replace(/\/+$/u, "");
  if (trimmedUrl.length === 0 || trimmedUrl.includes("#") || !SAFE_GIT_URL.test(trimmedUrl)) {
    return { reason: "Git 仓库地址必须为不含 shell 特殊字符的 HTTPS 地址" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmedUrl);
  } catch {
    return { reason: "Git 仓库地址格式无效" };
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    return { reason: "Git 仓库地址必须为不含凭据的 HTTPS 地址" };
  }
  const trimmedCommit = typeof commit === "string" ? commit.trim() : "";
  if (!PINNED_GIT_COMMIT.test(trimmedCommit)) return { reason: "Git 插件缺少 40 位固定提交" };
  return { target: { url: trimmedUrl, commit: trimmedCommit.toLowerCase() } };
}

function gitPackageSpec(url: string, commit: string): string {
  const repository = url.endsWith(".git") ? url : `${url}.git`;
  return `git+${repository}#${commit}`;
}

function safeNpmVersion(version: string | undefined, fallback: string): string | undefined {
  const candidate = version?.trim() || fallback;
  return SAFE_PACKAGE_VERSION.test(candidate) ? candidate : undefined;
}

function toPublicMarketEntry(entry: DshMarketEntryInternal, installed: boolean): PluginMarketEntry {
  const { stars: _stars, verified: _verified, installTarget: _installTarget, ...plugin } = entry;
  return { ...plugin, dshCompatible: entry.dshCompatible, installable: entry.installable, installed };
}

function parseMarketIndex(raw: unknown): { readonly title: string; readonly plugins: DshMarketEntryInternal[]; readonly categories: ReadonlyArray<{ readonly id: string; readonly count: number }> } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("插件市场索引格式无效");
  const index = raw as { title?: unknown; plugins?: unknown };
  if (!Array.isArray(index.plugins)) throw new Error("插件市场索引缺少 plugins 列表");
  const title = localizedText(index.title) ?? BUILTIN_PLUGIN_MARKET_TITLE;
  const plugins: DshMarketEntryInternal[] = [];
  for (const item of index.plugins) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rawPlugin = item as {
      name?: unknown;
      title?: unknown;
      description?: unknown;
      author?: unknown;
      metadata?: { category?: unknown; labels?: unknown; sortKeys?: { stars?: unknown } };
      versions?: Array<{ version?: unknown; source?: { type?: unknown; url?: unknown; commit?: unknown; path?: unknown }; engines?: { dsh?: unknown } }>;
    };
    if (typeof rawPlugin.name !== "string" || rawPlugin.name.length === 0) continue;
    const latest = Array.isArray(rawPlugin.versions) ? rawPlugin.versions[0] : undefined;
    if (latest === undefined || latest === null || typeof latest !== "object") continue;
    const sourceType = latest.source?.type;
    if (sourceType !== "npm" && sourceType !== "git") continue;
    const engines = latest.engines;
    const dshCompatible = engines !== null && typeof engines === "object" && engines.dsh !== undefined && engines.dsh !== null && engines.dsh !== "";
    const labels = Array.isArray(rawPlugin.metadata?.labels)
      ? rawPlugin.metadata.labels.filter((label): label is string => typeof label === "string")
      : [];
    const category = typeof rawPlugin.metadata?.category === "string" ? rawPlugin.metadata.category : undefined;
    const titleText = localizedText(rawPlugin.title);
    const descText = localizedText(rawPlugin.description);
    const author = typeof rawPlugin.author === "string" ? rawPlugin.author : undefined;
    const starsRaw = rawPlugin.metadata?.sortKeys?.stars;
    const stars = typeof starsRaw === "number" && Number.isFinite(starsRaw) ? starsRaw : 0;
    const version = typeof latest.version === "string" && latest.version.trim().length > 0 ? latest.version.trim() : undefined;
    let installTarget: DshMarketInstallTarget | undefined;
    let installUnavailableReason: string | undefined;
    if (sourceType === "npm") {
      if (version === undefined || !SAFE_PACKAGE_VERSION.test(version)) {
        installUnavailableReason = "npm 条目缺少有效版本信息";
      } else {
        installTarget = { kind: "npm", version };
      }
    } else {
      const gitTarget = resolveGitInstallTarget(latest.source?.url, latest.source?.commit, latest.source?.path);
      if (gitTarget.target === undefined) installUnavailableReason = gitTarget.reason ?? "Git 插件缺少可用的安装信息";
      else installTarget = { kind: "git", ...gitTarget.target };
    }
    plugins.push({
      name: rawPlugin.name.trim(),
      ...(titleText === undefined ? {} : { title: titleText }),
      ...(descText === undefined ? {} : { description: descText }),
      ...(author === undefined ? {} : { author }),
      ...(version === undefined ? {} : { version }),
      ...(category === undefined ? {} : { category }),
      labels,
      sourceKind: sourceType,
      source: "dsh",
      installed: false,
      stars,
      verified: labels.includes("install-verified"),
      dshCompatible,
      installable: installTarget !== undefined,
      ...(installTarget === undefined ? { installUnavailableReason: installUnavailableReason ?? "缺少可用的安装信息" } : { installTarget }),
    });
  }
  plugins.sort((a, b) => Number(b.verified) - Number(a.verified) || Number(b.dshCompatible) - Number(a.dshCompatible) || b.stars - a.stars || a.name.localeCompare(b.name));
  const categoryCounts = new Map<string, number>();
  for (const plugin of plugins) {
    if (plugin.category !== undefined && plugin.category.length > 0) {
      categoryCounts.set(plugin.category, (categoryCounts.get(plugin.category) ?? 0) + 1);
    }
  }
  const categories = [...categoryCounts.entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return { title, plugins, categories };
}

async function defaultFetchMarketIndexText(): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(BUILTIN_PLUGIN_MARKET_URL, {
      headers: { accept: "application/json", "user-agent": "Tarness-Desktop" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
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
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function parseClawhubPluginItems(raw: unknown): { readonly items: PluginMarketEntry[]; readonly nextCursor?: string; readonly totalCount?: number } {
  const record = asRecord(raw);
  const rows = Array.isArray(record?.items) ? record.items : Array.isArray(record?.results) ? record.results : [];
  const items: PluginMarketEntry[] = [];
  for (const row of rows) {
    const rawItem = asRecord(row);
    if (rawItem === undefined) continue;
    const wrappedPackage = asRecord(rawItem.package);
    const item = wrappedPackage !== undefined && textValue(wrappedPackage.name) !== undefined ? wrappedPackage : rawItem;
    const name = textValue(item.name) ?? textValue(item.packageName);
    if (name === undefined) continue;
    const owner = asRecord(item.owner);
    const latest = asRecord(item.latestVersion);
    const stats = asRecord(item.stats);
    const tags = asRecord(item.tags);
    const rawVersion = textValue(item.latestVersion) ?? textValue(latest?.version) ?? textValue(item.version) ?? textValue(tags?.latest);
    const author = textValue(item.author)
      ?? textValue(item.ownerHandle)
      ?? textValue(owner?.handle)
      ?? textValue(item.publisher)
      ?? textValue(owner?.displayName);
    const title = textValue(item.displayName) ?? textValue(item.title);
    const description = textValue(item.summary) ?? textValue(item.description);
    const category = textValue(item.category)
      ?? (Array.isArray(item.categories) ? item.categories.map(textValue).find((value): value is string => value !== undefined) : undefined);
    const family = item.family === "code-plugin" || item.family === "bundle-plugin" ? item.family : undefined;
    const downloads = numberValue(stats?.downloads) ?? numberValue(item.downloads) ?? numberValue(stats?.installs);
    const official = item.isOfficial === true || item.official === true || item.ownerOfficial === true;
    const rawLabels = Array.isArray(item.labels) ? item.labels.filter((label): label is string => typeof label === "string") : [];
    const labels = official && !rawLabels.includes("official") ? [...rawLabels, "official"] : rawLabels;
    items.push({
      name,
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      ...(author === undefined ? {} : { author }),
      ...(rawVersion === undefined ? {} : { version: rawVersion }),
      ...(category === undefined ? {} : { category }),
      ...(family === undefined ? {} : { family }),
      ...(downloads === undefined ? {} : { downloads }),
      ...(official ? { official: true } : {}),
      labels,
      sourceKind: "npm",
      source: "clawhub",
      installed: false,
    });
  }
  const totalCount = numberValue(record?.totalCount);
  return {
    items,
    ...(totalCount === undefined ? {} : { totalCount }),
    ...(textValue(record?.nextCursor) === undefined ? {} : { nextCursor: textValue(record?.nextCursor) }),
  };
}

function readClawhubRegistryUrl(profileDirectory: string): string {
  try {
    const raw = JSON.parse(readFileSync(join(profileDirectory, "settings.json"), "utf8")) as { "skills.registryUrl"?: unknown; skills?: { registryUrl?: unknown } };
    const direct = raw["skills.registryUrl"] ?? raw.skills?.registryUrl;
    if (typeof direct === "string" && direct.trim().length > 0) {
      const value = direct.trim().replace(/\/+$/u, "");
      if (/^https?:\/\/(?:www\.)?skills\.omp\.sh\/?$/iu.test(value)) return CLAWHUB_DEFAULT_REGISTRY;
      return value;
    }
  } catch {
    // Settings file is optional.
  }
  return CLAWHUB_DEFAULT_REGISTRY;
}

async function defaultFetchClawhubText(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "Tarness-Desktop" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("请求超时");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

interface NpmRunResult {
  readonly stdout: string;
  readonly stderr: string;
}

function resolveDirectNpmInvocation(): { readonly command: string; readonly argsPrefix: ReadonlyArray<string> } | undefined {
  const cliCandidates: string[] = [];
  const execPath = process.env.npm_execpath;
  if (typeof execPath === "string" && existsSync(execPath) && /npm-cli\.(?:js|cjs)$/iu.test(execPath)) cliCandidates.push(execPath);
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (directory.length === 0) continue;
    cliCandidates.push(join(directory, "node_modules", "npm", "bin", "npm-cli.js"));
  }
  cliCandidates.push(join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"));
  const cli = cliCandidates.find(candidate => existsSync(candidate));
  if (cli === undefined) return undefined;
  const nodeCandidates: string[] = [];
  if (typeof process.env.npm_node_execpath === "string" && existsSync(process.env.npm_node_execpath)) nodeCandidates.push(process.env.npm_node_execpath);
  const nodeNames = process.platform === "win32" ? ["node.exe"] : ["node"];
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (directory.length === 0) continue;
    for (const name of nodeNames) nodeCandidates.push(join(directory, name));
  }
  if (/(?:^|[\\/])node(?:\.exe)?$/iu.test(process.execPath)) nodeCandidates.push(process.execPath);
  const node = nodeCandidates.find(candidate => existsSync(candidate));
  if (node === undefined) return undefined;
  return { command: node, argsPrefix: [cli] };
}

function runNpm(cwd: string, args: ReadonlyArray<string>, timeoutMs = 180000): Promise<NpmRunResult> {
  return new Promise((resolvePromise, reject) => {
    const direct = resolveDirectNpmInvocation();
    const command = direct?.command ?? (process.platform === "win32" ? "npm.cmd" : "npm");
    const commandArgs = direct === undefined ? [...args] : [...direct.argsPrefix, ...args];
    const child = spawn(command, commandArgs, {
      cwd,
      shell: direct === undefined && process.platform === "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== undefined) reject(error);
      else resolvePromise({ stdout, stderr });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish(new Error("npm 安装超时"));
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-4000); });
    child.stderr?.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
    child.on("error", error => finish(error));
    child.on("exit", code => {
      if (code === 0) finish();
      else {
        const detail = (stderr || stdout).trim().split(/\r?\n/u).slice(-3).join(" ");
        finish(new Error(detail || `npm 退出码 ${code ?? "unknown"}`));
      }
    });
  });
}

function resolvePackageBin(installRoot: string, packageName: string): { readonly entryPath: string; readonly version: string } {
  const packageDir = join(installRoot, "node_modules", ...packageName.split("/"));
  const manifestPath = join(packageDir, "package.json");
  if (!existsSync(manifestPath)) throw new Error(`安装后未找到 ${packageName} 的 package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: unknown; bin?: unknown };
  const version = typeof manifest.version === "string" ? manifest.version : "unknown";
  let relative: string | undefined;
  if (typeof manifest.bin === "string") relative = manifest.bin;
  else if (manifest.bin !== null && typeof manifest.bin === "object" && !Array.isArray(manifest.bin)) {
    const entries = Object.entries(manifest.bin as Record<string, unknown>)
      .filter((pair): pair is [string, string] => typeof pair[1] === "string");
    const unscoped = packageName.startsWith("@") ? packageName.split("/")[1] ?? packageName : packageName;
    const preferred = entries.find(([key]) => key === unscoped)
      ?? entries.find(([key]) => key.includes("mcp") || key.includes(unscoped))
      ?? entries[0];
    relative = preferred?.[1];
  }
  if (relative === undefined || relative.length === 0) throw new Error(`${packageName} 未声明可用的 bin 入口`);
  const entryPath = resolve(packageDir, relative);
  if (!existsSync(entryPath)) throw new Error(`${packageName} 的入口脚本不存在：${relative}`);
  return { entryPath, version };
}

export interface McpInstallPackageInput {
  readonly installRoot: string;
  readonly packageName: string;
}

export interface McpInstallPackageResult {
  readonly entryPath: string;
  readonly version: string;
}

/** Install an MCP server package into the profile's dedicated directory and resolve its Node entry script. */
export async function defaultInstallMcpPackage(input: McpInstallPackageInput): Promise<McpInstallPackageResult> {
  await mkdir(input.installRoot, { recursive: true });
  const packageJsonPath = join(input.installRoot, "package.json");
  if (!existsSync(packageJsonPath)) {
    const safeName = `tarness-mcp-${input.packageName.replace(/[^A-Za-z0-9._-]+/gu, "-")}`.slice(0, 60);
    await writeFile(packageJsonPath, `${JSON.stringify({ name: safeName, private: true, version: "1.0.0" }, null, 2)}\n`, "utf8");
  }
  await runNpm(input.installRoot, [
    "install",
    "--prefix", input.installRoot,
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "--save-exact",
    `${input.packageName}@latest`,
  ]);
  return resolvePackageBin(input.installRoot, input.packageName);
}

export interface PluginInstallPackageInput {
  readonly profileDirectory: string;
  readonly name: string;
  readonly spec: string;
}

export interface PluginInstallPackageResult {
  readonly bundle: boolean;
  readonly version?: string;
}

async function assertGitAvailable(): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn("git", ["--version"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let settled = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(message));
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      fail("检查 Git 环境超时，安装 Git 插件需要本机已安装 Git");
    }, 10000);
    child.on("error", error => {
      const code = (error as NodeJS.ErrnoException).code;
      fail(code === "ENOENT" ? "安装 Git 插件需要本机已安装 Git" : `无法启动 Git：${error.message}`);
    });
    child.on("exit", code => {
      if (code === 0) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolvePromise();
        }
        return;
      }
      fail(`Git 不可用（退出码 ${code ?? "unknown"}），安装 Git 插件需要本机已安装 Git`);
    });
  });
}

/** Install one plugin package into the dsh sdk profile and verify it declares a dsh bundle patch. */
export async function defaultInstallPluginPackage(input: PluginInstallPackageInput): Promise<PluginInstallPackageResult> {
  const profileDir = dshProfileDirectory(input.profileDirectory);
  if (!existsSync(join(profileDir, "package.json"))) throw new Error("请先启动一次内置 Runtime 以初始化配置目录");
  if (input.spec.startsWith("git+")) await assertGitAvailable();
  await runNpm(profileDir, [
    "install",
    "--prefix", profileDir,
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    "--save-exact",
    input.spec,
  ]);
  const manifestPath = join(profileDir, "node_modules", ...input.name.split("/"), "package.json");
  let manifest: { version?: unknown; dsh?: { bundle?: { patch?: unknown } } } = {};
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as typeof manifest;
  } catch {
    // Missing manifest is handled below as a non-bundle package.
  }
  const patch = manifest.dsh?.bundle?.patch;
  const bundle = typeof patch === "string" || (Array.isArray(patch) && patch.length > 0);
  if (!bundle) {
    try {
      await runNpm(profileDir, ["uninstall", "--prefix", profileDir, "--no-audit", "--no-fund", input.name]);
    } catch {
      // Best-effort rollback; the package is still rejected below.
    }
  }
  return {
    bundle,
    ...(typeof manifest.version === "string" ? { version: manifest.version } : {}),
  };
}

export interface DshCapabilityAdapterOptions {
  readonly profileDirectory: string;
  readonly getCwd: () => string | undefined;
  readonly nodeExecutable: string;
  readonly revealDirectory?: (directory: string) => Promise<void>;
  /** Test seams; production uses npm + the public market index. */
  readonly installMcpPackage?: (input: McpInstallPackageInput) => Promise<McpInstallPackageResult>;
  readonly installPluginPackage?: (input: PluginInstallPackageInput) => Promise<PluginInstallPackageResult>;
  readonly fetchMarketIndex?: () => Promise<string>;
  readonly fetchClawhubText?: (url: string) => Promise<string>;
  readonly clawhubRegistryUrl?: () => string | undefined;
}

export interface DshCapabilityAdapters {
  readonly extensibility: {
    get(): Promise<ExtensibilityReadModel>;
    market(input: {
      readonly query?: string;
      readonly page?: number;
      readonly pageSize?: number;
      readonly category?: string;
      readonly source?: PluginMarketSource;
      readonly cursor?: string;
    }): Promise<PluginMarketReadModel>;
    install(input: { readonly name: string; readonly version?: string; readonly source?: PluginMarketSource }): Promise<ConfigWriteResult>;
    createSkill(input: {
      readonly name: string;
      readonly description: string;
      readonly instructions?: string;
      readonly scope?: "user" | "project";
      readonly icon?: string;
    }): Promise<ConfigWriteResult>;
    createPlugin(input: {
      readonly name: string;
      readonly description?: string;
      readonly template?: "tool" | "command" | "bootstrap";
    }): Promise<ConfigWriteResult>;
    setEnabled(input: { readonly name: string; readonly enabled: boolean; readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
    setSkillEnabled(input: { readonly name: string; readonly enabled: boolean; readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
    revealSkill(input: { readonly name: string; readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
    revealSkillRoot(input?: { readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
  };
  readonly mcp: {
    get(): Promise<McpReadModel>;
    install(input: { readonly id: string; readonly values?: Readonly<Record<string, string>> }): Promise<ConfigWriteResult>;
    create(input: {
      readonly name: string;
      readonly description?: string;
      readonly command: string;
      readonly args?: ReadonlyArray<string>;
      readonly env?: Readonly<Record<string, string>>;
    }): Promise<ConfigWriteResult>;
    setEnabled(input: { readonly name: string; readonly enabled: boolean; readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
    refresh(input?: { readonly name?: string }): Promise<ConfigWriteResult>;
    test(input: { readonly name: string; readonly scope?: "user" | "project" }): Promise<McpTestResult>;
    logs(input: { readonly name: string }): Promise<McpLogsReadModel>;
  };
}

function parseMcpHttpText(raw: string): { result?: Record<string, unknown>; error?: { message?: string } } | undefined {
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim().replace(/^data:\s*/u, "");
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed) as { result?: Record<string, unknown>; error?: { message?: string } };
      if (parsed.result !== undefined || parsed.error !== undefined) return parsed;
    } catch {
      // Ignore keep-alive comments and non-JSON fragments.
    }
  }
  return undefined;
}

/** Probe a streamable-http MCP endpoint (the canvas server): initialize + best-effort tools/list. */
async function probeHttpMcp(url: string): Promise<McpTestResult> {
  const startedAt = Date.now();
  const baseHeaders = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  const post = async (payload: unknown, sessionId?: string): Promise<{ response: Response; text: string }> => {
    const response = await fetch(url, {
      method: "POST",
      headers: sessionId === undefined ? baseHeaders : { ...baseHeaders, "mcp-session-id": sessionId },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    return { response, text: await response.text() };
  };
  try {
    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "tarness", version: "1.0" } },
    });
    if (!init.response.ok) {
      return { ok: false, latencyMs: Math.max(0, Date.now() - startedAt), detail: `画布 MCP 返回 HTTP ${init.response.status}` };
    }
    const initialized = parseMcpHttpText(init.text);
    if (initialized?.result === undefined) {
      return { ok: false, latencyMs: Math.max(0, Date.now() - startedAt), detail: initialized?.error?.message ?? "画布 MCP 未返回初始化结果" };
    }
    const sessionId = init.response.headers.get("mcp-session-id") ?? undefined;
    let toolCount: number | undefined;
    try {
      await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionId);
      const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, sessionId);
      const tools = parseMcpHttpText(list.text)?.result?.tools;
      if (Array.isArray(tools)) toolCount = tools.length;
    } catch {
      // Tool listing is best-effort; a completed initialize already proves the endpoint is alive.
    }
    return {
      ok: true,
      latencyMs: Math.max(0, Date.now() - startedAt),
      detail: toolCount === undefined ? "画布 MCP 已连接" : `已发现 ${toolCount} 个画布工具`,
      ...(toolCount === undefined ? {} : { toolCount }),
    };
  } catch (error) {
    return { ok: false, latencyMs: Math.max(0, Date.now() - startedAt), detail: error instanceof Error ? error.message : String(error) };
  }
}

export function createDshCapabilityAdapters(options: DshCapabilityAdapterOptions): DshCapabilityAdapters {
  const { profileDirectory, getCwd, nodeExecutable, revealDirectory } = options;
  const installMcpPackage = options.installMcpPackage ?? defaultInstallMcpPackage;
  const installPluginPackage = options.installPluginPackage ?? defaultInstallPluginPackage;
  const fetchMarketIndex = options.fetchMarketIndex ?? defaultFetchMarketIndexText;
  const fetchClawhubText = options.fetchClawhubText ?? defaultFetchClawhubText;
  const clawhubRegistryUrl = options.clawhubRegistryUrl ?? (() => readClawhubRegistryUrl(profileDirectory));
  let marketCache: MarketCacheState | undefined;
  let marketInFlight: Promise<MarketCacheState> | undefined;

  const disabledSkills = async (): Promise<Set<string>> => new Set((await readDshCapabilityPrefs(profileDirectory)).disabledSkills ?? []);
  const disabledMcp = async (): Promise<Set<string>> => new Set((await readDshCapabilityPrefs(profileDirectory)).disabledMcp ?? []);

  const listSkills = async (): Promise<SkillRecord[]> => {
    const prefsDisabled = await disabledSkills();
    const cwd = getCwd();
    const roots = listSkillRoots(profileDirectory, cwd);
    const seen = new Map<string, SkillRecord>();
    const add = (skill: ParsedSkill, rawScope: "builtin" | "global" | "project") => {
      if (seen.has(skill.name)) return;
      const scope: SkillRecord["scope"] = rawScope === "project" ? "workspace" : rawScope;
      const disabled = prefsDisabled.has(skillKey(rawScope, skill.name));
      seen.set(skill.name, {
        name: skill.name,
        desc: skill.description,
        scope,
        sourceKind: "native",
        sourceLabel: rawScope === "builtin" ? "内置" : rawScope === "project" ? "项目" : "用户",
        enabled: skill.enabled && !disabled,
        hide: false,
      });
    };
    // Precedence: project overrides user, which overrides bundled defaults.
    for (const root of roots.project) for (const skill of scanSkillDirectory(root)) add(skill, "project");
    for (const skill of scanSkillDirectory(roots.global)) add(skill, "global");
    if (roots.builtin !== undefined) for (const skill of scanSkillDirectory(roots.builtin)) add(skill, "builtin");
    return [...seen.values()];
  };

  const findSkillDirectory = async (name: string, scope: "user" | "project" | undefined): Promise<string | undefined> => {
    const cwd = getCwd();
    const roots = listSkillRoots(profileDirectory, cwd);
    const candidates = scope === "user"
      ? [roots.global]
      : scope === "project"
        ? roots.project
        : [...roots.project, roots.global, ...(roots.builtin === undefined ? [] : [roots.builtin])];
    for (const root of candidates) {
      const dir = join(root, name);
      if (isDirectory(dir) && existsSync(join(dir, "SKILL.md"))) return dir;
    }
    return undefined;
  };

  const probeMcp = (server: ResolvedMcpProcess): Promise<McpTestResult> => new Promise(resolvePromise => {
    const startedAt = Date.now();
    const child = spawn(server.command, [...server.args], {
      cwd: getCwd() ?? process.cwd(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, ...server.env },
    });
    let settled = false;
    let stdoutBuffer = "";
    let toolCount: number | undefined;
    let detail = "";
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* already gone */ }
      resolvePromise({
        ok,
        latencyMs: Math.max(0, Date.now() - startedAt),
        detail: detail || (ok ? "连接成功" : "连接失败"),
        ...(toolCount === undefined ? {} : { toolCount }),
      });
    };
    const timer = setTimeout(() => {
      detail = "探测超时";
      finish(false);
    }, 20000);
    child.on("error", error => {
      detail = error.message;
      finish(false);
    });
    child.on("exit", code => {
      if (!settled) {
        detail = `进程提前退出 (${code ?? "unknown"})`;
        finish(false);
      }
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      let newline = stdoutBuffer.indexOf("\n");
      while (newline >= 0) {
        const line = stdoutBuffer.slice(0, newline).trim();
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        if (line.length > 0) {
          try {
            const message = JSON.parse(line) as { id?: number; result?: { tools?: unknown[] }; error?: { message?: string } };
            if (message.id === 2) {
              if (Array.isArray(message.result?.tools)) {
                toolCount = message.result.tools.length;
                detail = `已发现 ${toolCount} 个工具`;
                finish(true);
              } else {
                detail = message.error?.message ?? "tools/list 未返回工具列表";
                finish(false);
              }
            }
          } catch {
            // Ignore non-JSON server log lines on stdout.
          }
        }
        newline = stdoutBuffer.indexOf("\n");
      }
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "tarness-desktop", version: "1.0.0" } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
  });

  const lastProbes = new Map<string, McpLastProbe>();

  const resolveCustomMcpProcess = (record: CustomMcpServerRecord): ResolvedMcpProcess => ({
    name: record.name,
    command: record.command,
    args: record.args,
    env: { ...record.env },
  });

  const loadMarket = async (): Promise<{ readonly market: MarketCacheState; readonly warning?: string }> => {
    if (marketCache !== undefined && Date.now() - marketCache.at < MARKET_CACHE_TTL_MS) return { market: marketCache };
    if (marketInFlight !== undefined) {
      try {
        return { market: await marketInFlight };
      } catch (error) {
        if (marketCache !== undefined) {
          const message = error instanceof Error ? error.message : String(error);
          return { market: marketCache, warning: `插件市场索引刷新失败，显示上次缓存：${message}` };
        }
        throw error;
      }
    }
    const request = (async (): Promise<MarketCacheState> => {
      const text = await fetchMarketIndex();
      const parsed = parseMarketIndex(JSON.parse(text) as unknown);
      const cache: MarketCacheState = { at: Date.now(), title: parsed.title, plugins: parsed.plugins, categories: parsed.categories };
      marketCache = cache;
      return cache;
    })();
    marketInFlight = request;
    try {
      return { market: await request };
    } catch (error) {
      if (marketCache !== undefined) {
        const message = error instanceof Error ? error.message : String(error);
        return { market: marketCache, warning: `插件市场索引刷新失败，显示上次缓存：${message}` };
      }
      throw error;
    } finally {
      if (marketInFlight === request) marketInFlight = undefined;
    }
  };

  /** 将工作区 `.dsh/plugins/*` 中由 AI 或用户编写的本地插件同步到 dsh 本地插件目录。 */
  function syncWorkspacePlugins(): void {
    const cwd = getCwd();
    if (cwd === undefined) return;
    const sourceRoot = join(cwd, ".dsh", "plugins");
    if (!existsSync(sourceRoot)) return;
    const targetRoot = join(dshHomeDirectory(profileDirectory), "local-plugins");
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(sourceRoot, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const source = join(sourceRoot, entry.name);
      const manifestPath = join(source, "package.json");
      if (!existsSync(manifestPath)) continue;
      let manifest: { name?: unknown; version?: unknown; dsh?: { bundle?: { patch?: unknown } } };
      try {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as typeof manifest;
      } catch {
        continue;
      }
      if (typeof manifest.name !== "string" || manifest.name.length === 0) continue;
      if (typeof manifest.dsh?.bundle?.patch !== "string") continue;
      if (!existsSync(join(source, manifest.dsh.bundle.patch))) continue;
      const destination = join(targetRoot, entry.name);
      try {
        if (existsSync(join(destination, "package.json")) && readFileSync(join(destination, "package.json"), "utf8") === readFileSync(manifestPath, "utf8")) continue;
        mkdirSync(targetRoot, { recursive: true });
        cpSync(source, destination, {
          recursive: true,
          force: true,
          filter: candidate => !/[\\/](?:node_modules|\.git)(?:[\\/]|$)/u.test(candidate.slice(source.length)),
        });
      } catch {
        // 单个工作区插件同步失败不影响能力列表加载。
      }
    }
  }

  const extensibility: DshCapabilityAdapters["extensibility"] = {
    async get() {
      try {
        syncWorkspacePlugins();
      } catch {
        // ignore workspace plugin sync failures
      }
      const skills = await listSkills();
      const builtins: PluginRecord[] = BUILTIN_PLUGIN_MODULES.map(entry => ({
        name: entry.name,
        version: resolvePackageVersion(entry.packageName ?? entry.name),
        description: entry.description,
        sourceKind: "npm",
        srcLabel: "内置",
        enabled: true,
        status: "configured",
        tools: 0,
        commands: 0,
        hooks: 0,
        ui: false,
        toolItems: [],
        commandItems: [],
        hookItems: [],
        uiItems: [],
      }));
      const externals: PluginRecord[] = installedExternalPlugins(profileDirectory).map(plugin => ({
        name: plugin.name,
        version: plugin.version,
        ...(plugin.description === undefined ? {} : { description: plugin.description }),
        sourceKind: "npm",
        srcLabel: plugin.local ? "本地创建" : "市场",
        enabled: plugin.enabled,
        status: "configured",
        tools: 0,
        commands: 0,
        hooks: 0,
        ui: false,
        toolItems: [],
        commandItems: [],
        hookItems: [],
        uiItems: [],
      }));
      return {
        skills,
        managedSkills: [],
        plugins: [...builtins, ...externals],
        warnings: [],
        generatedAt: new Date().toISOString(),
      };
    },
    async market(input) {
      const source: PluginMarketSource = input.source === "clawhub" ? "clawhub" : "dsh";
      const page = Number.isFinite(input.page) && (input.page ?? 0) >= 1 ? Math.floor(input.page as number) : 1;
      const pageSize = Number.isFinite(input.pageSize) && (input.pageSize ?? 0) >= 1
        ? Math.min(100, Math.floor(input.pageSize as number))
        : MARKET_PAGE_SIZE;
      const generatedAt = new Date().toISOString();

      if (source === "clawhub") {
        const registry = (clawhubRegistryUrl() ?? CLAWHUB_DEFAULT_REGISTRY).replace(/\/+$/u, "");
        const sourceUrl = `${registry}/api/v1/plugins`;
        try {
          const deps = readProfileManifest(profileDirectory)?.dependencies ?? {};
          const installedNames = new Set(Object.keys(deps));
          const query = input.query?.trim() ?? "";
          const category = input.category?.trim() ?? "";
          if (query.length > 0) {
            const text = await fetchClawhubText(`${registry}/api/v1/plugins/search?q=${encodeURIComponent(query)}&limit=100`);
            const parsed = parseClawhubPluginItems(JSON.parse(text) as unknown);
            const filtered = category.length === 0
              ? parsed.items
              : parsed.items.filter(plugin => plugin.category === category);
            const start = (page - 1) * pageSize;
            const pagePlugins = filtered.slice(start, start + pageSize).map(plugin => ({
              ...plugin,
              installed: installedNames.has(plugin.name),
            }));
            return {
              source: CLAWHUB_PLUGIN_MARKET_TITLE,
              sourceId: "clawhub",
              sourceUrl,
              plugins: pagePlugins,
              totalKind: "capped",
              searchCapped: true,
              page,
              pageSize,
              warnings: [],
              generatedAt,
            };
          }
          const params = new URLSearchParams({ limit: String(pageSize) });
          if (input.cursor?.trim()) params.set("cursor", input.cursor.trim());
          if (category.length > 0) params.set("category", category);
          const text = await fetchClawhubText(`${sourceUrl}?${params.toString()}`);
          const parsed = parseClawhubPluginItems(JSON.parse(text) as unknown);
          const pagePlugins = parsed.items.map(plugin => ({
            ...plugin,
            installed: installedNames.has(plugin.name),
          }));
          const totalKnown = parsed.totalCount !== undefined;
          return {
            source: CLAWHUB_PLUGIN_MARKET_TITLE,
            sourceId: "clawhub",
            sourceUrl,
            plugins: pagePlugins,
            ...(totalKnown ? { total: parsed.totalCount } : {}),
            totalKind: totalKnown ? "exact" : "unknown",
            page,
            pageSize,
            ...(parsed.nextCursor === undefined ? {} : { nextCursor: parsed.nextCursor }),
            warnings: [],
            generatedAt,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            source: CLAWHUB_PLUGIN_MARKET_TITLE,
            sourceId: "clawhub",
            sourceUrl,
            plugins: [],
            totalKind: "unknown",
            page,
            pageSize,
            warnings: [message],
            generatedAt,
            unavailableReason: `无法获取 ClawHub 插件目录：${message}`,
          };
        }
      }

      try {
        const { market, warning } = await loadMarket();
        const deps = readProfileManifest(profileDirectory)?.dependencies ?? {};
        const installedNames = new Set(Object.keys(deps));
        const query = input.query?.trim().toLocaleLowerCase() ?? "";
        const category = input.category?.trim() ?? "";
        const filtered = market.plugins.filter(plugin => {
          if (category.length > 0 && plugin.category !== category) return false;
          if (query.length === 0) return true;
          const haystack = [plugin.name, plugin.title, plugin.description, plugin.author, plugin.category, ...plugin.labels]
            .filter((value): value is string => typeof value === "string")
            .join(" ")
            .toLocaleLowerCase();
          return haystack.includes(query);
        });
        const start = (page - 1) * pageSize;
        const pagePlugins = filtered.slice(start, start + pageSize).map(plugin => toPublicMarketEntry(plugin, installedNames.has(plugin.name)));
        return {
          source: market.title,
          sourceId: "dsh",
          sourceUrl: BUILTIN_PLUGIN_MARKET_URL,
          plugins: pagePlugins,
          total: filtered.length,
          totalKind: "exact",
          categories: market.categories,
          page,
          pageSize,
          warnings: warning === undefined ? [] : [warning],
          generatedAt,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          source: BUILTIN_PLUGIN_MARKET_TITLE,
          sourceId: "dsh",
          sourceUrl: BUILTIN_PLUGIN_MARKET_URL,
          plugins: [],
          totalKind: "unknown",
          page,
          pageSize,
          warnings: [message],
          generatedAt,
          unavailableReason: `无法获取内置插件市场索引：${message}`,
        };
      }
    },
    async install(input) {
      const source: PluginMarketSource = input.source === "clawhub" ? "clawhub" : "dsh";
      const name = input.name.trim();
      if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/iu.test(name)) {
        return { applied: false, runtimeEffect: "restart-process", message: `插件名称无效：${input.name}` };
      }
      try {
        if (source === "dsh") {
          const { market } = await loadMarket();
          const entry = market.plugins.find(plugin => plugin.name === name);
          if (entry === undefined) {
            return { applied: false, runtimeEffect: "restart-process", message: `插件不在内置市场索引中：${name}` };
          }
          const installTarget = entry.installTarget;
          if (!entry.installable || installTarget === undefined) {
            return { applied: false, runtimeEffect: "restart-process", message: entry.installUnavailableReason ?? `${name} 缺少可用的安装信息` };
          }
          const manifest = readProfileManifest(profileDirectory);
          if (manifest === undefined) {
            return { applied: false, runtimeEffect: "restart-process", message: "请先启动一次内置 Runtime 以初始化配置目录" };
          }
          if ((manifest.dependencies ?? {})[name] !== undefined) {
            return { applied: false, runtimeEffect: "restart-process", message: `插件已安装：${name}` };
          }
          let spec: string;
          if (installTarget.kind === "npm") {
            const version = safeNpmVersion(input.version, installTarget.version);
            if (version === undefined) {
              return { applied: false, runtimeEffect: "restart-process", message: `插件版本无效：${input.version ?? ""}` };
            }
            spec = `${name}@${version}`;
          } else {
            spec = gitPackageSpec(installTarget.url, installTarget.commit);
          }
          const installed = await installPluginPackage({
            profileDirectory,
            name,
            spec,
          });
          if (!installed.bundle) {
            return { applied: false, runtimeEffect: "restart-process", message: `${name} 不是可挂载的 dsh 插件包（缺少 dsh.bundle.patch），已取消安装` };
          }
          await setProfileBundleEnabled(profileDirectory, name, true);
          return {
            applied: true,
            runtimeEffect: "restart-process",
            message: `已安装插件 ${entry.title ?? name}${installed.version ? ` ${installed.version}` : ""}，重新启动内置 Runtime 后生效`,
          };
        }
        const manifest = readProfileManifest(profileDirectory);
        if (manifest === undefined) {
          return { applied: false, runtimeEffect: "restart-process", message: "请先启动一次内置 Runtime 以初始化配置目录" };
        }
        if ((manifest.dependencies ?? {})[name] !== undefined) {
          return { applied: false, runtimeEffect: "restart-process", message: `插件已安装：${name}` };
        }
        const version = safeNpmVersion(input.version, "latest");
        if (version === undefined) {
          return { applied: false, runtimeEffect: "restart-process", message: `ClawHub 插件版本无效：${input.version ?? ""}` };
        }
        const installed = await installPluginPackage({
          profileDirectory,
          name,
          spec: `${name}@${version}`,
        });
        if (!installed.bundle) {
          return {
            applied: false,
            runtimeEffect: "restart-process",
            message: `ClawHub 插件 ${name} 属于 OpenClaw 生态，不包含 DSH 挂载清单（dsh.bundle.patch），无法在 Tarness 运行时启用，已取消安装`,
          };
        }
        await setProfileBundleEnabled(profileDirectory, name, true);
        return {
          applied: true,
          runtimeEffect: "restart-process",
          message: `已安装插件 ${name}${installed.version ? ` ${installed.version}` : ""}，重新启动内置 Runtime 后生效`,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          applied: false,
          runtimeEffect: "restart-process",
          message: source === "clawhub" ? `ClawHub 插件安装失败：${message}` : `插件安装失败：${message}`,
        };
      }
    },
    async createSkill(input) {
      const name = input.name.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/u.test(name)) {
        return { applied: false, runtimeEffect: "new-session", message: "技能名称需为 2-64 位字母、数字、点、横线或下划线" };
      }
      const description = input.description.trim();
      if (description.length === 0) {
        return { applied: false, runtimeEffect: "new-session", message: "请填写技能简介" };
      }
      const cwd = getCwd();
      const roots = listSkillRoots(profileDirectory, cwd);
      const scope = input.scope === "user" ? "user" : "project";
      const root = scope === "project" ? roots.project[0] : roots.global;
      if (root === undefined) {
        return { applied: false, runtimeEffect: "new-session", message: "请先打开一个项目再创建项目技能" };
      }
      const dir = join(root, name);
      if (existsSync(join(dir, "SKILL.md"))) {
        return { applied: false, runtimeEffect: "new-session", message: `技能已存在：${name}` };
      }
      try {
        await mkdir(dir, { recursive: true });
        const icon = input.icon?.trim();
        const instructions = input.instructions?.trim() || `# ${name}\n\n## 使用场景\n${description}\n\n## 工作流程\n1. 明确任务目标与输入材料\n2. 按步骤执行并检查结果\n3. 输出清晰、可执行的中文结论`;
        const frontmatter = [
          "---",
          `name: ${name}`,
          `description: ${JSON.stringify(description)}`,
          "version: 1",
          ...(icon === undefined || icon.length === 0 ? [] : [`icon: ${JSON.stringify(icon)}`]),
          "---",
          "",
        ].join("\n");
        await writeFile(join(dir, "SKILL.md"), `${frontmatter}${instructions}\n`, "utf8");
        return { applied: true, runtimeEffect: "new-session", message: `已创建技能 ${name}，新会话即可使用` };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { applied: false, runtimeEffect: "new-session", message: `创建技能失败：${message}` };
      }
    },
    async createPlugin(input) {
      const rawName = input.name.trim();
      if (rawName.length === 0) {
        return { applied: false, runtimeEffect: "restart-process", message: "请填写插件名称" };
      }
      let slug = rawName.toLocaleLowerCase().replace(/[^a-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "");
      if (slug.length < 2) {
        const digest = createHash("sha256").update(rawName).digest("hex").slice(0, 8);
        slug = `local-${digest}`;
      }
      slug = slug.slice(0, 48);
      const packageName = `tarness-plugin-${slug}`;
      if (installedExternalPlugins(profileDirectory).some(plugin => plugin.name === packageName || plugin.local && plugin.name === packageName)) {
        return { applied: false, runtimeEffect: "restart-process", message: `插件已存在：${packageName}` };
      }
      const description = input.description?.trim() || `${rawName} 本地插件`;
      const pluginDir = join(dshHomeDirectory(profileDirectory), "local-plugins", slug);
      const template = input.template ?? "tool";
      try {
        await mkdir(pluginDir, { recursive: true });
        const pluginManifest = {
          name: packageName,
          version: "1.0.0",
          description,
          type: "module",
          main: "index.js",
          exports: { ".": "./index.js", "./plugin": "./index.js" },
          dsh: { bundle: { patch: "patch.yml", template } },
        };
        await writeFile(join(pluginDir, "package.json"), `${JSON.stringify(pluginManifest, null, 2)}\n`, "utf8");
        await writeFile(join(pluginDir, "patch.yml"), [
          "# Generated by Tarness capability center.",
          "- insert:",
          `    - id: ${packageName}`,
          `      name: ${packageName}`,
          "      config:",
          `        template: ${JSON.stringify(template)}`,
          "",
        ].join("\n"), "utf8");
        await writeFile(join(pluginDir, "index.js"), [
          `// ${description}`,
          `export const name = ${JSON.stringify(packageName)}`,
          "export const inject = []",
          "export function apply() {}",
          "",
        ].join("\n"), "utf8");
        return {
          applied: true,
          runtimeEffect: "restart-process",
          message: `已创建插件 ${packageName}，重新启动应用后加载`,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { applied: false, runtimeEffect: "restart-process", message: `创建插件失败：${message}` };
      }
    },
    async setEnabled(input) {
      if (BUILTIN_PLUGIN_MODULES.some(entry => entry.name === input.name)) {
        return { applied: false, runtimeEffect: "new-session", message: `内置插件 ${input.name} 随 Runtime 固定加载，暂不支持停用` };
      }
      const external = installedExternalPlugins(profileDirectory).find(plugin => plugin.name === input.name);
      if (external === undefined) {
        return { applied: false, runtimeEffect: "new-session", message: `未找到插件：${input.name}` };
      }
      try {
        if (external.local) {
          const prefs = await readDshCapabilityPrefs(profileDirectory);
          const disabled = new Set(prefs.disabledLocalPlugins ?? []);
          if (input.enabled) disabled.delete(input.name);
          else disabled.add(input.name);
          await writeDshCapabilityPrefs(profileDirectory, { ...prefs, disabledLocalPlugins: [...disabled] });
          return {
            applied: true,
            runtimeEffect: "restart-process",
            message: input.enabled ? `已启用插件 ${input.name}，重新启动应用后生效` : `已停用插件 ${input.name}，重新启动应用后生效`,
          };
        }
        await setProfileBundleEnabled(profileDirectory, input.name, input.enabled);
        return {
          applied: true,
          runtimeEffect: "restart-process",
          message: input.enabled ? `已启用插件 ${input.name}，重新启动内置 Runtime 后生效` : `已停用插件 ${input.name}，重新启动内置 Runtime 后生效`,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { applied: false, runtimeEffect: "restart-process", message };
      }
    },
    async setSkillEnabled(input) {
      const skills = await listSkills();
      const target = skills.find(skill => skill.name === input.name);
      if (target === undefined) {
        return { applied: false, runtimeEffect: "new-session", message: `未找到技能：${input.name}` };
      }
      const scope = target.scope === "builtin" ? "builtin" : target.scope === "workspace" ? "project" : "global";
      const key = skillKey(scope, input.name);
      const prefs = await readDshCapabilityPrefs(profileDirectory);
      const set = new Set(prefs.disabledSkills ?? []);
      if (input.enabled) set.delete(key);
      else set.add(key);
      await writeDshCapabilityPrefs(profileDirectory, { ...prefs, disabledSkills: [...set] });
      return {
        applied: true,
        runtimeEffect: "new-session",
        message: input.enabled ? `已启用技能 ${input.name}` : `已停用技能 ${input.name}`,
      };
    },
    async revealSkill(input) {
      const dir = await findSkillDirectory(input.name, input.scope);
      if (dir === undefined) return { applied: false, runtimeEffect: "immediate", message: `未找到技能：${input.name}` };
      if (revealDirectory === undefined) return { applied: false, runtimeEffect: "immediate", message: "当前环境不能打开文件夹" };
      await revealDirectory(dir);
      return { applied: true, runtimeEffect: "immediate" };
    },
    async revealSkillRoot(input) {
      const cwd = getCwd();
      const target = input?.scope === "project"
        ? (cwd === undefined ? undefined : join(cwd, ".dsh", "skills"))
        : join(dshHomeDirectory(profileDirectory), "skills");
      if (target === undefined) return { applied: false, runtimeEffect: "immediate", message: "请先打开一个项目" };
      if (revealDirectory === undefined) return { applied: false, runtimeEffect: "immediate", message: "当前环境不能打开文件夹" };
      mkdirSync(target, { recursive: true });
      await revealDirectory(target);
      return { applied: true, runtimeEffect: "immediate" };
    },
  };

  const catalogEntryToPublic = (entry: McpCatalogEntryDef, custom: Readonly<Record<string, CustomMcpServerRecord>>): McpCatalogEntry => ({
    id: entry.id,
    label: entry.label,
    description: entry.description,
    category: entry.category,
    transport: "stdio",
    packageName: entry.packageName,
    ...(entry.requirement === undefined ? {} : { requirement: entry.requirement }),
    fields: entry.fields.map(field => ({
      key: field.key,
      label: field.label,
      ...(field.placeholder === undefined ? {} : { placeholder: field.placeholder }),
      required: field.required,
      ...(field.secret === undefined ? {} : { secret: field.secret }),
      ...(field.defaultValue === undefined ? {} : { defaultValue: field.defaultValue }),
    })),
    installed: custom[entry.name] !== undefined,
  });

  const mcp: DshCapabilityAdapters["mcp"] = {
    async get() {
      const prefs = await readDshCapabilityPrefs(profileDirectory);
      const disabled = new Set(prefs.disabledMcp ?? []);
      const custom = prefs.customMcp ?? {};
      const available = new Set(resolveBuiltinMcpServers().map(server => server.name));
      const servers: McpServerRecord[] = BUILTIN_MCP_PACKAGES.filter(entry => available.has(entry.name)).map(entry => {
        const enabled = !disabled.has(entry.name);
        const lastProbe = lastProbes.get(entry.name);
        return {
          name: entry.name,
          description: entry.description,
          transport: "stdio",
          enabled,
          status: enabled ? "enabled" : "disabled",
          sourceLabel: "内置",
          scope: "user",
          ...(lastProbe === undefined ? {} : { lastProbe }),
        };
      });
      for (const record of Object.values(custom)) {
        const enabled = !disabled.has(record.name);
        const lastProbe = lastProbes.get(record.name);
        servers.push({
          name: record.name,
          description: record.description ?? "自定义 MCP 服务",
          transport: "stdio",
          enabled,
          status: enabled ? "enabled" : "disabled",
          sourceLabel: record.packageName !== undefined || record.entryPath !== undefined ? "目录" : "自定义",
          scope: "user",
          ...(lastProbe === undefined ? {} : { lastProbe }),
        });
      }
      // 无限画布 MCP（streamable-http）：画布服务运行时会写入 canvas-mcp.url。
      if (readCanvasMcpUrl(profileDirectory) !== undefined) {
        const enabled = !disabled.has(CANVAS_MCP_NAME);
        const lastProbe = lastProbes.get(CANVAS_MCP_NAME);
        servers.push({
          name: CANVAS_MCP_NAME,
          description: "无限画布 MCP 服务（在本对话中操作无限画布）",
          transport: "http",
          enabled,
          status: enabled ? "enabled" : "disabled",
          sourceLabel: "无限画布",
          scope: "user",
          ...(lastProbe === undefined ? {} : { lastProbe }),
        });
      }
      return {
        servers,
        catalog: MCP_CATALOG.map(entry => catalogEntryToPublic(entry, custom)),
        warnings: [],
        generatedAt: new Date().toISOString(),
      };
    },
    async install(input) {
      const definition = MCP_CATALOG.find(entry => entry.id === input.id);
      if (definition === undefined) {
        return { applied: false, runtimeEffect: "restart-process", message: `未找到 MCP 目录条目：${input.id}` };
      }
      const prefs = await readDshCapabilityPrefs(profileDirectory);
      if (prefs.customMcp?.[definition.name] !== undefined) {
        return { applied: false, runtimeEffect: "restart-process", message: `${definition.label} 已安装` };
      }
      const values = input.values ?? {};
      const env: Record<string, string> = {};
      const extraArgs: string[] = [];
      for (const field of definition.fields) {
        const raw = values[field.key];
        const value = (typeof raw === "string" ? raw : field.defaultValue ?? "").trim();
        if (field.required && value.length === 0) {
          return { applied: false, runtimeEffect: "restart-process", message: `请填写${field.label}` };
        }
        if (value.length > 4096 || value.includes("\0")) {
          return { applied: false, runtimeEffect: "restart-process", message: `${field.label} 的内容无效` };
        }
        if (value.length === 0) continue;
        if (field.target === "env" && field.envVar !== undefined) env[field.envVar] = value;
        else if (field.target === "arg") extraArgs.push(value);
        else if (field.target === "flag" && field.flag !== undefined) extraArgs.push(field.flag, value);
      }
      try {
        const installRoot = join(dshHomeDirectory(profileDirectory), "mcp-servers", definition.id);
        const installed = await installMcpPackage({ installRoot, packageName: definition.packageName });
        const record: CustomMcpServerRecord = {
          id: definition.id,
          name: definition.name,
          label: definition.label,
          command: nodeExecutable,
          args: [installed.entryPath, ...extraArgs],
          env,
          description: definition.description,
          packageName: definition.packageName,
          version: installed.version,
          entryPath: installed.entryPath,
          addedAt: new Date().toISOString(),
        };
        const disabled = new Set(prefs.disabledMcp ?? []);
        disabled.delete(definition.name);
        await writeDshCapabilityPrefs(profileDirectory, {
          ...prefs,
          customMcp: { ...(prefs.customMcp ?? {}), [definition.name]: record },
          disabledMcp: [...disabled],
        });
        return {
          applied: true,
          runtimeEffect: "restart-process",
          message: `已安装 MCP 服务 ${definition.label}，重新启动内置 Runtime 后加载`,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { applied: false, runtimeEffect: "restart-process", message: `MCP 安装失败：${message}` };
      }
    },
    async create(input) {
      const name = input.name.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/u.test(name)) {
        return { applied: false, runtimeEffect: "restart-process", message: "MCP 名称需为 2-64 位字母、数字、点、横线或下划线" };
      }
      const command = input.command.trim();
      if (command.length === 0) {
        return { applied: false, runtimeEffect: "restart-process", message: "请填写 MCP 启动命令" };
      }
      const prefs = await readDshCapabilityPrefs(profileDirectory);
      if (BUILTIN_MCP_PACKAGES.some(entry => entry.name === name) || prefs.customMcp?.[name] !== undefined) {
        return { applied: false, runtimeEffect: "restart-process", message: `MCP 服务已存在：${name}` };
      }
      const args = (input.args ?? []).map(arg => arg.trim()).filter(arg => arg.length > 0);
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(input.env ?? {})) {
        const trimmedKey = key.trim();
        if (/^[A-Za-z_][A-Za-z0-9_]*$/u.test(trimmedKey) && typeof value === "string") env[trimmedKey] = value;
      }
      const record: CustomMcpServerRecord = {
        id: `custom-${name}`,
        name,
        label: name,
        command,
        args,
        env,
        description: input.description?.trim() || "自定义 MCP 服务",
        addedAt: new Date().toISOString(),
      };
      try {
        const disabled = new Set(prefs.disabledMcp ?? []);
        disabled.delete(name);
        await writeDshCapabilityPrefs(profileDirectory, {
          ...prefs,
          customMcp: { ...(prefs.customMcp ?? {}), [name]: record },
          disabledMcp: [...disabled],
        });
        return {
          applied: true,
          runtimeEffect: "restart-process",
          message: `已创建 MCP 服务 ${name}，重新启动内置 Runtime 后加载`,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { applied: false, runtimeEffect: "restart-process", message: `创建 MCP 失败：${message}` };
      }
    },
    async setEnabled(input) {
      const prefs = await readDshCapabilityPrefs(profileDirectory);
      const canvasKnown = input.name === CANVAS_MCP_NAME && readCanvasMcpUrl(profileDirectory) !== undefined;
      const known = BUILTIN_MCP_PACKAGES.some(entry => entry.name === input.name)
        || prefs.customMcp?.[input.name] !== undefined
        || canvasKnown;
      if (!known) {
        return { applied: false, runtimeEffect: "new-session", message: `未找到 MCP 服务：${input.name}` };
      }
      const set = new Set(prefs.disabledMcp ?? []);
      if (input.enabled) set.delete(input.name);
      else set.add(input.name);
      await writeDshCapabilityPrefs(profileDirectory, { ...prefs, disabledMcp: [...set] });
      if (input.name === CANVAS_MCP_NAME) {
        return {
          applied: true,
          runtimeEffect: "immediate",
          message: input.enabled
            ? "已连接无限画布 MCP，本对话下一次发送消息时生效"
            : "已断开无限画布 MCP，本对话下一次发送消息时生效",
        };
      }
      return {
        applied: true,
        runtimeEffect: "restart-process",
        message: input.enabled ? `已启用 ${input.name}，重新启动内置 Runtime 后生效` : `已停用 ${input.name}，重新启动内置 Runtime 后生效`,
      };
    },
    async refresh() {
      return { applied: true, runtimeEffect: "restart-process", message: "内置 MCP 配置将在下次启动内置 Runtime 时刷新" };
    },
    async test(input) {
      const prefs = await readDshCapabilityPrefs(profileDirectory);
      let server: ResolvedMcpProcess | undefined;
      if (input.name === CANVAS_MCP_NAME) {
        const url = readCanvasMcpUrl(profileDirectory);
        if (url === undefined) {
          return { ok: false, latencyMs: 0, detail: "无限画布服务未运行" };
        }
        const result = await probeHttpMcp(url);
        lastProbes.set(input.name, {
          ok: result.ok,
          at: new Date().toISOString(),
          detail: result.detail,
          ...(result.toolCount === undefined ? {} : { toolCount: result.toolCount }),
        });
        return result;
      }
      const builtin = resolveBuiltinMcpServers().find(entry => entry.name === input.name);
      if (builtin !== undefined) {
        server = { name: builtin.name, command: nodeExecutable, args: [builtin.script], env: builtin.env };
      } else {
        const custom = prefs.customMcp?.[input.name];
        if (custom !== undefined) server = resolveCustomMcpProcess(custom);
      }
      if (server === undefined) {
        return { ok: false, latencyMs: 0, detail: `未找到 MCP 服务：${input.name}` };
      }
      const result = await probeMcp(server);
      lastProbes.set(input.name, {
        ok: result.ok,
        at: new Date().toISOString(),
        detail: result.detail,
        ...(result.toolCount === undefined ? {} : { toolCount: result.toolCount }),
      });
      return result;
    },
    async logs(input) {
      const probe = lastProbes.get(input.name);
      return {
        name: input.name,
        lines: [
          "MCP 服务由内置 dsh Runtime 托管；目录安装的服务器通过 Node 直接启动（不依赖 npx）。",
          ...(probe === undefined ? ["尚未进行连通性探测。"] : [`最近探测：${probe.ok ? "成功" : "失败"} · ${probe.detail}`]),
        ],
        generatedAt: new Date().toISOString(),
      };
    },
  };

  return { extensibility, mcp };
}