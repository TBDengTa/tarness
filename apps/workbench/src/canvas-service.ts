/**
 * 无限画布的桌面宿主（Electron Main）。
 *
 * Tarness 只交付 PC 形态：`@tarness/canvas` 作为本地子进程常驻 127.0.0.1，
 * 页面嵌在主窗口的 `WebContentsView` 里，不再创建独立 BrowserWindow。
 * 模型配置从 Tarness 统一读取并写入画布 `/api/channels`；主题、品牌与
 * 文件夹选择由画布 preload 注入的集成脚本统一接管。
 */

import { BrowserWindow, dialog, shell, WebContentsView, type WebContents } from 'electron'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

import type { ModelConfigReadModel } from '@tarness/client-contract'
import {
  CanvasRuntime,
  canvasPageUrl,
  mapModelConfigToCanvasChannels,
  registerCanvasMcpServer,
  unregisterCanvasMcpServer,
} from '@tarness/canvas'
import { CanvasAgentSyncService, type CanvasAgentMutation, type CanvasAgentMutationResult, type CanvasAgentSnapshot } from './canvas-agent-sync.js'
import { CanvasAgentChatAdapter } from './canvas-agent-chat.js'

import { CanvasWindowBinding, type CanvasEmbedView, type CanvasEmbedWindow } from './canvas-service-core.js'
import {
  CANVAS_INTERNAL_IPC_CHANNELS,
  CANVAS_IPC_CHANNELS,
  type CanvasAgentChatState,
  type CanvasAgentCommandResult,
  type CanvasAttachPayload,
  type CanvasBootstrap,
  type CanvasBounds,
  type CanvasModelSyncStatus,
  type CanvasPickDirectoryRequest,
  type CanvasPickDirectoryResult,
  type CanvasPickedFile,
  type CanvasPickFilesRequest,
  type CanvasPickFilesResult,
  type CanvasProjectSummary,
  type CanvasThemePayload,
  type CanvasWindowOpenMode,
  type CanvasWindowStatus,
} from './canvas-service-shared.js'
import { registerCanvasIpc, type CanvasIpcSender } from './canvas-service-ipc.js'
import {
  isDirectoryPath,
  mimeTypeForPath,
  normalizePickedPath,
  parseAcceptToFilters,
  pickedPathName,
  resolvePickerDefaultPath,
} from './canvas-picker.js'

export { registerCanvasIpc }
export type { CanvasIpcSender }

export interface CanvasModelsSource {
  get(): ModelConfigReadModel | Promise<ModelConfigReadModel>
}

export interface CanvasDesktopServiceOptions {
  /** 画布数据目录（画布工程、素材、插件选择）。 */
  readonly dataDir: string
  /** 用户主目录，用于登记 Agent 侧 MCP 配置与选择器默认目录回退。 */
  readonly home: string
  /** 画布 WebContentsView 专用 preload（`dist/canvas-preload.cjs`）。 */
  readonly preloadPath: string
  /** Tarness 模型配置来源（只读）。 */
  readonly models?: CanvasModelsSource
  /** 模型配置文件所在目录，用于监听配置变化自动同步。 */
  readonly agentDir?: string
  /** 当前打开的 Tarness 项目/工作区目录，作为文件夹选择器默认目录。 */
  readonly getWorkspaceDirectory?: () => string | undefined
  readonly log?: (line: string) => void
  /** 覆盖服务进程可执行文件；默认当前 Electron 二进制（`ELECTRON_RUN_AS_NODE`）。 */
  readonly execPath?: string
  readonly language?: () => string
  /**
   * 解析浮动子窗口的宿主窗口。独立画布窗口的 DOM 由主窗口 React 树 portal 渲染，
   * 其 IPC 的 sender 仍是主窗口 webContents，因此渲染层在挂载时带上 `windowKey`（即 dockHost）。
   */
  readonly windowForKey?: (key: string) => BrowserWindow | undefined
}

const isZh = (locale: string | undefined): boolean => (locale ?? '').toLowerCase().startsWith('zh')

const DIRECTORY_FILE_LIMIT = 500
const DIRECTORY_BYTES_LIMIT = 512 * 1024 * 1024
const SINGLE_FILE_BYTES_LIMIT = 1024 * 1024 * 1024

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readPickedFile(path: string, relativePath?: string): Promise<CanvasPickedFile | undefined> {
  const info = await stat(path)
  if (!info.isFile() || info.size > SINGLE_FILE_BYTES_LIMIT) return undefined
  const raw = await readFile(path)
  return {
    name: basename(path),
    path: resolve(path),
    ...(relativePath === undefined ? {} : { relativePath }),
    type: mimeTypeForPath(path),
    size: info.size,
    lastModified: Math.floor(info.mtimeMs),
    bytes: new Uint8Array(raw),
  }
}

async function readPickedDirectory(root: string): Promise<CanvasPickedFile[]> {
  const files: CanvasPickedFile[] = []
  let bytes = 0
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= DIRECTORY_FILE_LIMIT || bytes >= DIRECTORY_BYTES_LIMIT) return
      const fullPath = resolve(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
        continue
      }
      if (!entry.isFile()) continue
      try {
        const info = await stat(fullPath)
        if (!info.isFile() || bytes + info.size > DIRECTORY_BYTES_LIMIT) continue
        const relativePath = relative(root, fullPath).split(sep).join('/')
        const picked = await readPickedFile(fullPath, relativePath)
        if (!picked) continue
        bytes += picked.size
        files.push(picked)
      } catch {
        /* 跳过不可读的文件 */
      }
    }
  }
  await walk(root)
  return files
}

/**
 * 单个画布视图实例：每个画布 surface（主窗口画布 / 每个独立画布窗口）各自持有一个
 * WebContentsView，从而可以同时打开多个画布窗口、各自停留在不同的画布项目。
 */
