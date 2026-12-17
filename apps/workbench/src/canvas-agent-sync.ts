/**
 * 画布 Agent 配置同步：OMP 是唯一配置源，画布页面只展示和切换同一份配置。
 *
 * 主进程通过 `@tarness/host-client-api` 的 OMP 适配器读取工作台正在使用的
 * MCP、插件/技能和子代理定义，生成不含路径与密钥的 DTO 给画布原生面板；
 * 启停操作直接写回 OMP 原生配置文件，新会话生效。
 */

import { createOmpAgentDefinitionsService } from '@tarness/host-client-api/agent-definitions'
import { createOmpExtensibilityService } from '@tarness/host-client-api/extensibility'
import { createOmpMcpService } from '@tarness/host-client-api/mcp'

export interface CanvasAgentMcpEntry {
  readonly name: string
  readonly transport: string
  readonly enabled: boolean
  readonly status: string
  readonly sourceLabel: string
  readonly scope: string
  readonly instructions?: boolean
}

export interface CanvasAgentSkillEntry {
  readonly name: string
  readonly desc: string
  readonly scope: string
  readonly sourceLabel?: string
  readonly enabled: boolean
  readonly toggleable: boolean
}

export interface CanvasAgentPluginEntry {
  readonly name: string
  readonly version: string
  readonly srcLabel: string
  readonly enabled: boolean
  readonly status: string
  readonly tools: number
}

export interface CanvasAgentDefinitionEntry {
  readonly name: string
  readonly description: string
  readonly sourceLabel: string
  readonly disabled: boolean
  readonly model?: readonly string[]
}

export interface CanvasAgentSnapshot {
  readonly generatedAt: string
  readonly mcp: readonly CanvasAgentMcpEntry[]
  readonly skills: readonly CanvasAgentSkillEntry[]
  readonly plugins: readonly CanvasAgentPluginEntry[]
  readonly agents: readonly CanvasAgentDefinitionEntry[]
  readonly warnings: readonly string[]
  readonly unavailableReason?: string
}

export interface CanvasAgentSyncOptions {
  readonly home: string
  readonly getCwd?: () => string | undefined
  readonly now?: () => string
}

export type CanvasAgentMutation =
  | { readonly kind: 'mcp'; readonly name: string; readonly enabled: boolean; readonly scope?: 'user' | 'project' }
  | { readonly kind: 'plugin'; readonly name: string; readonly enabled: boolean; readonly scope?: 'user' | 'project' }
  | { readonly kind: 'skill'; readonly name: string; readonly enabled: boolean; readonly scope?: 'user' | 'project' }
  | { readonly kind: 'agent'; readonly name: string; readonly enabled: boolean }

export interface CanvasAgentMutationResult {
  readonly applied: boolean
  readonly message: string
  readonly snapshot: CanvasAgentSnapshot
}

type RawRecord = Record<string, unknown>

const asRecord = (value: unknown): RawRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RawRecord : {}

const asString = (value: unknown, fallback = ''): string => typeof value === 'string' ? value : fallback
const asBoolean = (value: unknown): boolean => value === true
const asNumber = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && typeof (error as RawRecord).message === 'string') {
    return (error as RawRecord).message as string
  }
  return String(error)
}

export class CanvasAgentSyncService {
  readonly #options: CanvasAgentSyncOptions
  readonly #mcp
  readonly #extensibility
  readonly #agents

  constructor(options: CanvasAgentSyncOptions) {
    this.#options = options
    const shared = {
      home: options.home,
      getCwd: () => this.#options.getCwd?.() ?? options.home,
      ...(options.now === undefined ? {} : { now: options.now }),
    }
    this.#mcp = createOmpMcpService(shared)
    this.#extensibility = createOmpExtensibilityService(shared)
    this.#agents = createOmpAgentDefinitionsService(shared)
  }

