/**
 * 本次运行内的「无限画布窗口」状态。
 *
 * 画布本体是一个可迁移的 WebContentsView：placement 为 native 时由
 * NativeWindowHost 在独立系统窗口承载，主窗口显示占位；收回/关闭独立窗口后
 * 回到 main。placement/topmost 只在本次应用运行内生效，nativeRect 记在
 * localStorage 供下次 Pin 沿用，不在启动时自动弹出后台窗口。
 */
import type { DockRect } from '../dock/types'

export type CanvasWindowPlacement = 'main' | 'native'

export interface CanvasWindowSnapshot {
  readonly open: boolean
  readonly placement: CanvasWindowPlacement
  readonly topmost: boolean
  readonly nativeRect?: DockRect
}

type Listener = () => void

const RECT_STORAGE_KEY = 'tarness.canvas.window.rect'
const listeners = new Set<Listener>()

function validRect(value: unknown): DockRect | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const numbers = ['x', 'y', 'width', 'height'].map(key => record[key])
  if (!numbers.every(entry => typeof entry === 'number' && Number.isFinite(entry))) return undefined
  const [x, y, width, height] = numbers as number[]
  if (width! < 320 || height! < 240 || Math.abs(x!) > 100_000 || Math.abs(y!) > 100_000) return undefined
  return { x: Math.round(x!), y: Math.round(y!), width: Math.round(width!), height: Math.round(height!) }
}

function readStoredRect(): DockRect | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(RECT_STORAGE_KEY)
    return raw ? validRect(JSON.parse(raw)) : undefined
  } catch {
    return undefined
  }
}

function persistRect(rect: DockRect | undefined): void {
  if (!rect) return
  try {
    globalThis.localStorage?.setItem(RECT_STORAGE_KEY, JSON.stringify(rect))
  } catch {
    /* storage is optional */
  }
}

let snapshot: CanvasWindowSnapshot = {
  open: false,
  placement: 'main',
  topmost: false,
  ...(readStoredRect() === undefined ? {} : { nativeRect: readStoredRect()! }),
}

function emit(): void {
  for (const listener of listeners) listener()
}

function update(next: CanvasWindowSnapshot): void {
  const changed = next.open !== snapshot.open
    || next.placement !== snapshot.placement
    || next.topmost !== snapshot.topmost
    || JSON.stringify(next.nativeRect) !== JSON.stringify(snapshot.nativeRect)
  if (!changed) return
  snapshot = next
  emit()
}

export const canvasWindowState = {
  getSnapshot: (): CanvasWindowSnapshot => snapshot,
  subscribe: (listener: Listener): (() => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  open(): void {
    if (snapshot.open) return
    update({ ...snapshot, open: true })
  },
  close(): void {
    if (!snapshot.open && snapshot.placement === 'main' && !snapshot.topmost) return
    update({ ...snapshot, open: false, placement: 'main', topmost: false })
  },
  pinNative(rect?: DockRect): void {
    const nextRect = validRect(rect) ?? snapshot.nativeRect
    if (nextRect) persistRect(nextRect)
    update({ ...snapshot, open: true, placement: 'native', ...(nextRect === undefined ? {} : { nativeRect: nextRect }) })
  },
  pinMain(): void {
    if (snapshot.placement === 'main' && !snapshot.topmost) return
    update({ ...snapshot, placement: 'main', topmost: false })
  },
  setTopmost(topmost: boolean): void {
    if (topmost) update({ ...snapshot, open: true, placement: 'native', topmost: true })
    else if (snapshot.topmost) update({ ...snapshot, topmost: false })
  },
  setNativeRect(rect: DockRect): void {
    const next = validRect(rect)
    if (!next) return
    persistRect(next)
    update({ ...snapshot, nativeRect: next })
  },
  focusNative(): void {
    if (snapshot.placement !== 'native') return
    globalThis.window?.dispatchEvent(new CustomEvent('omp:canvas-focus'))
  },
  reset(): void {
    if (!snapshot.open && snapshot.placement === 'main' && !snapshot.topmost) return
    update({ ...snapshot, open: false, placement: 'main', topmost: false })
  },
}
