/**
 * 无限画布舞台宿主：可挂在主窗口路由，也可挂在 NativeWindowHost 的独立窗口 surface。
 *
 * 画布本体是主进程持有的单一 WebContentsView；这个组件只负责按所在 surface
 * 的舞台矩形上报 bounds/显隐，并在菜单/弹窗遮挡时隐藏原生视图。窗口迁移由主进程
 * 重新绑定视图完成，组件卸载只 detach 自己的 surfaceId。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type {
  CanvasBounds,
  CanvasThemePayload,
  CanvasWindowOpenMode,
  CanvasWindowStatus,
} from '../../../workbench/src/canvas-service-shared'
import { BrandMark, Icon } from '../icons'
import { takeCanvasIntent } from '../pageIntents'
import { useSurfaceDocument, surfaceWindow } from '../dock/SurfaceContext'
import {
  CANVAS_THEME_OBSERVED_ATTRIBUTES,
  canvasThemeSignature,
  readCanvasThemePayload,
} from './canvasTheme'
import { canvasWindowState } from '../workbench/canvasWindowState'
import { registerCanvasCommandHandler } from './canvasCommands'
import './canvas.css'

type CanvasApi = NonNullable<typeof globalThis.ompStudioCanvas>
type BusyAction = CanvasWindowOpenMode | 'reload' | 'models'

const OVERLAY_SELECTOR = [
  "[role='menu']",
  '.menu',
  '.menu-popover',
  '.app-select-popup',
  '.popover',
  'dialog[open]',
  '.cnv-dialog[open]',
  '[data-dock-modal]',
  '.modal-backdrop',
  "[role='dialog']",
  '[data-overlay]',
  '.dock-float:not(.dock-native-float)',
].join(', ')

interface Rectangle {
  x: number
  y: number
  width: number
  height: number
}

function intersect(first: Rectangle, second: Rectangle): Rectangle {
  const x = Math.max(first.x, second.x)
  const y = Math.max(first.y, second.y)
  return {
    x,
    y,
    width: Math.max(0, Math.min(first.x + first.width, second.x + second.width) - x),
    height: Math.max(0, Math.min(first.y + first.height, second.y + second.height) - y),
  }
}

function overlayCovers(stage: HTMLElement, stageRect: Rectangle, doc: Document): boolean {
  const view = doc.defaultView
  if (!view) return false
  for (const overlay of doc.querySelectorAll(OVERLAY_SELECTOR)) {
    if (overlay.contains(stage) || stage.contains(overlay)) continue
    if (overlay.classList.contains('dock-float')) {
      const own = stage.closest('.dock-float')
      if (own && Number(view.getComputedStyle(own).zIndex) >= Number(view.getComputedStyle(overlay).zIndex)) continue
    }
    const style = view.getComputedStyle(overlay)
    const isAppearing = typeof style.animationName === 'string'
      && style.animationName.length > 0
      && style.animationName !== 'none'
    // 菜单入场动画第一帧 opacity 为 0，此时仍应视为遮挡层。
    if (style.display === 'none' || style.visibility === 'hidden' || (style.opacity === '0' && !isAppearing)) continue
    const rect = overlay.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const overlap = intersect(stageRect, { x: rect.x, y: rect.y, width: rect.width, height: rect.height })
    if (overlap.width > 0 && overlap.height > 0) return true
  }
  return false
}

function computeLayout(stage: HTMLElement, doc: Document, uiVisible: boolean): { bounds: CanvasBounds; visible: boolean } {
  const view = doc.defaultView
  const rect = stage.getBoundingClientRect()
  const viewport: Rectangle = { x: 0, y: 0, width: view?.innerWidth ?? rect.width, height: view?.innerHeight ?? rect.height }
  const clip = intersect({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }, viewport)
  const bounds: CanvasBounds = {
    x: Math.max(0, Math.floor(clip.x)),
    y: Math.max(0, Math.floor(clip.y)),
    width: Math.max(1, Math.floor(clip.width)),
    height: Math.max(1, Math.floor(clip.height)),
  }
  const visible = uiVisible
    && stage.isConnected
    && !doc.hidden
    && !doc.body.classList.contains('dock-resizing')
    && !doc.body.classList.contains('dock-dragging')
    && clip.width >= 1
    && clip.height >= 1
    && !overlayCovers(stage, clip, doc)
  return { bounds, visible }
}

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export interface InfiniteCanvasPageProps {
  chatSessionId?: string | undefined
  onOpenModelConfig?: () => void
  /** 兼容旧样式：page 铺满宿主，panel 铺满所在容器。 */
  variant?: 'page' | 'panel'
  /** 独立画布窗口携带的初始模式（新建项目 / 最近编辑 / 选择已有）。 */
  initialMode?: CanvasWindowOpenMode | undefined
  /** 多画布窗口时用于把顶部栏菜单命令精确派发到本窗口的画布。 */
  commandTarget?: string | undefined
}