  async snapshot(): Promise<CanvasAgentSnapshot> {
    const generatedAt = this.#options.now?.() ?? new Date().toISOString()
    const [mcpResult, extResult, agentResult] = await Promise.allSettled([
      this.#mcp.get(),
      this.#extensibility.get(),
      this.#agents.get(),
    ])
    const warnings: string[] = []
    const unavailable: string[] = []

    const mcpRaw = mcpResult.status === 'fulfilled' ? asRecord(mcpResult.value) : undefined
    if (mcpResult.status === 'rejected') unavailable.push(`MCP: ${messageOf(mcpResult.reason)}`)
    for (const warning of strings(mcpRaw?.warnings)) warnings.push(warning)

    const extRaw = extResult.status === 'fulfilled' ? asRecord(extResult.value) : undefined
    if (extResult.status === 'rejected') unavailable.push(`技能与插件: ${messageOf(extResult.reason)}`)
    if (typeof extRaw?.unavailableReason === 'string') unavailable.push(extRaw.unavailableReason)
    for (const warning of strings(extRaw?.warnings)) warnings.push(warning)

    const agentRaw = agentResult.status === 'fulfilled' ? asRecord(agentResult.value) : undefined
    if (agentResult.status === 'rejected') unavailable.push(`子代理: ${messageOf(agentResult.reason)}`)
    for (const warning of strings(agentRaw?.warnings)) warnings.push(warning)

    const mcp = (Array.isArray(mcpRaw?.servers) ? mcpRaw.servers : []).map((entry) => {
      const server = asRecord(entry)
      return {
        name: asString(server.name),
        transport: asString(server.transport, 'http'),
        enabled: asBoolean(server.enabled),
        status: asString(server.status, 'enabled'),
        sourceLabel: asString(server.sourceLabel),
        scope: asString(server.scope, 'user'),
        ...(server.instructions === undefined ? {} : { instructions: asBoolean(server.instructions) }),
      }
    }).filter(entry => entry.name.length > 0)

    const skills = (Array.isArray(extRaw?.skills) ? extRaw.skills : []).map((entry) => {
      const skill = asRecord(entry)
      const scope = asString(skill.scope, 'global')
      return {
        name: asString(skill.name),
        desc: asString(skill.desc),
        scope,
        ...(typeof skill.sourceLabel === 'string' ? { sourceLabel: skill.sourceLabel } : {}),
        enabled: asBoolean(skill.enabled),
        toggleable: scope !== 'builtin',
      }
    }).filter(entry => entry.name.length > 0)

    const plugins = (Array.isArray(extRaw?.plugins) ? extRaw.plugins : []).map((entry) => {
      const plugin = asRecord(entry)
      return {
        name: asString(plugin.name),
        version: asString(plugin.version, '0.0.0'),
        srcLabel: asString(plugin.srcLabel),
        enabled: asBoolean(plugin.enabled),
        status: asString(plugin.status, 'configured'),
        tools: asNumber(plugin.tools),
      }
    }).filter(entry => entry.name.length > 0)

    const agents = (Array.isArray(agentRaw?.agents) ? agentRaw.agents : []).map((entry) => {
      const agent = asRecord(entry)
      const model = strings(agent.model)
      return {
        name: asString(agent.name),
        description: asString(agent.description),
        sourceLabel: asString(agent.sourceLabel),
        disabled: asBoolean(agent.disabled),
        ...(model.length === 0 ? {} : { model }),
      }
    }).filter(entry => entry.name.length > 0)

    return {
      generatedAt,
      mcp,
      skills,
      plugins,
      agents,
      warnings: [...new Set(warnings)].slice(0, 24),
      ...(unavailable.length === 0 ? {} : { unavailableReason: unavailable.join('；') }),
    }
  }

  async mutate(input: CanvasAgentMutation): Promise<CanvasAgentMutationResult> {
    let result: unknown
    if (input.kind === 'mcp') {
      result = await this.#mcp.setEnabled({
        name: input.name,
        enabled: input.enabled,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
      })
    } else if (input.kind === 'plugin') {
      result = await this.#extensibility.setEnabled({
        name: input.name,
        enabled: input.enabled,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
      })
    } else if (input.kind === 'skill') {
      result = await this.#extensibility.setSkillEnabled({
        name: input.name,
        enabled: input.enabled,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
      })
    } else {
      result = await this.#agents.configure({
        name: input.name,
        disabled: !input.enabled,
      })
    }
    const receipt = asRecord(result)
    return {
      applied: asBoolean(receipt.applied),
      message: asString(receipt.message),
      snapshot: await this.snapshot(),
    }
  }

  async revealSkillsRoot(scope: 'user' | 'project' = 'user'): Promise<void> {
    await this.#extensibility.revealSkillRoot({ scope })
  }
}