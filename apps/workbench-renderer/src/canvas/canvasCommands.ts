/**
 * 画布命令总线：主窗口文件菜单/画布顶部栏/独立画布窗口都通过它定位画布，
 * 不依赖命令从哪个 window 派发。
 *
 * 同时打开多个画布窗口时，每个窗口里的 InfiniteCanvasPage 都会注册自己的处理器；
 * 窗口内的菜单通过 `target`（窗口 id）精确派发给自己的画布，主窗口菜单则派发给
 * 最近活跃的画布。
 */
export type CanvasCommandAction = import('../../../workbench/src/canvas-service-shared').CanvasWindowOpenMode | 'reload' | 'models'

type CanvasCommandHandler = (action: CanvasCommandAction) => void

interface CanvasCommandEntry {
  readonly handler: CanvasCommandHandler
  readonly target: string | undefined
}

const handlers = new Map<string, CanvasCommandEntry>()
let activeSurfaceId: string | undefined

export function registerCanvasCommandHandler(surfaceId: string, handler: CanvasCommandHandler, target?: string): () => void {
  handlers.set(surfaceId, { handler, target })
  activeSurfaceId = surfaceId
  return () => {
    if (handlers.get(surfaceId)?.handler !== handler) return
    handlers.delete(surfaceId)
    if (activeSurfaceId === surfaceId) {
      const remaining = [...handlers.keys()]
      activeSurfaceId = remaining[remaining.length - 1]
    }
  }
}

export function dispatchCanvasCommand(action: CanvasCommandAction, target?: string): boolean {
  if (target !== undefined) {
    for (const entry of handlers.values()) {
      if (entry.target === target) {
        entry.handler(action)
        return true
      }
    }
  }
  const entry = activeSurfaceId === undefined ? undefined : handlers.get(activeSurfaceId)
  if (!entry) return false
  entry.handler(action)
  return true
}

export function hasCanvasCommandHandler(target?: string): boolean {
  if (target !== undefined) {
    for (const entry of handlers.values()) if (entry.target === target) return true
  }
  return activeSurfaceId !== undefined && handlers.has(activeSurfaceId)
}