interface CanvasViewInstance {
  readonly surfaceId: string
  token: number
  readonly viewRaw: WebContentsView
  readonly viewApi: CanvasEmbedView
  /** 视图实际挂靠的窗口（主窗口或某个独立画布子窗口）。 */
  window: BrowserWindow
  /** 发起 IPC 的窗口（独立画布时是主窗口），后续 bounds/visible/detach 按它校验。 */
  senderId: number | undefined
  senderWindow: BrowserWindow | undefined
  windowKey: string | undefined
  binding: CanvasWindowBinding | undefined
  loadedUrl: string | undefined
  mode: CanvasWindowOpenMode
  theme: CanvasThemePayload | undefined
  error: string | undefined
  crashed: boolean
  parked: boolean
  target?: { client: string; project: string; title: string }
  chatSessionId: string | undefined
}

export class CanvasDesktopService {
  #runtime: CanvasRuntime
  readonly #options: CanvasDesktopServiceOptions
  #dataDir: string
  #mcpUrl: string | undefined
  #mcpRegistered = false
  #agentSync: CanvasAgentSyncService
  /** 所有存活的画布视图实例（按 surfaceId 索引，支持同时打开多个画布窗口/项目）。 */
  #instances = new Map<string, CanvasViewInstance>()
  /** 最近一次挂载或聚焦的画布实例；无 surfaceId 的旧 IPC（主题/导航/内置 Agent）作用于它。 */
  #activeSurfaceId: string | undefined
  /** 隐藏的停放窗口：画布 surface 卸载或窗口关闭时把视图移到这里，避免随窗口销毁并保留页面状态。 */
  #parking: BrowserWindow | undefined
  #surfaceSequence = 0
  #theme: CanvasThemePayload | undefined
  #startError: string | undefined
  #chatSessionId: string | undefined
  #linkWrites = Promise.resolve()
  #modelEfforts: Record<string, readonly string[]> = {}
  #closing = false
  #modelSync: CanvasModelSyncStatus = { state: 'idle', providerCount: 0, modelCount: 0, skipped: [] }
  #modelSyncPromise: Promise<void> | undefined
  #modelWatcher: FSWatcher | undefined
  #modelWatchTimer: NodeJS.Timeout | undefined
  #modelWatchAttempted = false
  #lastPickDir: string | undefined
  #agentChat: CanvasAgentChatAdapter

