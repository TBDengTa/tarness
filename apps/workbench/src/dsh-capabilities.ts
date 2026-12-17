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
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ConfigWriteResult,
  ExtensibilityReadModel,
  McpLastProbe,
  McpLogsReadModel,
  McpReadModel,
  McpServerRecord,
  McpTestResult,
  SkillRecord,
} from "@tarness/client-contract";

export interface DshCapabilityPrefs {
  readonly disabledSkills?: ReadonlyArray<string>;
  readonly disabledMcp?: ReadonlyArray<string>;
  readonly [key: string]: unknown;
}

export const BUILTIN_MCP_PACKAGES: ReadonlyArray<{ readonly name: string; readonly packageName: string; readonly description: string }> = [
  { name: "tarness", packageName: "@tarness/dsh-mcp-server-tarness", description: "内置技能与工作区协作工具" },
  { name: "tarness-database", packageName: "@tarness/dsh-mcp-server-database", description: "数据库结构检查、查询与调优工具" },
  { name: "tarness-api", packageName: "@tarness/dsh-mcp-server-api", description: "接口定义解析与 HTTP 调试工具" },
  { name: "tarness-design", packageName: "@tarness/dsh-mcp-server-design", description: "设计系统、配色与界面审查工具" },
];

export function dshHomeDirectory(profileDirectory: string): string {
  return join(profileDirectory, "dsh-home");
}

export function dshCapabilityPrefsPath(profileDirectory: string): string {
  return join(dshHomeDirectory(profileDirectory), "tarness-capabilities.json");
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
  await writeFile(temp, `${JSON.stringify(prefs, null, 2)}\n`, "utf8");
  await rename(temp, path);
}

interface ResolvedBuiltinMcp {
  readonly name: string;
  readonly script: string;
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

export interface DshCapabilityAdapterOptions {
  readonly profileDirectory: string;
  readonly getCwd: () => string | undefined;
  readonly nodeExecutable: string;
  readonly revealDirectory?: (directory: string) => Promise<void>;
}

export interface DshCapabilityAdapters {
  readonly extensibility: {
    get(): Promise<ExtensibilityReadModel>;
    setEnabled(input: { readonly name: string; readonly enabled: boolean; readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
    setSkillEnabled(input: { readonly name: string; readonly enabled: boolean; readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
    revealSkill(input: { readonly name: string; readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
    revealSkillRoot(input?: { readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
  };
  readonly mcp: {
    get(): Promise<McpReadModel>;
    setEnabled(input: { readonly name: string; readonly enabled: boolean; readonly scope?: "user" | "project" }): Promise<ConfigWriteResult>;
    refresh(input?: { readonly name?: string }): Promise<ConfigWriteResult>;
    test(input: { readonly name: string; readonly scope?: "user" | "project" }): Promise<McpTestResult>;
    logs(input: { readonly name: string }): Promise<McpLogsReadModel>;
  };
}

export function createDshCapabilityAdapters(options: DshCapabilityAdapterOptions): DshCapabilityAdapters {
  const { profileDirectory, getCwd, nodeExecutable, revealDirectory } = options;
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

  const probeMcp = (server: ResolvedBuiltinMcp): Promise<McpTestResult> => new Promise(resolve => {
    const startedAt = Date.now();
    const child = spawn(nodeExecutable, [server.script], {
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
      resolve({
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

  const extensibility: DshCapabilityAdapters["extensibility"] = {
    async get() {
      const skills = await listSkills();
      return {
        skills,
        managedSkills: [],
        plugins: [],
        warnings: [],
        generatedAt: new Date().toISOString(),
      };
    },
    async setEnabled() {
      return { applied: true, runtimeEffect: "new-session", message: "内置 dsh Runtime 不加载旧版 OMP 插件" };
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

  const mcp: DshCapabilityAdapters["mcp"] = {
    async get() {
      const disabled = await disabledMcp();
      const available = new Set(resolveBuiltinMcpServers().map(server => server.name));
      const servers: McpServerRecord[] = BUILTIN_MCP_PACKAGES.filter(entry => available.has(entry.name)).map(entry => {
        const enabled = !disabled.has(entry.name);
        const lastProbe = lastProbes.get(entry.name);
        return {
          name: entry.name,
          transport: "stdio",
          enabled,
          status: enabled ? "enabled" : "disabled",
          sourceLabel: "内置",
          scope: "user",
          ...(lastProbe === undefined ? {} : { lastProbe }),
        };
      });
      return { servers, warnings: [], generatedAt: new Date().toISOString() };
    },
    async setEnabled(input) {
      if (!BUILTIN_MCP_PACKAGES.some(entry => entry.name === input.name)) {
        return { applied: false, runtimeEffect: "new-session", message: `未找到 MCP 服务：${input.name}` };
      }
      const prefs = await readDshCapabilityPrefs(profileDirectory);
      const set = new Set(prefs.disabledMcp ?? []);
      if (input.enabled) set.delete(input.name);
      else set.add(input.name);
      await writeDshCapabilityPrefs(profileDirectory, { ...prefs, disabledMcp: [...set] });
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
      const server = resolveBuiltinMcpServers().find(entry => entry.name === input.name);
      if (server === undefined) {
        return { ok: false, latencyMs: 0, detail: `未找到内置 MCP 服务：${input.name}` };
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
          "内置 dsh MCP 服务由内置 Runtime 托管。",
          ...(probe === undefined ? ["尚未进行连通性探测。"] : [`最近探测：${probe.ok ? "成功" : "失败"} · ${probe.detail}`]),
        ],
        generatedAt: new Date().toISOString(),
      };
    },
  };

  return { extensibility, mcp };
}