export default function InfiniteCanvasPage({ variant = 'page', chatSessionId, initialMode: initialModeProp, commandTarget }: InfiniteCanvasPageProps) {
  const api = globalThis.ompStudioCanvas as CanvasApi | undefined
  const surfaceDocument = useSurfaceDocument()
  const surfaceIdRef = useRef<string | undefined>(undefined)
  if (surfaceIdRef.current === undefined) surfaceIdRef.current = commandTarget ?? 'canvas:main'
  const surfaceId = surfaceIdRef.current
  const stageRef = useRef<HTMLDivElement | null>(null)
  const themeRef = useRef<CanvasThemePayload>(readCanvasThemePayload(surfaceDocument))
  const themeSignatureRef = useRef<string>(canvasThemeSignature(themeRef.current))
  const visibilityRef = useRef(true)
  const [status, setStatus] = useState<CanvasWindowStatus | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState<BusyAction | undefined>(undefined)

  const refreshStatus = useCallback(async () => {
    if (!api) return
    try {
      const next = await api.status()
      if (next) setStatus(next)
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [api])

  useLayoutEffect(() => {
    if (!api) return
    const doc = surfaceDocument
    const view = surfaceWindow(doc)
    let disposed = false
    let attached = false
    let frame = 0
    let lastBoundsKey = ''
    let lastVisible: boolean | undefined
    let overlayRescanTimer: number | undefined
    const stage = stageRef.current
    if (!stage) return

    const sendTheme = (payload: CanvasThemePayload): void => {
      themeRef.current = payload
      themeSignatureRef.current = canvasThemeSignature(payload)
      void api.setTheme(payload).catch((cause) => {
        if (!disposed) setError(describeError(cause))
      })
    }

    const pushTheme = (payload: CanvasThemePayload): void => {
      themeRef.current = payload
      const signature = canvasThemeSignature(payload)
      if (signature === themeSignatureRef.current) return
      sendTheme(payload)
    }

    const measure = (): void => {
      frame = 0
      if (disposed) return
      const layout = computeLayout(stage, doc, visibilityRef.current)
      const key = layout.bounds.x + ':' + layout.bounds.y + ':' + layout.bounds.width + ':' + layout.bounds.height
      if (!attached) return
      if (key !== lastBoundsKey) {
        lastBoundsKey = key
        void api.setBounds(surfaceId, layout.bounds).catch((cause) => {
          if (!disposed) setError(describeError(cause))
        })
      }
      if (layout.visible !== lastVisible) {
        lastVisible = layout.visible
        void api.setVisible(surfaceId, layout.visible).catch((cause) => {
          if (!disposed) setError(describeError(cause))
        })
      }
    }

    const schedule = (): void => {
      if (disposed || frame !== 0) return
      frame = view.requestAnimationFrame(measure)
    }

    const resizeObserver = new view.ResizeObserver(schedule)
    for (let element: HTMLElement | null = stage; element; element = element.parentElement) {
      resizeObserver.observe(element)
    }

    const overlayObserver = new view.MutationObserver((records) => {
      const relevant = records.some((record) => {
        if (record.type === 'attributes') {
          const target = record.target as Element
          if (target === doc.body || target === stage.closest(".canvas-app-float")) return true
          return target.matches?.(OVERLAY_SELECTOR + ', .dock-drag-preview') ?? false
        }
        return [...record.addedNodes, ...record.removedNodes].some((node) => {
          if (!(node instanceof view.Element)) return false
          return node.contains(stage)
            || node.matches(OVERLAY_SELECTOR)
            || (node.childElementCount > 0 && node.querySelector(OVERLAY_SELECTOR) !== null)
        })
      })
      if (!relevant) return
      schedule()
      // 弹层可能有入场动画/延迟挂载，动画结束后再复测一次。
      if (overlayRescanTimer !== undefined) view.clearTimeout(overlayRescanTimer)
      overlayRescanTimer = view.setTimeout(() => {
        overlayRescanTimer = undefined
        schedule()
      }, 240)
    })
    overlayObserver.observe(doc.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open', 'class', 'style', 'hidden', 'data-overlay'],
    })

    const resyncTheme = (): void => {
      pushTheme(readCanvasThemePayload(doc))
    }
    const onVisibilityChange = (): void => {
      resyncTheme()
      schedule()
    }
    const onFocus = (): void => resyncTheme()
    const onResize = (): void => schedule()
    doc.addEventListener('visibilitychange', onVisibilityChange)
    view.addEventListener('focus', onFocus)
    view.addEventListener('resize', onResize)
    doc.addEventListener('scroll', schedule, true)

    const themeObserver = new view.MutationObserver(() => {
      pushTheme(readCanvasThemePayload(doc))
      schedule()
    })
    themeObserver.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: [...CANVAS_THEME_OBSERVED_ATTRIBUTES],
    })

    // 新开的独立画布窗口自带模式，不消费主窗口的一次性 intent，避免抢走主窗口要打开的画布。
    const intent = !commandTarget && initialModeProp === undefined ? takeCanvasIntent() : undefined
    const initialMode: CanvasWindowOpenMode | undefined = initialModeProp ?? (commandTarget ? canvasWindowState.takeWorkspaceMode(commandTarget) : undefined) ?? intent?.mode ?? (intent?.newProject ? 'new' : undefined)
    const initialLayout = computeLayout(stage, doc, visibilityRef.current)
    const initialTheme = readCanvasThemePayload(doc)
    themeRef.current = initialTheme
    themeSignatureRef.current = canvasThemeSignature(initialTheme)
    // A floating surface renders inside a child window (portal), but its IPC comes from
    // the main window's preload, so name the host window explicitly.
    let windowKey: string | undefined
    try {
      windowKey = new URL(doc.URL).searchParams.get('dockHost') ?? undefined
    } catch {
      windowKey = undefined
    }

    void api.attach({
      surfaceId,
      bounds: initialLayout.bounds,
      ...(chatSessionId ? { chatSessionId } : {}),
      ...(initialMode === undefined ? {} : { mode: initialMode }),
      ...(windowKey === undefined ? {} : { windowKey }),
      theme: initialTheme,
    }).then((next) => {
      // Cleanup already detached this surface. A later surface may now own the view.
      if (disposed) return
      attached = true
      if (next) setStatus(next)
      // attach 可能经历画布启动/重载；完成后再补发一次当前主题，避免挂载期间切换的主题被旧 payload 覆盖。
      sendTheme(readCanvasThemePayload(doc))
      schedule()
    }).catch((cause) => {
      if (!disposed) setError(describeError(cause))
    })

    const runMode = async (mode: CanvasWindowOpenMode): Promise<void> => {
      if (!api) return
      setBusy(mode)
      setError(undefined)
      try {
        const next = await api.navigate(mode, surfaceId)
        if (next) setStatus(next)
      } catch (cause) {
        setError(describeError(cause))
      } finally {
        setBusy(undefined)
      }
    }
    const onIntent = (): void => {
      const nextIntent = takeCanvasIntent()
      const mode = nextIntent?.mode ?? (nextIntent?.newProject ? 'new' : undefined)
      if (!mode) return
      void runMode(mode)
    }
    const handleAction = (action: string | undefined): void => {
      if (action === 'new' || action === 'choose' || action === 'recent') void runMode(action)
      else if (action?.startsWith('project:')) void runMode(action as CanvasWindowOpenMode)
      else if (action === 'reload') void api.reload().then(next => { if (next && !disposed) setStatus(next) }).catch((cause) => { if (!disposed) setError(describeError(cause)) })
      else if (action === 'models') void api.refreshModels().then(next => { if (next && !disposed) setStatus(next) }).catch((cause) => { if (!disposed) setError(describeError(cause)) })
    }
    const onCommand = (event: Event): void => {
      const detail = (event as CustomEvent<{ action?: string }>).detail
      handleAction(detail?.action)
    }
    const unregisterCommands = registerCanvasCommandHandler(surfaceId, handleAction, commandTarget)
    view.addEventListener('omp-canvas-intent', onIntent)
    view.addEventListener('omp-canvas-command', onCommand)

    schedule()

    return () => {
      disposed = true
      unregisterCommands()
      resizeObserver.disconnect()
      overlayObserver.disconnect()
      themeObserver.disconnect()
      if (overlayRescanTimer !== undefined) view.clearTimeout(overlayRescanTimer)
      view.cancelAnimationFrame(frame)
      doc.removeEventListener('visibilitychange', onVisibilityChange)
      view.removeEventListener('focus', onFocus)
      view.removeEventListener('resize', onResize)
      doc.removeEventListener('scroll', schedule, true)
      view.removeEventListener('omp-canvas-intent', onIntent)
      view.removeEventListener('omp-canvas-command', onCommand)
      // Keep a live page when its host moves between an app frame and a desktop window.
      const moving = canvasWindowState.getSnapshot().windows.some(entry => entry.id === surfaceId)
      if (moving && api.park) void api.park(surfaceId).catch(() => undefined)
      else void api.detach(surfaceId).catch(() => undefined)
    }
  }, [api, chatSessionId, commandTarget, initialModeProp, surfaceDocument, surfaceId])

  useEffect(() => {
    if (!api) return
    const view = surfaceWindow(surfaceDocument)
    void refreshStatus()
    const timer = view.setInterval(() => {
      if (surfaceDocument.hidden) return
      void refreshStatus()
    }, 2000)
    return () => view.clearInterval(timer)
  }, [api, refreshStatus, surfaceDocument])

  const state = status?.state ?? 'stopped'
  const displayedError = error ?? status?.error

  return (
    <div className={`canvas-host canvas-host-${variant}`} data-canvas-state={state} data-canvas-busy={busy ?? undefined}>
      {displayedError === undefined ? null : (
        <div className="canvas-host-error" role="alert">
          <Icon name="alert" />
          <span>{displayedError}</span>
        </div>
      )}

      <div className="canvas-host-stage" ref={stageRef} data-embedded="true">
        {api === undefined ? (
          <div className="canvas-host-placeholder">
            <BrandMark size={40} />
            <strong>无限画布需要 Tarness 桌面端</strong>
            <span>当前渲染环境没有桌面画布接口，请在 Tarness 桌面应用中打开本页。</span>
          </div>
        ) : state === 'starting' || state === 'stopped' ? (
          <div className="canvas-host-placeholder">
            <span className="canvas-host-spinner is-large" aria-hidden="true" />
            <span>正在准备无限画布…</span>
          </div>
        ) : null}
      </div>
    </div>
  )
}
