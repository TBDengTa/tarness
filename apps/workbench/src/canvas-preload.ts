/**
 * 画布 WebContentsView 的专用 preload（沙箱、contextIsolation）。
 *
 * 只暴露最小宿主桥 `window.__tarnessCanvasHost`，再通过
 * `contextBridge.executeInMainWorld` 把集成脚本注入画布页面主世界。
 * 不向画布开放 Node、IPC 任意通道或本地路径读取。
 */

import { contextBridge, ipcRenderer, webUtils } from 'electron'

import { installCanvasIntegration } from './canvas-integration.js'
import {
  CANVAS_INTERNAL_IPC_CHANNELS,
  type CanvasBootstrap,
  type CanvasHostBridge,
  type CanvasPickDirectoryResult,
  type CanvasPickFilesResult,
  type CanvasThemePayload,
} from './canvas-service-shared.js'

const hostBridge: CanvasHostBridge = {
  identity: (client, project, title) => ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.identity, [client, project, title]),
  bootstrap(): Promise<CanvasBootstrap> {
    return ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.bootstrap) as Promise<CanvasBootstrap>
  },
  pickDirectory(input): Promise<CanvasPickDirectoryResult> {
    return ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.pickDirectory, input ?? {}) as Promise<CanvasPickDirectoryResult>
  },
  pickFiles(input): Promise<CanvasPickFilesResult> {
    return ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.pickFiles, input ?? {}) as Promise<CanvasPickFilesResult>
  },
  subscribeTheme(listener: (payload: CanvasThemePayload) => void): () => void {
    if (typeof listener !== 'function') return () => undefined
    const wrapped = (_event: unknown, payload: unknown): void => {
      try {
        listener(payload as CanvasThemePayload)
      } catch (error) {
        console.error('[tarness] canvas theme listener failed', error)
      }
    }
    ipcRenderer.on(CANVAS_INTERNAL_IPC_CHANNELS.theme, wrapped)
    return () => {
      ipcRenderer.removeListener(CANVAS_INTERNAL_IPC_CHANNELS.theme, wrapped)
    }
  },
  workspaceDirectory(): Promise<string | undefined> {
    return ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.workspaceDirectory) as Promise<string | undefined>
  },
  openAgentPanel(panel): Promise<void> {
    return ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.openAgentPanel, panel) as Promise<void>
  },
  subscribeAgentCommand(listener) {
    if (typeof listener !== 'function') return () => undefined
    const wrapped = (_event: unknown, payload: unknown): void => {
      const request = payload as { id?: unknown; command?: unknown } | undefined
      if (!request || typeof request.id !== 'string' || !request.command) return
      const id = request.id
      const command = request.command as Parameters<typeof listener>[0]['command']
      Promise.resolve()
        .then(() => listener({ id, command }))
        .then((result) => {
          const normalized = result && typeof result === 'object'
            ? result
            : { ok: false, error: '画布 Agent 返回了无法识别的结果。' }
          return ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.agentCommandResult, { id, result: normalized })
        })
        .catch((error) => {
          console.error('[tarness] canvas agent command failed', error)
          return ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.agentCommandResult, {
            id,
            result: { ok: false, error: '画布 Agent 操作失败，请稍后重试。' },
          })
        })
        .catch(() => undefined)
    }
    ipcRenderer.on(CANVAS_INTERNAL_IPC_CHANNELS.agentCommand, wrapped)
    return () => {
      ipcRenderer.removeListener(CANVAS_INTERNAL_IPC_CHANNELS.agentCommand, wrapped)
    }
  },
  reportAgentSnapshot(snapshot) {
    return ipcRenderer.invoke(CANVAS_INTERNAL_IPC_CHANNELS.agentSnapshot, snapshot)
      .then(() => undefined)
      .catch((error) => {
        console.error('[tarness] canvas agent snapshot failed', error)
      })
  },
  getPathForFile(file: File): string | null {
    try {
      return webUtils.getPathForFile(file) || null
    } catch {
      return null
    }
  },
}

contextBridge.exposeInMainWorld('__tarnessCanvasHost', hostBridge)

function injectIntegration(): void {
  try {
    contextBridge.executeInMainWorld({ func: installCanvasIntegration })
  } catch (error) {
    console.error('[tarness] 注入画布集成脚本失败', error)
  }
}

// 尽早注入主世界脚本：既能在页面模块读取 localStorage 前挂接配置标签重写，也保留 DOMContentLoaded 后挂载样式/观察器的逻辑。
injectIntegration()
const targetDocument = (globalThis as { document?: { readyState?: string; addEventListener?: Function } }).document
if (targetDocument?.readyState === 'loading' && typeof targetDocument.addEventListener === 'function') {
  targetDocument.addEventListener('DOMContentLoaded', injectIntegration, { once: true })
}
