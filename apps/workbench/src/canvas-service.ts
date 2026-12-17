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
import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, dirname, relative, resolve, sep } from 'node:path'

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

import { CanvasEmbedController, type CanvasEmbedView, type CanvasEmbedWindow } from './canvas-service-core.js'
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
  #owner: BrowserWindow | undefined
  #viewRaw: WebContentsView | undefined
  #controller: CanvasEmbedController | undefined
  #currentMode: CanvasOpenMode = 'choose'
  #loadedUrl: string | undefined
  #theme: CanvasThemePayload | undefined
  #viewError: string | undefined
  #attached = false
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
      const owner = this.#owner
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
    const attached = this.#attached && this.#controller !== undefined && !this.#controller.destroyed
    const error = this.#viewError ?? snapshot.error
    return {
      state: snapshot.state,
      ready: snapshot.state === 'running',
      ...(error === undefined ? {} : { error }),
      attached,
      visible: attached ? this.#controller?.visible ?? false : false,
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

  #windowForSender(sender: CanvasIpcSender): BrowserWindow | undefined {
    if (this.#owner && !this.#owner.isDestroyed()) return this.#owner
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

  #createView(owner: BrowserWindow, origin: string): void {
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
      const choice = dialog.showMessageBoxSync(owner, {
        type: 'warning',
        message: zh ? '画布还有修改尚未保存。' : 'The canvas has unsaved changes.',
        detail: zh ? '可以返回画布等待保存，或放弃未保存的修改。' : 'Stay to let it save, or discard the unsaved changes.',
        buttons: zh ? ['返回画布', '放弃修改并离开'] : ['Stay', 'Discard and leave'],
        defaultId: 0,
        cancelId: 0,
      })
      if (choice === 1) event.preventDefault()
    })
    contents.on('render-process-gone', () => {
      this.#crashed = true
      this.#options.log?.('[canvas] 画布渲染进程退出，下次打开会重新载入')
      if (this.#controller) {
        this.#controller.hide()
      }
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

    const embedWindow: CanvasEmbedWindow = {
      getContentSize: () => {
        if (owner.isDestroyed()) return { width: 1, height: 1 }
        const bounds = owner.getContentBounds()
        return { width: bounds.width, height: bounds.height }
      },
      attachView: () => owner.contentView.addChildView(view),
      detachView: () => owner.contentView.removeChildView(view),
      subscribeResize: (listener) => {
        owner.on('resize', listener)
        return () => owner.removeListener('resize', listener)
      },
      subscribeClosed: (listener) => {
        owner.once('closed', listener)
        return () => owner.removeListener('closed', listener)
      },
      focus: () => {
        if (owner.isDestroyed()) return
        if (!owner.isVisible()) owner.show()
        owner.focus()
      },
      isDestroyed: () => owner.isDestroyed(),
    }
    const embedView = this.#embedViewFor(view)
    view.setBackgroundColor(this.#backgroundColor())
    this.#owner = owner
    this.#viewRaw = view
    this.#controller = new CanvasEmbedController(embedWindow, embedView)
    this.#crashed = false
    owner.once('closed', () => {
      if (this.#owner !== owner) return
      this.#owner = undefined
      this.#viewRaw = undefined
      this.#controller = undefined
      this.#attached = false
      this.#loadedUrl = undefined
    })
  }

  #backgroundColor(): string {
    const color = this.#theme?.tokens.bg?.trim()
    return color && /^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff'
  }

  #applyTheme(payload: CanvasThemePayload): void {
    this.#theme = payload
    if (this.#controller) {
      this.#controller.setBackgroundColor(this.#backgroundColor())
      this.#controller.send(CANVAS_INTERNAL_IPC_CHANNELS.theme, payload)
    }
  }

  #destroyView(): void {
    this.#closing = true
    this.#agentChat.reset('画布已重新载入，请稍后重试。')
    try {
      this.#controller?.destroy()
    } catch {
      /* ignore */
    }
    this.#controller = undefined
    this.#viewRaw = undefined
    this.#owner = undefined
    this.#attached = false
    this.#loadedUrl = undefined
    this.#closing = false
  }

  async attach(sender: CanvasIpcSender, payload: CanvasAttachPayload): Promise<CanvasWindowStatus> {
    const owner = this.#windowForSender(sender)
    if (!owner) return this.status()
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
    if (this.#owner !== owner || !this.#controller || this.#crashed || !this.#viewRaw || this.#viewRaw.webContents.isDestroyed()) {
      this.#destroyView()
      this.#createView(owner, new URL(url).origin)
    }
    const controller = this.#controller
    if (!controller) return this.status()
    if (payload.theme) this.#applyTheme(this.#theme ?? payload.theme)
    controller.setBounds(payload.bounds)
    const shouldLoad = payload.mode !== undefined || this.#loadedUrl === undefined
    if (shouldLoad) {
      const mode = this.#currentMode
      this.#agentChat.reset('画布已重新载入，请稍后重试。')
      try {
        await controller.loadURL(canvasPageUrl(url, mode))
        this.#loadedUrl = canvasPageUrl(url, mode)
        this.#viewError = undefined
      } catch (error) {
        const message = errorMessage(error)
        if (!message.includes('ERR_ABORTED')) {
          this.#viewError = message
          this.#options.log?.(`[canvas] 页面加载失败：${message}`)
        }
      }
    }
    this.#attached = true
    controller.show(payload.bounds)
    return this.status()
  }

  async setBounds(_sender: CanvasIpcSender, bounds: CanvasBounds): Promise<void> {
    this.#controller?.setBounds(bounds)
  }

  async setVisible(_sender: CanvasIpcSender, visible: boolean): Promise<void> {
    if (!this.#controller) return
    if (visible) this.#controller.setVisible(true)
    else this.#controller.hide()
  }

  async navigate(sender: CanvasIpcSender, mode: CanvasWindowOpenMode): Promise<CanvasWindowStatus> {
    const owner = this.#windowForSender(sender)
    if (!owner) return this.status()
    this.#currentMode = mode
    let url: string
    try {
      url = await this.#ensureStarted()
    } catch (error) {
      this.#viewError = errorMessage(error)
      return this.status()
    }
    if (!this.#controller || this.#crashed) return await this.attach(sender, {
      bounds: { x: 0, y: 0, width: Math.max(1, owner.getContentBounds().width), height: Math.max(1, owner.getContentBounds().height) },
      mode,
      ...(this.#theme === undefined ? {} : { theme: this.#theme }),
    })
    try {
      const pageUrl = canvasPageUrl(url, mode)
      this.#agentChat.reset('画布已重新载入，请稍后重试。')
      await this.#controller.loadURL(pageUrl)
      this.#loadedUrl = pageUrl
      this.#viewError = undefined
    } catch (error) {
      const message = errorMessage(error)
      if (!message.includes('ERR_ABORTED')) {
        this.#viewError = message
        this.#options.log?.(`[canvas] 页面加载失败：${message}`)
      }
    }
    this.#attached = true
    this.#controller.setVisible(true)
    this.#controller.focusWindow()
    return this.status()
  }

  async reload(_sender: CanvasIpcSender): Promise<CanvasWindowStatus> {
    this.#agentChat.reset('画布已重新载入，请稍后重试。')
    this.#controller?.reload()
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
    const owner = this.#owner
    if (!owner || owner.isDestroyed()) return
    owner.webContents.send('tarness:canvas:agent-panel', panel)
  }

  async pickDirectory(_sender: CanvasIpcSender, request: CanvasPickDirectoryRequest): Promise<CanvasPickDirectoryResult> {
    const owner = this.#owner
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
    const owner = this.#owner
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
    this.#agentChat.dispose()
    await this.#runtime.stop()
    this.#mcpRegistered = false
    this.#mcpUrl = undefined
    try {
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
