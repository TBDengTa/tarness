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
  type CanvasOpenMode,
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

export class CanvasDesktopService {
  #runtime: CanvasRuntime
  readonly #options: CanvasDesktopServiceOptions
  #dataDir: string
  #mcpUrl: string | undefined
  #mcpRegistered = false
  #agentSync: CanvasAgentSyncService
  #viewRaw: WebContentsView | undefined
  #viewApi: CanvasEmbedView | undefined
  /** 隐藏的停放窗口：独立画布窗口关闭时把视图移到这里，避免随窗口销毁。 */
  #parking: BrowserWindow | undefined
  #parked = false
  #presenter: { surfaceId: string; token: number; window: BrowserWindow; binding: CanvasWindowBinding } | undefined
  #surfaceTokens = new Map<string, number>()
  #surfaceSequence = 0
  #currentMode: CanvasOpenMode = 'choose'
  #loadedUrl: string | undefined
  #theme: CanvasThemePayload | undefined
  #viewError: string | undefined
  #chatSessionId: string | undefined
  #linkWrites = Promise.resolve()
  #modelEfforts: Record<string, readonly string[]> = {}
  #closing = false
  #crashed = false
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
        const contents = this.#viewRaw?.webContents
        if (!contents || contents.isDestroyed()) return false
        contents.send(CANVAS_INTERNAL_IPC_CHANNELS.agentCommand, request)
        return true
      },
    })
    this.#agentChat.subscribe((state) => {
      const owner = this.#presenter?.window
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
    this.#destroyView()
    await this.#runtime.stop()
    this.#dataDir = next
    this.#runtime = this.#createRuntime(next)
    this.#mcpRegistered = false
    this.#mcpUrl = undefined
    this.#modelSync = { state: 'idle', providerCount: 0, modelCount: 0, skipped: [] }
    this.#modelWatchAttempted = false
    this.#viewError = undefined
    if (wasRunning) {
      try {
        await this.#ensureStarted()
        void this.#syncModelsIfNeeded()
      } catch (error) {
        this.#viewError = errorMessage(error)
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
    return projects.slice(0, 50)
  }

  status(): CanvasWindowStatus {
    const snapshot = this.#runtime.status()
    const presenter = this.#presenter
    const attached = presenter !== undefined && !presenter.binding.detached && !presenter.window.isDestroyed()
    const error = this.#viewError ?? snapshot.error
    return {
      state: snapshot.state,
      ready: snapshot.state === 'running',
      ...(error === undefined ? {} : { error }),
      attached,
      visible: attached ? presenter.binding.visible : false,
      modelSync: { ...this.#modelSync },
    }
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

  /** 将同一个画布视图重新绑定到新窗口；旧绑定只解绑，不关闭视图。 */
  #bindPresenter(surfaceId: string, token: number, window: BrowserWindow): CanvasWindowBinding | undefined {
    const raw = this.#viewRaw
    const view = this.#viewApi
    if (!raw || !view || raw.webContents.isDestroyed()) return undefined
    const previous = this.#presenter
    this.#presenter = undefined
    previous?.binding.detach()
    this.#unpark()
    const binding = new CanvasWindowBinding(this.#windowApiFor(window, raw), view, {
      onClosed: () => {
        if (this.#presenter?.surfaceId === surfaceId && this.#presenter.token === token) {
          this.#presenter = undefined
          this.#chatSessionId = undefined
          void this.#publishChatLink(false)
        }
      },
    })
    this.#presenter = { surfaceId, token, window, binding }
    view.setBackgroundColor(this.#backgroundColor())
    return binding
  }

  #createView(origin: string): void {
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
      const allowed = sender === contents
        && details.isMainFrame
        && local(details.requestingUrl)
        && ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission)
      callback(allowed)
    })
    session.setPermissionCheckHandler((sender, permission, requestingOrigin) => {
      const allowedOrigin = local(requestingOrigin) || requestingOrigin === origin
      return sender === contents
        && allowedOrigin
        && ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission)
    })
    contents.on('will-prevent-unload', (event) => {
      if (this.#closing) return
      const owner = this.#presenter?.window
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
      if (this.#viewRaw !== view) return
      this.#crashed = true
      this.#presenter?.binding.hide()
      this.#detachChat()
      this.#options.log?.('[canvas] 画布渲染进程退出，下次打开会重新载入')
    })
    contents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      if (errorCode === -3) return
      this.#viewError = errorDescription
      this.#options.log?.(`[canvas] 页面加载失败：${errorDescription} (${errorCode})`)
    })
    contents.on('did-finish-load', () => {
      this.#viewError = undefined
      if (this.#theme && !contents.isDestroyed()) {
        contents.send(CANVAS_INTERNAL_IPC_CHANNELS.theme, this.#theme)
      }
    })

    view.setBackgroundColor(this.#backgroundColor())
    this.#viewRaw = view
    this.#viewApi = this.#embedViewFor(view)
    this.#crashed = false
  }

  #backgroundColor(): string {
    const color = this.#theme?.tokens.bg?.trim()
    return color && /^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff'
  }

  #applyTheme(payload: CanvasThemePayload): void {
    this.#theme = payload
    if (this.#viewApi) {
      this.#viewApi.setBackgroundColor(this.#backgroundColor())
      this.#viewApi.send(CANVAS_INTERNAL_IPC_CHANNELS.theme, payload)
    }
  }

  #destroyView(): void {
    this.#closing = true
    this.#agentChat.reset('画布已重新载入，请稍后重试。')
    const presenter = this.#presenter
    this.#presenter = undefined
    this.#surfaceTokens.clear()
    try {
      if (presenter) presenter.binding.closeView()
      else if (this.#viewApi) this.#viewApi.close()
    } catch {
      /* ignore */
    }
    this.#viewRaw = undefined
    this.#viewApi = undefined
    this.#loadedUrl = undefined
    this.#closing = false
  }

  async attach(sender: CanvasIpcSender, payload: CanvasAttachPayload): Promise<CanvasWindowStatus> {
    const window = this.#windowFor(sender)
    if (!window) return this.status()
    const token = ++this.#surfaceSequence
    this.#surfaceTokens.set(payload.surfaceId, token)
    if (payload.theme) this.#theme = payload.theme
    if (payload.mode !== undefined) this.#currentMode = payload.mode
    let url: string
    try {
      url = await this.#ensureStarted()
    } catch (error) {
      this.#viewError = errorMessage(error)
      return this.status()
    }
    await this.#syncModelsIfNeeded()
    if (this.#surfaceTokens.get(payload.surfaceId) !== token || window.isDestroyed()) return this.status()
    // A newer surface already took over while this attach was awaiting startup.
    if (this.#presenter && token < this.#presenter.token) return this.status()
    const needsView = !this.#viewRaw || !this.#viewApi || this.#crashed || this.#viewRaw.webContents.isDestroyed()
    if (needsView) {
      this.#destroyView()
      this.#surfaceTokens.set(payload.surfaceId, token)
      this.#createView(new URL(url).origin)
    }
    this.#chatSessionId = payload.chatSessionId
    const binding = this.#bindPresenter(payload.surfaceId, token, window)
    if (!binding) return this.status()
    void this.#publishChatLink(true)
    if (payload.theme) this.#applyTheme(this.#theme ?? payload.theme)
    binding.setBounds(payload.bounds)
    const shouldLoad = payload.mode !== undefined || this.#loadedUrl === undefined
    if (shouldLoad) {
      const mode = this.#currentMode
      const pageUrl = canvasPageUrl(url, mode)
      this.#agentChat.reset('画布已重新载入，请稍后重试。')
      try {
        await this.#viewApi?.loadURL(pageUrl)
        this.#loadedUrl = pageUrl
        this.#viewError = undefined
      } catch (error) {
        const message = errorMessage(error)
        if (!message.includes('ERR_ABORTED')) {
          this.#viewError = message
          this.#options.log?.(`[canvas] 页面加载失败：${message}`)
        }
      }
    }
    if (this.#surfaceTokens.get(payload.surfaceId) !== token) return this.status()
    if (this.#presenter?.surfaceId !== payload.surfaceId || this.#presenter.token !== token) return this.status()
    this.#presenter.binding.show(payload.bounds)
    return this.status()
  }

  async setBounds(sender: CanvasIpcSender, surfaceId: string, bounds: CanvasBounds): Promise<void> {
    const presenter = this.#presenter
    if (!presenter || presenter.surfaceId !== surfaceId) return
    const window = this.#windowFor(sender)
    if (!window || window !== presenter.window) return
    presenter.binding.setBounds(bounds)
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
    const presenter = this.#presenter
    if (!presenter || presenter.surfaceId !== surfaceId) return
    const window = this.#windowFor(sender)
    if (!window || window !== presenter.window) return
    presenter.binding.setVisible(visible)
    void this.#publishChatLink(visible)
  }

  /** 旧 surface 卸载后只解除自己的绑定，不能影响接管的新 presenter。 */
  /** 独立画布窗口关闭前把视图停放到隐藏窗口，保持画布会话与页面状态。 */
  async park(_sender: CanvasIpcSender): Promise<void> {
    const presenter = this.#presenter
    if (!presenter) return
    presenter.binding.detach()
    this.#presenter = undefined
    this.#surfaceTokens.delete(presenter.surfaceId)
    this.#chatSessionId = undefined
    void this.#publishChatLink(false)
    this.#moveToParking()
  }

  #moveToParking(): void {
    const view = this.#viewRaw
    if (!view || view.webContents.isDestroyed()) return
    try {
      const parking = this.#parkingWindow()
      parking.contentView.addChildView(view)
      this.#parked = true
    } catch {
      /* the view is gone with its window; the next attach recreates it */
    }
  }

  #unpark(): void {
    if (!this.#parked) return
    this.#parked = false
    const parking = this.#parking
    const view = this.#viewRaw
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
    this.#surfaceTokens.delete(surfaceId)
    const presenter = this.#presenter
    if (!presenter || presenter.surfaceId !== surfaceId) return
    const window = this.#windowFor(sender)
    if (window && window !== presenter.window) return
    presenter.binding.detach()
    this.#presenter = undefined
    this.#chatSessionId = undefined
    void this.#publishChatLink(false)
  }

  async navigate(sender: CanvasIpcSender, mode: CanvasWindowOpenMode): Promise<CanvasWindowStatus> {
    const window = this.#windowFor(sender)
    if (!window) return this.status()
    this.#currentMode = mode
    let url: string
    try {
      url = await this.#ensureStarted()
    } catch (error) {
      this.#viewError = errorMessage(error)
      return this.status()
    }
    const presenter = this.#presenter
    if (!presenter || this.#crashed || !this.#viewApi) {
      const surfaceId = presenter?.surfaceId ?? `auto-${++this.#surfaceSequence}`
      const content = window.isDestroyed() ? { width: 1, height: 1 } : window.getContentBounds()
      return await this.attach(sender, {
        surfaceId,
        bounds: { x: 0, y: 0, width: Math.max(1, content.width), height: Math.max(1, content.height) },
        mode,
        ...(this.#theme === undefined ? {} : { theme: this.#theme }),
      })
    }
    try {
      const pageUrl = canvasPageUrl(url, mode)
      this.#agentChat.reset('画布已重新载入，请稍后重试。')
      await this.#viewApi.loadURL(pageUrl)
      this.#loadedUrl = pageUrl
      this.#viewError = undefined
    } catch (error) {
      const message = errorMessage(error)
      if (!message.includes('ERR_ABORTED')) {
        this.#viewError = message
        this.#options.log?.(`[canvas] 页面加载失败：${message}`)
      }
    }
    const current = this.#presenter
    if (current && !current.binding.detached) {
      current.binding.setVisible(true)
      current.binding.focusWindow()
    }
    return this.status()
  }

  async reload(_sender: CanvasIpcSender): Promise<CanvasWindowStatus> {
    this.#agentChat.reset('画布已重新载入，请稍后重试。')
    this.#viewApi?.reload()
    return this.status()
  }

  async refreshModels(_sender: CanvasIpcSender): Promise<CanvasWindowStatus> {
    if (this.#runtime.state === 'running') await this.#syncModels(true)
    else if (this.#runtime.state === 'stopped') await this.#syncModelsIfNeeded()
    return this.status()
  }

  async setTheme(_sender: CanvasIpcSender, payload: CanvasThemePayload): Promise<void> {
    this.#applyTheme(payload)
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
    const contents = this.#viewRaw?.webContents
    if (!contents || contents.isDestroyed() || sender.isDestroyed()) return false
    if (typeof sender.id === 'number' && typeof contents.id === 'number') return sender.id === contents.id
    return sender === (contents as unknown as CanvasIpcSender)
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
  async openAgentPanel(_sender: CanvasIpcSender, panel: 'agent' | 'plugins'): Promise<void> {
    const owner = this.#presenter?.window
    if (!owner || owner.isDestroyed()) return
    owner.webContents.send('tarness:canvas:agent-panel', panel)
  }

  async pickDirectory(_sender: CanvasIpcSender, request: CanvasPickDirectoryRequest): Promise<CanvasPickDirectoryResult> {
    const owner = this.#presenter?.window
    if (!owner || owner.isDestroyed()) return { canceled: true }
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

  async pickFiles(_sender: CanvasIpcSender, request: CanvasPickFilesRequest): Promise<CanvasPickFilesResult> {
    const owner = this.#presenter?.window
    if (!owner || owner.isDestroyed()) return { canceled: true }
    if (request.directory === true) {
      const pickedDir = await this.pickDirectory(_sender, request.title ? { title: request.title } : {})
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
      this.#destroyView()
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
