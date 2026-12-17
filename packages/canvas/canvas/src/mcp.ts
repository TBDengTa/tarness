/**
 * 把无限画布的 MCP 端点登记进 Agent 侧 `mcp.json`。
 *
 * Tarness 的 MCP 发现走 OMP 原生布局：`<home>/<configDir>/agent/mcp.json`
 * （或 profile 作用域 `<home>/<configDir>/profiles/<name>/agent/mcp.json`）。
 * 画布服务端口每次启动都可能变化，因此这里只改写自己那一条，
 * 其余服务器配置与未知字段原样保留，写入走「临时文件 + rename」。
 *
 * Tarness 托管条目名为 `tarness-canvas`，旧版 `infinite-canvas` 回环端点会在
 * 首次登记时迁移清理，避免 OMP 里出现两条重复的画布 MCP。
 *
 * @module
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 画布在 `mcp.json` 中的托管服务器名，同时是工具名前缀。 */
export const CANVAS_MCP_SERVER_NAME = 'tarness-canvas'

/** 旧版 Tarness 写入的画布服务器名；只清理指向本机回环 `/mcp` 的条目。 */
export const LEGACY_CANVAS_MCP_SERVER_NAME = 'infinite-canvas'

/** 画布 MCP 使用说明，跟随受管条目写入，OMP 开启 instructions 后可发现。 */
export const CANVAS_MCP_INSTRUCTIONS =
  'Tarness 无限画布（infinite-canvas）MCP：可读取/创建/编辑画布项目、节点与连线并运行生成。' +
  '用户提到“画布”“无限画布”“@画布”或要求画面/分镜/素材排版时，优先调用 tarness-canvas 的工具；' +
  '只读查询后再修改，删除或覆盖前先确认目标项目，生成结果要回报项目名与节点。'

export interface CanvasAgentDirOptions {
  readonly home: string
  /** 默认取 `process.env`，测试可注入。 */
  readonly env?: Readonly<Record<string, string | undefined>>
}

/**
 * 解析 Agent 配置目录，规则与 `@tarness/host-client-api` 的 OMP 发现层一致：
 * `PI_CONFIG_DIR` 覆盖目录名（默认 `.omp`），`OMP_PROFILE` 优先于 `PI_PROFILE`。
 */
export function canvasAgentDir(options: CanvasAgentDirOptions): string {
  const env = options.env ?? process.env
  const configDirName = env.PI_CONFIG_DIR ?? '.omp'
  const root = join(options.home, configDirName)
  const profile = (env.OMP_PROFILE ?? env.PI_PROFILE)?.trim().toLowerCase()
  const scoped = profile !== undefined && profile !== '' && profile !== 'default'
  return scoped ? join(root, 'profiles', profile, 'agent') : join(root, 'agent')
}

export interface RegisterCanvasMcpInput extends CanvasAgentDirOptions {
  /** 服务基地址，形如 `http://127.0.0.1:17371`。 */
  readonly url: string
}

async function readMcpDocument(file: string): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(file, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // 文件不存在或不是合法 JSON：本次重建，不影响其他位置。
  }
  return {}
}

async function writeMcpDocument(directory: string, file: string, document: Record<string, unknown>): Promise<void> {
  await mkdir(directory, { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  await rename(temporary, file)
}

function isLoopbackCanvasUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    const parsed = new URL(value)
    const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1'
    return loopback && parsed.pathname.replace(/\/+$/, '').endsWith('/mcp')
  } catch {
    return false
  }
}

/** 把画布 MCP 端点写入 `mcp.json`，返回写入的文件路径。 */
export async function registerCanvasMcpServer(input: RegisterCanvasMcpInput): Promise<string> {
  const directory = canvasAgentDir(input)
  const file = join(directory, 'mcp.json')
  const document = await readMcpDocument(file)
  const servers: Record<string, unknown> = typeof document.mcpServers === 'object' && document.mcpServers !== null
    ? { ...(document.mcpServers as Record<string, unknown>) }
    : {}
  const legacy = servers[LEGACY_CANVAS_MCP_SERVER_NAME] as Record<string, unknown> | undefined
  if (legacy !== undefined && isLoopbackCanvasUrl(legacy.url)) {
    delete servers[LEGACY_CANVAS_MCP_SERVER_NAME]
  }
  const disabled = Array.isArray(document.disabledServers)
    ? (document.disabledServers as unknown[]).filter(name => name !== CANVAS_MCP_SERVER_NAME && name !== LEGACY_CANVAS_MCP_SERVER_NAME)
    : undefined
  servers[CANVAS_MCP_SERVER_NAME] = {
    type: 'http',
    url: `${input.url.replace(/\/+$/, '')}/mcp`,
    instructions: true,
    managedBy: 'tarness',
  }
  document.mcpServers = servers
  if (disabled !== undefined) document.disabledServers = disabled
  await writeMcpDocument(directory, file, document)
  return file
}

/**
 * 移除 Tarness 托管画布条目，保留用户其他 MCP 配置；画布停止时调用。
 * 返回被移除条目的配置文件路径；文件不存在时返回 undefined。
 */
export async function unregisterCanvasMcpServer(input: CanvasAgentDirOptions): Promise<string | undefined> {
  const directory = canvasAgentDir(input)
  const file = join(directory, 'mcp.json')
  let document: Record<string, unknown> | undefined
  try {
    const raw = await readFile(file, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    document = parsed as Record<string, unknown>
  } catch {
    return undefined
  }
  const rawServers = document.mcpServers
  if (typeof rawServers !== 'object' || rawServers === null) return undefined
  const servers = { ...(rawServers as Record<string, unknown>) }
  let changed = false
  const managed = servers[CANVAS_MCP_SERVER_NAME] as Record<string, unknown> | undefined
  if (managed !== undefined && (managed.managedBy === 'tarness' || isLoopbackCanvasUrl(managed.url))) {
    delete servers[CANVAS_MCP_SERVER_NAME]
    changed = true
  }
  const legacy = servers[LEGACY_CANVAS_MCP_SERVER_NAME] as Record<string, unknown> | undefined
  if (legacy !== undefined && isLoopbackCanvasUrl(legacy.url)) {
    delete servers[LEGACY_CANVAS_MCP_SERVER_NAME]
    changed = true
  }
  if (!changed) return undefined
  document.mcpServers = servers
  await writeMcpDocument(directory, file, document)
  return file
}