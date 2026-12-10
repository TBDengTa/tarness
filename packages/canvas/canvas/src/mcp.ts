/**
 * 把无限画布的 MCP 端点登记进 Agent 侧 `mcp.json`。
 *
 * Tarness 的 MCP 发现走 OMP 原生布局：`<home>/<configDir>/agent/mcp.json`
 * （或 profile 作用域 `<home>/<configDir>/profiles/<name>/agent/mcp.json`）。
 * 画布服务端口每次启动都可能变化，因此这里只改写自己那一条，
 * 其余服务器配置与未知字段原样保留，写入走「临时文件 + rename」。
 *
 * @module
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 画布在 `mcp.json` 中的服务器名，同时是工具名前缀。 */
export const CANVAS_MCP_SERVER_NAME = 'infinite-canvas'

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

/** 把画布 MCP 端点写入 `mcp.json`，返回写入的文件路径。 */
export async function registerCanvasMcpServer(input: RegisterCanvasMcpInput): Promise<string> {
  const directory = canvasAgentDir(input)
  const file = join(directory, 'mcp.json')
  let document: Record<string, unknown> = {}
  try {
    const raw = await readFile(file, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      document = parsed as Record<string, unknown>
    }
  } catch {
    // 文件不存在或不是合法 JSON：本次重建，不影响其他位置。
  }
  const servers: Record<string, unknown> = typeof document.mcpServers === 'object' && document.mcpServers !== null
    ? { ...(document.mcpServers as Record<string, unknown>) }
    : {}
  servers[CANVAS_MCP_SERVER_NAME] = { type: 'http', url: `${input.url.replace(/\/+$/, '')}/mcp` }
  document.mcpServers = servers
  await mkdir(directory, { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  await rename(temporary, file)
  return file
}
