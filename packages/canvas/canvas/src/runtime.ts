/**
 * 无限画布桌面运行时的生命周期管理。
 *
 * Tarness 只交付 PC（Electron）形态：主进程把 `@basketikun/infinite-canvas` 的本地服务
 * 作为子进程拉起，画布页面只在应用窗口内呈现，不对外暴露 Web 站点，也不构建 Web 版。
 *
 * 该模块刻意不 import `electron`：调用方注入 `execPath` / `env` / `fetch`，
 * 因而可以在纯 Node 下做冒烟测试（`node --experimental-strip-types` 或 tsx）。
 *
 * 就绪判定以服务实际监听为准，而不是以子进程是否存活为准：上游 `serve` 会先打印
 * 「打开地址」，随后才挂载画布路由。
 *
 * @module
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { CanvasChannel } from './model-sync.ts'

export const CANVAS_CLIENT_ID = 'tarness-desktop'

export interface SyncCanvasChannelsOptions {
  readonly fetch?: typeof fetch
  readonly clientId?: string
}

/**
 * 把渠道配置写入本地画布服务。上游会把空 apiKey 当成“保留旧密钥”，
 * 因此每次都是整份替换；调用方必须传完整渠道列表。
 */
export async function syncCanvasChannels(
  baseUrl: string,
  channels: readonly CanvasChannel[],
  options: SyncCanvasChannelsOptions = {},
): Promise<void> {
  const fetchImpl = options.fetch ?? fetch
  const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/channels`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channels, clientId: options.clientId ?? CANVAS_CLIENT_ID }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`canvas channels sync failed (${response.status})${detail ? `: ${detail.slice(0, 240)}` : ''}`)
  }
  await response.body?.cancel().catch(() => undefined)
}

/** 画布运行时的对外状态。 */
export type CanvasState = 'stopped' | 'starting' | 'running' | 'failed'

/** 画布运行时状态快照，供 IPC / 菜单栏读取。 */
export interface CanvasStatus {
  readonly state: CanvasState
  /** 仅 `running` 时存在，形如 `http://127.0.0.1:17371`。 */
  readonly url?: string
  readonly port?: number
  readonly pid?: number
  /** 最近一次失败原因；成功启动后清空。 */
  readonly error?: string
}

/** 画布打开方式，与上游 `?mode=` 取值一致。 */
export type CanvasOpenMode = 'new' | 'recent' | 'choose'

/** MCP 服务器配置，字段与 `@tarness/dsh-mcp-client` 的 Streamable HTTP 配置对齐。 */
export interface CanvasMcpServerConfig {
  readonly transport: 'streamable-http'
  readonly serverName: 'infinite-canvas'
  readonly url: string
}

export interface CanvasRuntimeOptions {
  /** 服务数据目录（画布工程、素材、插件选择都落在这里）。 */
  readonly dataDir: string
  /** 固定端口；省略或传 0 时自动挑选空闲端口。 */
  readonly port?: number
  readonly host?: string
  /** 覆盖 CLI 入口（测试用）；省略时从 `@basketikun/infinite-canvas` 解析。 */
  readonly entry?: string
  /** 覆盖子进程可执行文件；Electron 下传 `process.execPath` 并配合 `ELECTRON_RUN_AS_NODE=1`。 */
  readonly execPath?: string | undefined
  /** 追加到子进程的环境变量。 */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** 跳过第三方插件启动，数据与启用选择保留。 */
  readonly skipPlugins?: boolean
  readonly startupTimeoutMs?: number
  readonly fetch?: typeof fetch
  /** 子进程输出回调，默认丢弃；桌面端接到日志文件。 */
  readonly log?: (line: string, stream: 'stdout' | 'stderr') => void
}

const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_STARTUP_TIMEOUT_MS = 60_000
const POLL_INTERVAL_MS = 250
const URL_PATTERN = /(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)/

/**
 * 解析无限画布 CLI 入口。上游包把整条 CLI 打成单文件 `dist/index.js`，
 * 因此这里只需要 package.json 的位置。
 */
export function resolveCanvasEntry(options: Pick<CanvasRuntimeOptions, 'entry'> = {}): string {
  if (options.entry !== undefined) return options.entry
  const require = createRequire(import.meta.url)
  return join(dirname(require.resolve('@basketikun/infinite-canvas/package.json')), 'dist', 'index.js')
}

/** 让操作系统分配一个当前空闲的本地端口，避免与用户已开的画布实例抢端口。 */
export async function allocatePort(host: string = DEFAULT_HOST): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, host, () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('canvas: 无法分配本地端口'))))
    })
  })
}

/** 画布页面的完整地址；默认新建画布，与上游 `open-canvas` 技能一致。 */
export function canvasPageUrl(baseUrl: string, mode: CanvasOpenMode = 'new'): string {
  return `${baseUrl.replace(/\/+$/, '')}/canvas?mode=${mode}`
}

export class CanvasRuntime {
  readonly #options: CanvasRuntimeOptions
  readonly #host: string
  #child: ChildProcess | undefined
  #url: string | undefined
  #port: number | undefined
  #state: CanvasState = 'stopped'
  #error: string | undefined
  #starting: Promise<string> | undefined
  #stopping: Promise<void> | undefined

