/**
 * 无限画布路由：Tarness 主窗口内的全尺寸宿主。
 *
 * 画布本体是主进程挂在主窗口上的 WebContentsView；这个组件负责工具栏、
 * 把舞台矩形同步给原生视图、在弹窗/菜单遮挡时隐藏视图，并把 Tarness
 * 主题 token 实时推给画布。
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
import {
  CANVAS_THEME_OBSERVED_ATTRIBUTES,
  canvasThemeSignature,
  readCanvasThemePayload,
} from './canvasTheme'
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
    && clip.width >= 1
    && clip.height >= 1
    && !overlayCovers(stage, clip, doc)
  return { bounds, visible }
}

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export interface InfiniteCanvasPageProps {
  onOpenModelConfig?: () => void
  /** 画布在对话旁以分栏/面板形态出现时，仅铺满所在容器，不占用整页。 */
  variant?: 'page' | 'panel'
}

export default function InfiniteCanvasPage({ variant = 'page' }: InfiniteCanvasPageProps) {
  const api = globalThis.ompStudioCanvas as CanvasApi | undefined
  const stageRef = useRef<HTMLDivElement | null>(null)
  const themeRef = useRef<CanvasThemePayload>(readCanvasThemePayload())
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
    let disposed = false
    let attached = false
    let frame = 0
    let lastBoundsKey = ''
    let lastVisible: boolean | undefined
    let overlayRescanTimer: number | undefined
    const stage = stageRef.current
    const view = window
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
      const layout = computeLayout(stage, document, visibilityRef.current)
      const key = `${layout.bounds.x}:${layout.bounds.y}:${layout.bounds.width}:${layout.bounds.height}`
      if (!attached) return
      if (key !== lastBoundsKey) {
        lastBoundsKey = key
        void api.setBounds(layout.bounds).catch((cause) => {
          if (!disposed) setError(describeError(cause))
        })
      }
      if (layout.visible !== lastVisible) {
        lastVisible = layout.visible
        void api.setVisible(layout.visible).catch((cause) => {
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
          return target.matches?.(`${OVERLAY_SELECTOR}, .dock-drag-preview`) ?? false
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
    overlayObserver.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open', 'class', 'style', 'hidden', 'data-overlay'],
    })

    const resyncTheme = (): void => {
      pushTheme(readCanvasThemePayload(document))
    }
    const onVisibilityChange = (): void => {
      resyncTheme()
      schedule()
    }
    const onFocus = (): void => resyncTheme()
    const onResize = (): void => schedule()
    document.addEventListener('visibilitychange', onVisibilityChange)
    view.addEventListener('focus', onFocus)
    view.addEventListener('resize', onResize)

    const themeObserver = new view.MutationObserver(() => {
      pushTheme(readCanvasThemePayload(document))
      schedule()
    })
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [...CANVAS_THEME_OBSERVED_ATTRIBUTES],
    })

    const intent = takeCanvasIntent()
    const initialMode: CanvasWindowOpenMode | undefined = intent?.mode ?? (intent?.newProject ? 'new' : undefined)
    const initialLayout = computeLayout(stage, document, visibilityRef.current)
    const initialTheme = readCanvasThemePayload(document)
    themeRef.current = initialTheme
    themeSignatureRef.current = canvasThemeSignature(initialTheme)

    void api.attach({
      bounds: initialLayout.bounds,
      ...(initialMode === undefined ? {} : { mode: initialMode }),
      theme: initialTheme,
    }).then((next) => {
      if (disposed) {
        void api.setVisible(false).catch(() => undefined)
        return
      }
      attached = true
      if (next) setStatus(next)
      // attach 可能经历画布启动/重载；完成后再补发一次当前主题，避免挂载期间切换的主题被旧 payload 覆盖。
      sendTheme(readCanvasThemePayload(document))
      schedule()
    }).catch((cause) => {
      if (!disposed) setError(describeError(cause))
    })

    const runMode = async (mode: CanvasWindowOpenMode): Promise<void> => {
      if (!api) return
      setBusy(mode)
      setError(undefined)
      try {
        const next = await api.navigate(mode)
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
    const onCommand = (event: Event): void => {
      const detail = (event as CustomEvent<{ action?: string }>).detail
      const action = detail?.action
      if (action === 'new' || action === 'choose' || action === 'recent') void runMode(action)
      else if (action === 'reload') void api.reload().then(next => { if (next && !disposed) setStatus(next) }).catch((cause) => { if (!disposed) setError(describeError(cause)) })
      else if (action === 'models') void api.refreshModels().then(next => { if (next && !disposed) setStatus(next) }).catch((cause) => { if (!disposed) setError(describeError(cause)) })
    }
    view.addEventListener('omp-canvas-intent', onIntent)
    view.addEventListener('omp-canvas-command', onCommand)

    schedule()

    return () => {
      disposed = true
      resizeObserver.disconnect()
      overlayObserver.disconnect()
      themeObserver.disconnect()
      if (overlayRescanTimer !== undefined) view.clearTimeout(overlayRescanTimer)
      view.cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      view.removeEventListener('focus', onFocus)
      view.removeEventListener('resize', onResize)
      view.removeEventListener('omp-canvas-intent', onIntent)
      view.removeEventListener('omp-canvas-command', onCommand)
      void api.setVisible(false).catch(() => undefined)
    }
  }, [api])

  useEffect(() => {
    if (!api) return
    void refreshStatus()
    const timer = window.setInterval(() => {
      if (document.hidden) return
      void refreshStatus()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [api, refreshStatus])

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
