/**
 * 画布命令总线：主窗口文件菜单/画布顶部栏/独立画布窗口都通过它定位当前呈现的画布，
 * 不依赖命令从哪个 window 派发。
 */
export type CanvasCommandAction = 'new' | 'choose' | 'recent' | 'reload' | 'models'

type CanvasCommandHandler = (action: CanvasCommandAction) => void

const handlers = new Map<string, CanvasCommandHandler>()
let activeSurfaceId: string | undefined

export function registerCanvasCommandHandler(surfaceId: string, handler: CanvasCommandHandler): () => void {
  handlers.set(surfaceId, handler)
  activeSurfaceId = surfaceId
  return () => {
    if (handlers.get(surfaceId) !== handler) return
    handlers.delete(surfaceId)
    if (activeSurfaceId === surfaceId) {
      const remaining = [...handlers.keys()]
      activeSurfaceId = remaining[remaining.length - 1]
    }
  }
}

export function dispatchCanvasCommand(action: CanvasCommandAction): boolean {
  const handler = activeSurfaceId === undefined ? undefined : handlers.get(activeSurfaceId)
  if (!handler) return false
  handler(action)
  return true
}

export function hasCanvasCommandHandler(): boolean {
  return activeSurfaceId !== undefined && handlers.has(activeSurfaceId)
}