  constructor(options: CanvasRuntimeOptions) {
    this.#options = options
    this.#host = options.host ?? DEFAULT_HOST
  }

  get state(): CanvasState {
    return this.#state
  }

  get url(): string | undefined {
    return this.#url
  }

  status(): CanvasStatus {
    return {
      state: this.#state,
      ...(this.#url === undefined ? {} : { url: this.#url }),
      ...(this.#port === undefined ? {} : { port: this.#port }),
      ...(this.#child?.pid === undefined ? {} : { pid: this.#child.pid }),
      ...(this.#error === undefined ? {} : { error: this.#error }),
    }
  }

  /** MCP 配置：服务跑起来后，Agent 通过同一个端口的 `/mcp` 操作当前画布。 */
  mcpServerConfig(): CanvasMcpServerConfig | undefined {
    if (this.#url === undefined) return undefined
    return { transport: 'streamable-http', serverName: 'infinite-canvas', url: `${this.#url}/mcp` }
  }

  /** 启动服务；并发调用共享同一次启动。 */
  async start(): Promise<string> {
    if (this.#state === 'running' && this.#url !== undefined) return this.#url
    if (this.#starting !== undefined) return await this.#starting
    if (this.#stopping !== undefined) await this.#stopping
    this.#starting = this.#launch().finally(() => { this.#starting = undefined })
    return await this.#starting
  }

  async #launch(): Promise<string> {
    this.#state = 'starting'
    this.#error = undefined
    const entry = resolveCanvasEntry(this.#options)
    const port = this.#options.port !== undefined && this.#options.port > 0
      ? this.#options.port
      : await allocatePort(this.#host)
    await mkdir(this.#options.dataDir, { recursive: true })
    const execPath = this.#options.execPath ?? process.execPath
    const args = [entry, 'serve', '--data-dir', this.#options.dataDir, '--port', String(port)]
    if (this.#options.skipPlugins === true) args.push('--skip-plugins')
    const child = spawn(execPath, args, {
      env: {
        ...process.env,
        ...this.#options.env,
        // Electron 二进制以 Node 身份运行 CLI。
        ELECTRON_RUN_AS_NODE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.#child = child
    this.#port = port
    let reportedUrl: string | undefined
    const collect = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '') continue
        this.#options.log?.(line, stream)
        if (reportedUrl === undefined) {
          const match = URL_PATTERN.exec(line)
          if (match !== null) reportedUrl = match[1]
        }
      }
    }
    child.stdout?.on('data', collect('stdout'))
    child.stderr?.on('data', collect('stderr'))
    child.once('exit', (code, signal) => {
      const wasRunning = this.#state === 'running' || this.#state === 'starting'
      this.#child = undefined
      this.#url = undefined
      this.#port = undefined
      if (this.#stopping !== undefined) return
      if (wasRunning) {
        this.#state = 'failed'
        this.#error = `canvas service exited (code=${String(code)} signal=${String(signal)})`
      }
    })
    const candidate = `http://${this.#host}:${port}`
    let url: string
    try {
      url = await this.#awaitReady(candidate, child, () => reportedUrl)
    } catch (error) {
      this.#state = 'failed'
      this.#error = error instanceof Error ? error.message : String(error)
      await this.stop()
      this.#state = 'failed'
      this.#error = error instanceof Error ? error.message : String(error)
      throw error
    }
    this.#url = url
    this.#state = 'running'
    return url
  }

  async #awaitReady(
    candidate: string,
    child: ChildProcess,
    reported: () => string | undefined,
  ): Promise<string> {
    const timeout = this.#options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
    const deadline = Date.now() + timeout
    const fetchImpl = this.#options.fetch ?? fetch
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`canvas service exited before ready (code=${child.exitCode})`)
      const target = reported() ?? candidate
      try {
        const response = await fetchImpl(`${target}/`, { signal: AbortSignal.timeout(2_000) })
        if (response.ok) {
          await response.body?.cancel()
          return target
        }
        await response.body?.cancel()
      } catch {
        // 服务还没监听好，继续等。
      }
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
    }
    throw new Error(`canvas service did not become ready within ${timeout}ms`)
  }

  /** 把 Tarness 的模型配置写入当前画布服务（服务必须已就绪）。 */
  async syncChannels(channels: readonly CanvasChannel[]): Promise<void> {
    if (this.#url === undefined) throw new Error('canvas service is not running')
    await syncCanvasChannels(this.#url, channels, {
      ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }),
    })
  }

  /** 停止服务；重复调用安全。 */
  async stop(): Promise<void> {
    if (this.#stopping !== undefined) return await this.#stopping
    const child = this.#child
    if (child === undefined) {
      if (this.#state !== 'failed') this.#state = 'stopped'
      return
    }
    this.#stopping = (async () => {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL') } catch { /* 已经退出 */ }
          resolve()
        }, 5_000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
        try { child.kill() } catch { clearTimeout(timer); resolve() }
      })
      this.#child = undefined
      this.#url = undefined
      this.#port = undefined
      if (this.#state !== 'failed') this.#state = 'stopped'
      this.#stopping = undefined
    })()
    return await this.#stopping
  }
}