  constructor(options: CanvasDesktopServiceOptions) {
    this.#options = options
    this.#dataDir = resolve(options.dataDir)
    this.#runtime = this.#createRuntime(this.#dataDir)
    this.#agentSync = new CanvasAgentSyncService({
      home: options.home,
      getCwd: () => options.getWorkspaceDirectory?.(),
    })
    this.#agentChat = new CanvasAgentChatAdapter({
      sendCommand: (request) => {
        const contents = this.#activeInstance()?.viewRaw.webContents
        if (!contents || contents.isDestroyed()) return false
        contents.send(CANVAS_INTERNAL_IPC_CHANNELS.agentCommand, request)
        return true
      },
    })
    this.#agentChat.subscribe((state) => {
      const owner = this.#activeInstance()?.window
      if (!owner || owner.isDestroyed()) return
      owner.webContents.send(CANVAS_IPC_CHANNELS.agentChatEvent, state)
    })
  }

  #createRuntime(dataDir: string): CanvasRuntime {
    return new CanvasRuntime({
      dataDir,
      execPath: this.#options.execPath,
      log: (line) => {
        this.#options.log?.(`[canvas] ${line}`)
      },
    })
  }

  /** 当前画布数据目录（画布工程与素材）。 */
  get dataDir(): string {
    return this.#dataDir
  }

  /**
   * 切换画布数据目录：停止旧服务、销毁旧视图、用新目录重建运行时，
   * 之前处于运行状态时立即以新目录重新拉起并更新 MCP 端点。
   */
  async relocate(dataDir: string): Promise<CanvasWindowStatus> {
    const next = resolve(dataDir)
    if (next === this.#dataDir) return this.status()
    const wasRunning = this.#runtime.state === 'running' || this.#runtime.state === 'starting'
    this.#destroyAllInstances()
    await this.#runtime.stop()
    this.#dataDir = next
    this.#runtime = this.#createRuntime(next)
    this.#mcpRegistered = false
    this.#mcpUrl = undefined
    this.#modelSync = { state: 'idle', providerCount: 0, modelCount: 0, skipped: [] }
    this.#modelWatchAttempted = false
    this.#startError = undefined
    if (wasRunning) {
      try {
        await this.#ensureStarted()
        void this.#syncModelsIfNeeded()
      } catch (error) {
        this.#startError = errorMessage(error)
      }
    }
    return this.status()
  }

  async getAgentState(): Promise<CanvasAgentSnapshot> {
    return await this.#agentSync.snapshot()
  }

  async mutateAgent(input: CanvasAgentMutation): Promise<CanvasAgentMutationResult> {
    return await this.#agentSync.mutate(input)
  }

  async revealSkillRoot(scope: 'user' | 'project' = 'user'): Promise<void> {
    await this.#agentSync.revealSkillsRoot(scope)
  }

  async agentChatState(): Promise<CanvasAgentChatState | undefined> {
    return this.#agentChat.getState() ?? await this.#agentChat.refreshState()
  }

  async agentChatModels(): Promise<CanvasAgentCommandResult> {
    return await this.#agentChat.listModels()
  }

  async sendAgentMessage(text: string): Promise<CanvasAgentCommandResult> {
    return await this.#agentChat.sendMessage(text)
  }

  async stopAgentMessage(): Promise<CanvasAgentCommandResult> {
    return await this.#agentChat.stopMessage()
  }

  async resetAgentConversation(): Promise<CanvasAgentCommandResult> {
    return await this.#agentChat.newConversation()
  }

  async selectAgentModel(model: string): Promise<CanvasAgentCommandResult> {
    return await this.#agentChat.selectModel(model)
  }

  /** 画布页集成脚本上报的归一化 Agent 快照（内部通道，仅当前画布视图可调用）。 */
  handleAgentSnapshot(sender: CanvasIpcSender, payload: unknown): void {
    if (!this.ownsSender(sender)) return
    this.#agentChat.handlePageSnapshot(payload)
  }

  handleAgentCommandResult(sender: CanvasIpcSender, payload: unknown): void {
    if (!this.ownsSender(sender)) return
    this.#agentChat.handleCommandResult(payload)
  }

  /** 读取画布项目摘要（上游项目以 JSON 文件存在 `<dataDir>/projects`）。 */
  async listProjects(): Promise<readonly CanvasProjectSummary[]> {
    const directory = resolve(this.#dataDir, 'projects')
    let entries: string[]
    try {
      entries = await readdir(directory)
    } catch {
      return []
    }
    const projects: CanvasProjectSummary[] = []
    for (const name of entries) {
      if (!name.endsWith('.json')) continue
      try {
        const raw = await readFile(resolve(directory, name), 'utf8')
        const parsed: unknown = JSON.parse(raw)
        if (typeof parsed !== 'object' || parsed === null) continue
        const record = parsed as Record<string, unknown>
        const value = record.value
        if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
        const project = value as Record<string, unknown>
        const id = typeof project.id === 'string' && project.id.length > 0 ? project.id : name.slice(0, -5)
        const title = typeof project.title === 'string' && project.title.trim().length > 0 ? project.title.trim() : '未命名画布'
        const nodes = Array.isArray(project.nodes) ? project.nodes.length : 0
        const updatedAt = typeof project.updatedAt === 'string' ? project.updatedAt : undefined
        projects.push({ id, title, nodeCount: nodes, ...(updatedAt === undefined ? {} : { updatedAt }) })
      } catch {
        /* 跳过损坏/临时项目文件 */
      }
    }
    projects.sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''))
    return projects
  }

  status(surfaceId?: string): CanvasWindowStatus {
    const snapshot = this.#runtime.status()
    const target = surfaceId === undefined ? this.#activeInstance() : this.#instances.get(surfaceId)
    const attached = target !== undefined
      && target.binding !== undefined
      && !target.binding.detached
      && !target.window.isDestroyed()
    const error = target?.error ?? this.#startError ?? snapshot.error
    return {
      state: snapshot.state,
      ready: snapshot.state === 'running',
      ...(error === undefined ? {} : { error }),
      attached,
      visible: attached ? target.binding!.visible : false,
      modelSync: { ...this.#modelSync },
    }
  }

  /** 供对话窗口一键连接画布 MCP：返回当前可用的 /mcp 端点（服务未运行时无 url）。 */
  mcpEndpoint(): { running: boolean; url?: string } {
    const running = this.status().state === 'running' && this.#mcpUrl !== undefined
    return running ? { running: true, url: new URL('/mcp', this.#mcpUrl!).href } : { running: false }
  }

  /** 提前把服务拉起，供 Agent 侧 MCP 与首次打开复用。失败不抛出，状态里可见。 */
  async warm(): Promise<void> {
    try {
      await this.#ensureStarted()
      void this.#syncModelsIfNeeded()
    } catch (error) {
      this.#options.log?.(`[canvas] 启动失败：${errorMessage(error)}`)
    }
  }

  async #ensureStarted(): Promise<string> {
    const url = await this.#runtime.start()
    if (!this.#mcpRegistered || this.#mcpUrl !== url) {
      try {
        if (this.#options.agentDir) {
          await mkdir(this.#options.agentDir, { recursive: true })
          await writeFile(join(this.#options.agentDir, 'canvas-mcp.url'), new URL('/mcp', url).href, { mode: 0o600 })
        }
        const file = await registerCanvasMcpServer({ home: this.#options.home, url })
        this.#mcpRegistered = true
        this.#mcpUrl = url
        this.#options.log?.(`[canvas] 已登记 MCP 端点：${file}`)
      } catch (error) {
        this.#options.log?.(`[canvas] MCP 登记失败：${errorMessage(error)}`)
      }
    }
    return url
  }

  #windowFor(sender: CanvasIpcSender): BrowserWindow | undefined {
    const owner = BrowserWindow.fromWebContents(sender as WebContents)
    return owner && !owner.isDestroyed() ? owner : undefined
  }

  /** 视图宿主窗口：浮动画布按 `windowKey` 解析子窗口，缺省退回发送者所在窗口。 */
  #targetWindow(sender: CanvasIpcSender, windowKey: string | undefined): BrowserWindow | undefined {
    if (windowKey !== undefined) {
      const host = this.#options.windowForKey?.(windowKey)
      if (host && !host.isDestroyed()) return host
    }
    return this.#windowFor(sender)
  }

  /** 最近挂载/聚焦且仍在窗口中的画布实例。 */
  #activeInstance(): CanvasViewInstance | undefined {
    const id = this.#activeSurfaceId
    if (id === undefined) return undefined
    const instance = this.#instances.get(id)
    if (!instance) return undefined
    if (instance.viewRaw.webContents.isDestroyed()) return undefined
    return instance
  }

  /** 后续控制指令是否来自挂载这张 surface 的窗口。 */
  #sameInstanceSender(sender: CanvasIpcSender, instance: CanvasViewInstance): boolean {
    if (instance.senderId !== undefined && sender.id !== undefined) return instance.senderId === sender.id
    const window = this.#windowFor(sender)
    return window === undefined || window === instance.senderWindow || window === instance.window
  }

  #embedViewFor(view: WebContentsView): CanvasEmbedView {
    const contents = view.webContents
    return {
      setBounds: bounds => view.setBounds(bounds),
      setVisible: visible => view.setVisible(visible),
      setBackgroundColor: color => view.setBackgroundColor(color),
      loadURL: url => contents.loadURL(url),
      reload: () => {
        if (!contents.isDestroyed()) contents.reload()
      },
      close: () => {
        if (!contents.isDestroyed()) contents.close()
      },
      send: (channel, ...args) => {
        if (!contents.isDestroyed()) contents.send(channel, ...args)
      },
      executeJavaScript: code => contents.executeJavaScript(code),
      isDestroyed: () => contents.isDestroyed(),
    }
  }

  #windowApiFor(window: BrowserWindow, view: WebContentsView): CanvasEmbedWindow {
    return {
      getContentSize: () => {
        if (window.isDestroyed()) return { width: 1, height: 1 }
        const bounds = window.getContentBounds()
        return { width: bounds.width, height: bounds.height }
      },
      attachView: () => {
        if (!window.isDestroyed()) window.contentView.addChildView(view)
      },
      detachView: () => {
        if (!window.isDestroyed()) window.contentView.removeChildView(view)
      },
      subscribeResize: listener => {
        if (window.isDestroyed()) return () => undefined
        window.on('resize', listener)
        return () => window.removeListener('resize', listener)
      },
      subscribeClosed: listener => {
        if (window.isDestroyed()) return () => undefined
        window.once('closed', listener)
        return () => window.removeListener('closed', listener)
      },
      focus: () => {
        if (window.isDestroyed()) return
        if (!window.isVisible()) window.show()
        window.focus()
      },
      isDestroyed: () => window.isDestroyed(),
    }
  }

  #backgroundColor(instance?: CanvasViewInstance): string {
    const color = (instance?.theme ?? this.#theme)?.tokens.bg?.trim()
    return color && /^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff'
  }

  /** 将某个实例的画布视图绑定到窗口（同一实例可迁移窗口；不同实例互不影响）。 */
  #bindInstance(
    instance: CanvasViewInstance,
    window: BrowserWindow,
    sender: CanvasIpcSender,
    windowKey: string | undefined,
  ): CanvasWindowBinding | undefined {
    const raw = instance.viewRaw
    const view = instance.viewApi
    if (raw.webContents.isDestroyed()) return undefined
    const previous = instance.binding
    instance.binding = undefined
    previous?.detach()
    this.#unparkInstance(instance)
    let binding: CanvasWindowBinding | undefined
    binding = new CanvasWindowBinding(this.#windowApiFor(window, raw), view, {
      onClosed: () => {
        if (instance.binding !== binding) return
        instance.binding = undefined
        // 窗口关闭只解绑并把视图停放起来（保留页面状态）；下次 attach 可重新挂到新窗口。
        this.#parkInstance(instance)
        if (this.#activeSurfaceId === instance.surfaceId) {
          this.#chatSessionId = undefined
          void this.#publishChatLink(false)
        }
      },
    })
    instance.binding = binding
    instance.window = window
    instance.senderId = sender.id
    instance.senderWindow = this.#windowFor(sender)
    instance.windowKey = windowKey
    this.#activeSurfaceId = instance.surfaceId
    view.setBackgroundColor(this.#backgroundColor(instance))
    return binding
  }

  /** 所有存活的画布视图（内部 IPC 白名单用）。 */
  #ownsCanvasContents(sender: CanvasIpcSender | null): boolean {
    if (sender === null) return false
    for (const instance of this.#instances.values()) {
      const contents = instance.viewRaw.webContents
      if (contents.isDestroyed() || sender.isDestroyed()) continue
      if (typeof sender.id === 'number' && typeof contents.id === 'number') {
        if (sender.id === contents.id) return true
      } else if (sender === (contents as unknown as CanvasIpcSender)) {
        return true
      }
    }
    return false
  }

  #createInstance(surfaceId: string, origin: string, mode: CanvasWindowOpenMode, theme: CanvasThemePayload | undefined): CanvasViewInstance {
    const zh = isZh(this.#options.language?.())
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        preload: this.#options.preloadPath,
        partition: 'persist:tarness-canvas',
      },
    })
    const contents = view.webContents
    const local = (target: string): boolean => URL.canParse(target) && new URL(target).origin === origin
    const instance: CanvasViewInstance = {
      surfaceId,
      token: 0,
      viewRaw: view,
      viewApi: this.#embedViewFor(view),
      window: undefined as unknown as BrowserWindow,
      senderId: undefined,
      senderWindow: undefined,
      windowKey: undefined,
      binding: undefined,
      loadedUrl: undefined,
      mode,
      theme,
      error: undefined,
      crashed: false,
      parked: false,
      chatSessionId: undefined,
    }
    this.#instances.set(surfaceId, instance)
    contents.on('will-navigate', (details) => {
      if (details.isMainFrame && !local(details.url)) details.preventDefault()
    })
    contents.on('will-redirect', (details) => {
      if (details.isMainFrame && !local(details.url)) details.preventDefault()
    })
    contents.setWindowOpenHandler(({ url }) => {
      if (URL.canParse(url) && ['https:', 'http:'].includes(new URL(url).protocol) && !local(url)) {
        void shell.openExternal(url).catch(() => undefined)
      }
      return { action: 'deny' }
    })
    const session = contents.session
    session.setPermissionRequestHandler((sender, permission, callback, details) => {
      const allowed = this.#ownsCanvasContents(sender)
        && details.isMainFrame
        && local(details.requestingUrl)
        && ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission)
      callback(allowed)
    })
    session.setPermissionCheckHandler((sender, permission, requestingOrigin) => {
      const allowedOrigin = local(requestingOrigin) || requestingOrigin === origin
      return this.#ownsCanvasContents(sender)
        && allowedOrigin
        && ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission)
    })
    contents.on('will-prevent-unload', (event) => {
      if (this.#closing) return
      const owner = instance.window
      const options = {
        type: 'warning' as const,
        message: zh ? '画布还有修改尚未保存。' : 'The canvas has unsaved changes.',
        detail: zh ? '可以返回画布等待保存，或放弃未保存的修改。' : 'Stay to let it save, or discard the unsaved changes.',
        buttons: zh ? ['返回画布', '放弃修改并离开'] : ['Stay', 'Discard and leave'],
        defaultId: 0,
        cancelId: 0,
      }
      const choice = owner && !owner.isDestroyed()
        ? dialog.showMessageBoxSync(owner, options)
        : dialog.showMessageBoxSync(options)
      if (choice === 1) event.preventDefault()
    })
    contents.on('render-process-gone', () => {
      if (this.#instances.get(surfaceId) !== instance) return
      instance.crashed = true
      void this.#saveTargets().catch(() => {})
      instance.binding?.hide()
      if (this.#activeSurfaceId === surfaceId) this.#detachChat()
      this.#options.log?.(`[canvas] 画布渲染进程退出（${surfaceId}），下次打开会重新载入`)
    })
    contents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      if (errorCode === -3) return
      instance.error = errorDescription
      this.#options.log?.(`[canvas] 页面加载失败：${errorDescription} (${errorCode})`)
    })
    contents.on('did-finish-load', () => {
      if (this.#instances.get(surfaceId) !== instance) return
      instance.error = undefined
      const theme = instance.theme ?? this.#theme
      if (theme && !contents.isDestroyed()) {
        contents.send(CANVAS_INTERNAL_IPC_CHANNELS.theme, theme)
      }
    })
    view.setBackgroundColor(this.#backgroundColor(instance))
    return instance
  }

  async attach(sender: CanvasIpcSender, payload: CanvasAttachPayload): Promise<CanvasWindowStatus> {
    const surfaceId = payload.surfaceId
    const window = this.#targetWindow(sender, payload.windowKey)
    if (!window) return this.status(surfaceId)
    const token = ++this.#surfaceSequence
    if (payload.theme) this.#theme = payload.theme
    let url: string
    try {
      url = await this.#ensureStarted()
    } catch (error) {
      this.#startError = errorMessage(error)
      return this.status(surfaceId)
    }
    this.#startError = undefined
    await this.#syncModelsIfNeeded()
    if (window.isDestroyed()) return this.status(surfaceId)
    let instance = this.#instances.get(surfaceId)
    if (instance !== undefined && (instance.token > token || instance.crashed || instance.viewRaw.webContents.isDestroyed())) {
      // 同一 surface 上更早的 attach 还在等待时被新的取代，或旧视图已崩溃：重建这个实例的视图。
      if (instance.token > token) return this.status(surfaceId)
      this.#destroyInstance(surfaceId)
      instance = undefined
    }
    if (instance === undefined) {
      instance = this.#createInstance(surfaceId, new URL(url).origin, payload.mode ?? 'choose', payload.theme ?? this.#theme)
    }
    instance.token = token
    if (payload.mode !== undefined) instance.mode = payload.mode
    if (payload.theme !== undefined) this.#applyThemeTo(instance, payload.theme)
    if (payload.chatSessionId !== undefined) instance.chatSessionId = payload.chatSessionId
    const binding = this.#bindInstance(instance, window, sender, payload.windowKey)
    if (!binding) return this.status(surfaceId)
    if (this.#activeSurfaceId === surfaceId) {
      this.#chatSessionId = instance.chatSessionId
      void this.#publishChatLink(true)
    }
    binding.setBounds(payload.bounds)
    if (instance.target) void this.#saveTargets().catch(() => {})
    const shouldLoad = payload.mode !== undefined || instance.loadedUrl === undefined
    if (shouldLoad) {
      const pageUrl = projectPageUrl(url, instance.mode)
      this.#agentChat.reset('画布已重新载入，请稍后重试。')
      try {
        await instance.viewApi.loadURL(pageUrl)
        instance.loadedUrl = pageUrl
        instance.error = undefined
      } catch (error) {
        const message = errorMessage(error)
        if (!message.includes('ERR_ABORTED')) {
          instance.error = message
          this.#options.log?.(`[canvas] 页面加载失败：${message}`)
        }
      }
    }
    if (this.#instances.get(surfaceId) !== instance || instance.token !== token) return this.status(surfaceId)
    if (instance.binding !== binding) return this.status(surfaceId)
    binding.show(payload.bounds)
    return this.status(surfaceId)
  }

  async setBounds(sender: CanvasIpcSender, surfaceId: string, bounds: CanvasBounds): Promise<void> {
    const instance = this.#instances.get(surfaceId)
    if (!instance || !instance.binding) return
    if (!this.#sameInstanceSender(sender, instance)) return
    instance.binding.setBounds(bounds)
  }

  #selected = new Map<string, string>()
  #targetWrites = Promise.resolve()
  identity(sender: CanvasIpcSender, client: string, project: string, title: string): void {
    const instance = this.#instanceForContents(sender)
    if (!instance) return
    if (!project || instance.target && instance.target.project !== project) {
      for (const [session, surface] of this.#selected) {
        if (surface === instance.surfaceId) this.#selected.set(session, '')
      }
    }
    if (project) instance.target = { client, project, title }
    else delete instance.target
    void this.#saveTargets().catch(() => {})
  }

  async targets(session: string, surface?: string) {
    const live = [...this.#instances.values()].filter(i => i.target && !i.crashed && i.binding && !i.binding.detached)
    const rows = live.map((i, index) => ({
      id: i.surfaceId, title: (i.target!.title || i.target!.project) + ' · ' + (index + 1)
    }))
    if (surface !== undefined) {
      if (surface && !rows.some(row => row.id === surface)) throw new Error('画布已关闭')
      this.#selected.set(session, surface)
      await this.#saveTargets()
    }
    return { rows, selected: this.#selected.get(session) ?? '' }
  }

  #saveTargets(): Promise<void> {
    const dir = this.#options.agentDir
    if (!dir) return Promise.resolve()
    this.#targetWrites = this.#targetWrites.catch(() => {}).then(async () => {
      const sessions = Object.fromEntries([...this.#selected].map(([id, surface]) => {
        const i = this.#instances.get(surface)
        return [id, i?.binding && !i.binding.detached && !i.crashed && i.target ? { ...i.target, url: this.#mcpUrl } : null]
      }))
      await writeFile(join(dir, 'canvas-targets.json'), JSON.stringify({ pid: process.pid, sessions }))
    })
    return this.#targetWrites
  }

  #detachChat(): void {
    this.#chatSessionId = undefined
    void this.#publishChatLink(false)
  }

  #publishChatLink(visible: boolean): Promise<void> {
    const session = visible ? this.#chatSessionId : undefined
    this.#linkWrites = this.#linkWrites.then(() => this.#writeChatLink(session)).catch(error => {
      this.#options.log?.('[canvas] 更新对话连接失败 ' + errorMessage(error))
    })
    return this.#linkWrites
  }

  async #writeChatLink(session: string | undefined): Promise<void> {
    const dir = this.#options.agentDir
    if (!dir) return
    const file = join(dir, 'canvas-chat.json')
    if (!session || !this.#mcpUrl) {
      await unlink(file).catch(() => undefined)
      return
    }
    await writeFile(file, JSON.stringify({ id: session, url: new URL('/mcp', this.#mcpUrl).href, pid: process.pid }))
  }

  async setVisible(sender: CanvasIpcSender, surfaceId: string, visible: boolean): Promise<void> {
    const instance = this.#instances.get(surfaceId)
    if (!instance || !instance.binding) return
    if (!this.#sameInstanceSender(sender, instance)) return
    instance.binding.setVisible(visible)
    if (visible) {
      this.#activeSurfaceId = surfaceId
      if (instance.chatSessionId !== undefined) this.#chatSessionId = instance.chatSessionId
    }
    if (this.#activeSurfaceId === surfaceId) void this.#publishChatLink(visible)
  }

  /** 独立画布窗口关闭前把指定 surface 的视图停放到隐藏窗口，保持画布会话与页面状态。 */
  async park(sender: CanvasIpcSender, surfaceId?: string): Promise<void> {
    const targets = surfaceId === undefined
      ? [...this.#instances.values()].filter(instance => this.#activeSurfaceId === instance.surfaceId)
      : [...this.#instances.values()].filter(instance => instance.surfaceId === surfaceId)
    for (const instance of targets) {
      if (!instance.binding || !this.#sameInstanceSender(sender, instance)) continue
      instance.binding.detach()
      instance.binding = undefined
      void this.#saveTargets().catch(() => {})
      this.#parkInstance(instance)
      if (this.#activeSurfaceId === instance.surfaceId) {
        this.#activeSurfaceId = undefined
        this.#chatSessionId = undefined
        void this.#publishChatLink(false)
      }
    }
  }

  #parkInstance(instance: CanvasViewInstance): void {
    const view = instance.viewRaw
    if (!view || view.webContents.isDestroyed()) return
    try {
      const parking = this.#parkingWindow()
      parking.contentView.addChildView(view)
      instance.parked = true
    } catch {
      /* the view is gone with its window; the next attach recreates it */
    }
  }

  #unparkInstance(instance: CanvasViewInstance): void {
    if (!instance.parked) return
    instance.parked = false
    const parking = this.#parking
    const view = instance.viewRaw
    if (!parking || parking.isDestroyed() || !view) return
    try {
      parking.contentView.removeChildView(view)
    } catch {
      /* ignore */
    }
  }

  #parkingWindow(): BrowserWindow {
    if (!this.#parking || this.#parking.isDestroyed()) {
      this.#parking = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        skipTaskbar: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      this.#parking.once('closed', () => { this.#parking = undefined })
    }
    return this.#parking
  }

  async detach(sender: CanvasIpcSender, surfaceId: string): Promise<void> {
    const instance = this.#instances.get(surfaceId)
    if (!instance) return
    if (instance.binding && !this.#sameInstanceSender(sender, instance)) return
    instance.binding?.detach()
    if (surfaceId !== 'canvas:main' && !instance.chatSessionId) {
      this.#destroyInstance(surfaceId)
      return
    }
    void this.#saveTargets().catch(() => {})
    instance.binding = undefined
    if (this.#activeSurfaceId === surfaceId) {
      this.#activeSurfaceId = undefined
      this.#chatSessionId = undefined
      void this.#publishChatLink(false)
    }
    // 视图先停放到隐藏窗口：主窗口路由切换返回时立即复用，独立画布窗口关闭后重开也能恢复页面状态。
    this.#parkInstance(instance)
  }

  async navigate(sender: CanvasIpcSender, mode: CanvasWindowOpenMode, surfaceId?: string): Promise<CanvasWindowStatus> {
    const instance = surfaceId ? this.#instances.get(surfaceId) : this.#activeInstance()
    if (surfaceId && !instance) throw new Error('Canvas window closed')
    const window = this.#targetWindow(sender, instance?.windowKey)
    if (!window) return this.status()
    let url: string
    try {
      url = await this.#ensureStarted()
    } catch (error) {
      this.#startError = errorMessage(error)
      return this.status()
    }
    this.#startError = undefined
    if (!instance || !instance.binding || instance.crashed) {
      const surfaceId = instance?.surfaceId ?? `auto-${++this.#surfaceSequence}`
      const content = window.isDestroyed() ? { width: 1, height: 1 } : window.getContentBounds()
      return await this.attach(sender, {
        surfaceId,
        bounds: { x: 0, y: 0, width: Math.max(1, content.width), height: Math.max(1, content.height) },
        mode,
        ...(instance?.windowKey === undefined ? {} : { windowKey: instance.windowKey }),
        ...(instance?.theme === undefined ? {} : { theme: instance.theme }),
      })
    }
    instance.mode = mode
    try {
      const pageUrl = projectPageUrl(url, mode)
      this.#agentChat.reset('画布已重新载入，请稍后重试。')
      await instance.viewApi.loadURL(pageUrl)
      instance.loadedUrl = pageUrl
      instance.error = undefined
    } catch (error) {
      const message = errorMessage(error)
      if (!message.includes('ERR_ABORTED')) {
        instance.error = message
        this.#options.log?.(`[canvas] 页面加载失败：${message}`)
      }
    }
    if (instance.binding && !instance.binding.detached) {
      instance.binding.setVisible(true)
      instance.binding.focusWindow()
    }
    return this.status(instance.surfaceId)
  }

  async reload(sender: CanvasIpcSender): Promise<CanvasWindowStatus> {
    const instance = this.#activeInstanceForSender(sender)
    if (!instance) return this.status()
    this.#agentChat.reset('画布已重新载入，请稍后重试。')
    instance.viewApi.reload()
    return this.status(instance.surfaceId)
  }

  /** 无 surfaceId 的旧 IPC 优先落到发送者所在窗口中最近的画布实例。 */
  #activeInstanceForSender(sender: CanvasIpcSender): CanvasViewInstance | undefined {
    const senderWindow = this.#windowFor(sender)
    const attached = [...this.#instances.values()].filter(instance => instance.binding && !instance.binding.detached)
    if (senderWindow !== undefined) {
      const match = attached.find(instance => instance.window === senderWindow || instance.senderWindow === senderWindow)
      if (match) return match
    }
    const activeId = this.#activeSurfaceId
    return (activeId === undefined ? undefined : this.#instances.get(activeId)) ?? attached[attached.length - 1]
  }

  async refreshModels(_sender: CanvasIpcSender): Promise<CanvasWindowStatus> {
    if (this.#runtime.state === 'running') await this.#syncModels(true)
    else if (this.#runtime.state === 'stopped') await this.#syncModelsIfNeeded()
    return this.status()
  }

  async setTheme(sender: CanvasIpcSender, payload: CanvasThemePayload): Promise<void> {
    this.#theme = payload
    // 主题是全局的：主窗口与所有独立画布窗口一起更新。
    for (const instance of this.#instances.values()) this.#applyThemeTo(instance, payload)
    void sender
  }

  #applyThemeTo(instance: CanvasViewInstance, payload: CanvasThemePayload): void {
    instance.theme = payload
    if (!instance.viewRaw.webContents.isDestroyed()) {
      instance.viewApi.setBackgroundColor(this.#backgroundColor(instance))
      instance.viewApi.send(CANVAS_INTERNAL_IPC_CHANNELS.theme, payload)
    }
    instance.binding?.setBackgroundColor(this.#backgroundColor(instance))
  }

  #destroyInstance(surfaceId: string): void {
    const instance = this.#instances.get(surfaceId)
    if (!instance) return
    for (const [session, surface] of this.#selected) {
      if (surface === surfaceId) this.#selected.set(session, '')
    }
    this.#instances.delete(surfaceId)
    void this.#saveTargets().catch(() => {})
    if (this.#activeSurfaceId === surfaceId) {
      this.#activeSurfaceId = undefined
      this.#chatSessionId = undefined
      void this.#publishChatLink(false)
    }
    try {
      instance.binding?.closeView()
      if (!instance.binding && !instance.viewRaw.webContents.isDestroyed()) instance.viewRaw.webContents.close()
    } catch {
      /* ignore */
    }
  }

  #destroyAllInstances(): void {
    this.#closing = true
    this.#agentChat.reset('画布已重新载入，请稍后重试。')
    for (const surfaceId of [...this.#instances.keys()]) this.#destroyInstance(surfaceId)
    this.#activeSurfaceId = undefined
    this.#closing = false
  }

  #syncModelsIfNeeded(): Promise<void> {
    return this.#syncModels(false)
  }

  #syncModels(force: boolean): Promise<void> {
    if (this.#modelSyncPromise) return this.#modelSyncPromise
    if (!force && this.#modelSync.state === 'synced') return Promise.resolve()
    const models = this.#options.models
    if (!models) {
      if (this.#modelSync.state === 'idle') {
        this.#modelSync = {
          state: 'idle',
          providerCount: 0,
          modelCount: 0,
          skipped: [],
          message: '未接入模型配置服务',
        }
      }
      return Promise.resolve()
    }
    const previous = this.#modelSync
    this.#modelSync = { ...previous, state: 'syncing', message: undefined }
    const task = (async () => {
      try {
        const config = await models.get()
        this.#modelEfforts = Object.fromEntries(config.providers.flatMap(provider => provider.models.map(model =>
          [provider.name + '/' + model.id, model.thinking?.length ? model.thinking : model.reasoning ? ['low', 'medium', 'high'] : []])))
        const mapped = mapModelConfigToCanvasChannels(config, { env: process.env })
        if (this.#runtime.state !== 'running') {
          throw new Error('画布服务尚未就绪')
        }
        await this.#runtime.syncChannels(mapped.channels)
        this.#modelSync = {
          state: 'synced',
          providerCount: mapped.providerCount,
          modelCount: mapped.modelCount,
          skipped: mapped.skipped,
          syncedAt: Date.now(),
        }
        this.#options.log?.(`[canvas] 模型配置已同步：${mapped.providerCount} 个渠道 / ${mapped.modelCount} 个模型${mapped.skipped.length ? `（跳过 ${mapped.skipped.length} 项）` : ''}`)
        this.#ensureModelWatcher()
      } catch (error) {
        const message = errorMessage(error)
        this.#modelSync = {
          ...previous,
          state: 'failed',
          message,
        }
        this.#options.log?.(`[canvas] 模型配置同步失败：${message}`)
      }
    })().finally(() => {
      if (this.#modelSyncPromise === task) this.#modelSyncPromise = undefined
    })
    this.#modelSyncPromise = task
    return task
  }

  #ensureModelWatcher(): void {
    if (this.#modelWatchAttempted) return
    const agentDir = this.#options.agentDir
    if (!agentDir) return
    this.#modelWatchAttempted = true
    try {
      this.#modelWatcher = watch(agentDir, { persistent: false }, (_event, filename) => {
        if (filename && !/models?\.ya?ml$|config\.ya?ml$/i.test(String(filename))) return
        if (this.#modelWatchTimer) clearTimeout(this.#modelWatchTimer)
        this.#modelWatchTimer = setTimeout(() => {
          this.#modelWatchTimer = undefined
          if (this.#runtime.state === 'running') void this.#syncModels(true)
        }, 600)
      })
      this.#modelWatcher.on('error', () => undefined)
    } catch (error) {
      this.#options.log?.(`[canvas] 无法监听模型配置目录：${errorMessage(error)}`)
    }
  }

  ownsSender(sender: CanvasIpcSender): boolean {
    return this.#ownsCanvasContents(sender)
  }

  #instanceForContents(sender: CanvasIpcSender): CanvasViewInstance | undefined {
    for (const instance of this.#instances.values()) {
      const contents = instance.viewRaw.webContents
      if (contents.isDestroyed() || sender.isDestroyed()) continue
      if (typeof sender.id === 'number' && typeof contents.id === 'number') {
        if (sender.id === contents.id) return instance
      } else if (sender === (contents as unknown as CanvasIpcSender)) {
        return instance
      }
    }
    return undefined
  }

  /** 画布视图发起的对话框/面板请求：宿主窗口优先取该视图自己的窗口。 */
  #ownerWindowFor(sender: CanvasIpcSender): BrowserWindow | undefined {
    const own = this.#instanceForContents(sender)?.window
    if (own && !own.isDestroyed()) return own
    const active = this.#activeInstance()?.window
    return active && !active.isDestroyed() ? active : undefined
  }

  bootstrapFor(_sender: CanvasIpcSender): CanvasBootstrap {
    const workspaceDirectory = this.#options.getWorkspaceDirectory?.()
    return {
      modelEfforts: this.#modelEfforts,
      ...(this.#theme === undefined ? {} : { theme: this.#theme }),
      ...(workspaceDirectory === undefined || workspaceDirectory.trim() === '' ? {} : { workspaceDirectory }),
    }
  }

  workspaceDirectoryFor(_sender: CanvasIpcSender): string | undefined {
    const directory = this.#options.getWorkspaceDirectory?.()
    return directory && directory.trim().length > 0 ? directory : undefined
  }

  /** 画布页面里的“Agent配置 / 插件”入口转交给主渲染层，打开 Tarness 原生同步面板。 */
  async openAgentPanel(sender: CanvasIpcSender, panel: 'agent' | 'plugins'): Promise<void> {
    const owner = this.#ownerWindowFor(sender)
    if (!owner) return
    owner.webContents.send('tarness:canvas:agent-panel', panel)
  }

  async pickDirectory(sender: CanvasIpcSender, request: CanvasPickDirectoryRequest): Promise<CanvasPickDirectoryResult> {
    const owner = this.#ownerWindowFor(sender)
    if (!owner) return { canceled: true }
    const zh = isZh(this.#options.language?.())
    const defaultPath = resolvePickerDefaultPath({
      ...(this.#lastPickDir === undefined ? {} : { lastDirectory: this.#lastPickDir }),
      ...(this.#options.getWorkspaceDirectory?.() ? { workspaceDirectory: this.#options.getWorkspaceDirectory?.() } : {}),
      home: this.#options.home,
    })
    try {
      const picked = await dialog.showOpenDialog(owner, {
        title: request.title ?? (zh ? '选择文件夹' : 'Choose Folder'),
        ...(defaultPath === undefined ? {} : { defaultPath }),
        properties: ['openDirectory', 'createDirectory'],
      })
      const first = picked.filePaths[0]
      if (picked.canceled || !first) return { canceled: true }
      const normalized = normalizePickedPath(first)
      if (!isDirectoryPath(normalized)) {
        this.#options.log?.('[canvas] 选择的不是有效文件夹')
        return { canceled: true }
      }
      this.#lastPickDir = normalized
      return { canceled: false, path: normalized, name: pickedPathName(normalized) }
    } catch (error) {
      this.#options.log?.(`[canvas] 文件夹选择失败：${errorMessage(error)}`)
      return { canceled: true }
    }
  }

  async pickFiles(sender: CanvasIpcSender, request: CanvasPickFilesRequest): Promise<CanvasPickFilesResult> {
    const owner = this.#ownerWindowFor(sender)
    if (!owner) return { canceled: true }
    if (request.directory === true) {
      const pickedDir = await this.pickDirectory(sender, request.title ? { title: request.title } : {})
      if (pickedDir.canceled) return { canceled: true }
      const files = await readPickedDirectory(pickedDir.path)
      return { canceled: false, files, directory: pickedDir.path }
    }
    const zh = isZh(this.#options.language?.())
    const defaultPath = resolvePickerDefaultPath({
      ...(this.#lastPickDir === undefined ? {} : { lastDirectory: this.#lastPickDir }),
      ...(this.#options.getWorkspaceDirectory?.() ? { workspaceDirectory: this.#options.getWorkspaceDirectory?.() } : {}),
      home: this.#options.home,
    })
    const filters = parseAcceptToFilters(request.accept)
    try {
      const picked = await dialog.showOpenDialog(owner, {
        title: request.title ?? (zh ? '选择文件' : 'Choose Files'),
        ...(defaultPath === undefined ? {} : { defaultPath }),
        properties: request.multiple === true ? ['openFile', 'multiSelections'] : ['openFile'],
        ...(filters === undefined ? {} : { filters }),
      })
      if (picked.canceled || picked.filePaths.length === 0) return { canceled: true }
      const files: CanvasPickedFile[] = []
      for (const filePath of picked.filePaths) {
        try {
          const file = await readPickedFile(filePath)
          if (file) files.push(file)
        } catch (error) {
          this.#options.log?.(`[canvas] 读取所选文件失败：${errorMessage(error)}`)
        }
      }
      const firstDir = dirname(normalizePickedPath(picked.filePaths[0] ?? ''))
      if (firstDir && isDirectoryPath(firstDir)) this.#lastPickDir = firstDir
      return { canceled: false, files, directory: firstDir }
    } catch (error) {
      this.#options.log?.(`[canvas] 文件选择失败：${errorMessage(error)}`)
      return { canceled: true }
    }
  }

  /** 关视图不杀服务，避免重开时丢画布会话；随应用退出统一释放。 */
  async dispose(): Promise<void> {
    this.#detachChat()
    this.#closing = true
    if (this.#modelWatchTimer) clearTimeout(this.#modelWatchTimer)
    this.#modelWatchTimer = undefined
    try {
      this.#modelWatcher?.close()
    } catch {
      /* ignore */
    }
    this.#modelWatcher = undefined
    try {
      this.#destroyAllInstances()
    } finally {
      this.#closing = false
    }
    try {
      this.#parking?.destroy()
    } catch {
      /* ignore */
    }
    this.#parking = undefined
    await this.#publishChatLink(false)
    this.#agentChat.dispose()
    await this.#runtime.stop()
    this.#mcpRegistered = false
    this.#mcpUrl = undefined
    try {
      if (this.#options.agentDir) await unlink(join(this.#options.agentDir, 'canvas-mcp.url')).catch(() => undefined)
      await unregisterCanvasMcpServer({ home: this.#options.home })
    } catch {
      /* 退出阶段清理托管 MCP 条目失败不阻塞关闭 */
    }
  }
}

/** 画布数据目录：跟随应用用户数据目录，跨升级保留画布工程。 */
export function canvasDataDir(userDataPath: string): string {
  return resolve(userDataPath, 'infinite-canvas')
}

function projectPageUrl(url: string, mode: CanvasWindowOpenMode): string {
  if (mode === 'new' || mode === 'choose' || mode === 'recent') return canvasPageUrl(url, mode)
  return new URL('/canvas/' + encodeURIComponent(mode.slice('project:'.length)), url).href
}
