/**
 * 本次运行内的「无限画布窗口」状态。
 *
 * 主画布窗口由 open / placement 表示（placement 为 native 时由 NativeWindowHost
 * 在独立系统窗口承载，主窗口显示占位）；除此之外还可以再开任意多个独立画布
 * 窗口（windows），每个窗口持有自己的画布视图与项目，由主进程按 surface 分别
 * 承载 WebContentsView。所有窗口只在本次应用运行内生效，nativeRect 记在
 * localStorage 供下次 Pin 沿用，不在启动时自动弹出后台窗口。
 */
import type { DockRect } from '../dock/types'
import type { CanvasWindowOpenMode } from '../../../workbench/src/canvas-service-shared'

export type CanvasWindowPlacement = 'main' | 'native' | 'floating'
export type CanvasPin = { mode: 'app' | 'workspace' | 'none'; project: string | undefined }

export interface CanvasNativeWindowEntry {
  readonly id: string
  /** 新窗口打开时使用的画布模式（新建项目 / 最近编辑 / 选择已有）。 */
  readonly mode?: CanvasWindowOpenMode
  readonly topmost: boolean
  readonly nativeRect?: DockRect
  /** 建窗序号：用于给新窗口做层叠错位。 */
  readonly slot: number
  readonly pin?: CanvasPin | undefined
}

export interface CanvasWindowSnapshot {
  readonly open: boolean
  readonly pin?: CanvasPin | undefined
  readonly placement: CanvasWindowPlacement
  readonly topmost: boolean
  readonly nativeRect?: DockRect
  /** 额外的独立画布窗口（每个窗口一个独立画布视图）。 */
  readonly windows: ReadonlyArray<CanvasNativeWindowEntry>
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

const storedRect = readStoredRect()
let extraSequence = 0
let snapshot: CanvasWindowSnapshot = {
  open: false,
  placement: 'main',
  topmost: false,
  ...(storedRect === undefined ? {} : { nativeRect: storedRect }),
  windows: [],
}

function emit(): void {
  for (const listener of listeners) listener()
}

function update(next: CanvasWindowSnapshot): void {
  const changed = next.pin !== snapshot.pin || next.open !== snapshot.open
    || next.placement !== snapshot.placement
    || next.topmost !== snapshot.topmost
    || JSON.stringify(next.nativeRect) !== JSON.stringify(snapshot.nativeRect)
    || JSON.stringify(next.windows) !== JSON.stringify(snapshot.windows)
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
    update({ ...snapshot, open: false, placement: 'main', pin: undefined, topmost: false })
  },
  float(id: string, mode: CanvasPin['mode'], project: string | undefined): void {
    const pin = { mode, project }
    if (id === 'canvas:main') {
      update({ ...snapshot, open: true, placement: 'floating', pin, topmost: false })
    } else {
      update({ ...snapshot, windows: snapshot.windows.map(entry => entry.id === id ? { id, slot: entry.slot, ...(entry.nativeRect ? { nativeRect: entry.nativeRect } : {}), pin, topmost: false } : entry) })
    }
  },
  pinNative(rect?: DockRect): void {
    const nextRect = validRect(rect) ?? snapshot.nativeRect
    if (nextRect) persistRect(nextRect)
    update({ ...snapshot, open: true, placement: 'native', pin: undefined, ...(nextRect === undefined ? {} : { nativeRect: nextRect }) })
  },
  pinMain(): void {
    if (snapshot.placement === 'main' && !snapshot.topmost) return
    update({ ...snapshot, placement: 'main', pin: undefined, topmost: false })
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
  openWorkspaceCanvas(mode: CanvasWindowOpenMode = 'new'): string {
    const id = `canvas:w${++extraSequence}`
    update({ ...snapshot, windows: [...snapshot.windows, {
      id, mode, topmost: false, slot: snapshot.windows.length,
      pin: { mode: 'none', project: undefined },
    }] })
    return id
  },
  // Moving a surface into a split remounts its portal. Only create the project once.
  takeWorkspaceMode(id: string): CanvasWindowOpenMode | undefined {
    const entry = snapshot.windows.find(item => item.id === id)
    if (!entry?.pin || !entry.mode) return undefined
    const { mode, ...rest } = entry
    update({ ...snapshot, windows: snapshot.windows.map(item => item === entry ? rest : item) })
    return mode
  },
  /** 新开一个独立的画布窗口（可同时打开多个，各自停留在不同画布项目）。 */
  openNativeWindow(mode?: CanvasWindowOpenMode, rect?: DockRect): string {
    const slot = snapshot.windows.length + (snapshot.placement === 'native' ? 1 : 0)
    const id = `canvas:w${++extraSequence}`
    const nextRect = validRect(rect)
    update({
      ...snapshot,
      windows: [
        ...snapshot.windows,
        { id, topmost: false, slot, ...(mode === undefined ? {} : { mode }), ...(nextRect === undefined ? {} : { nativeRect: nextRect }) },
      ],
    })
    return id
  },
  closeWindow(id: string): void {
    if (!snapshot.windows.some(entry => entry.id === id)) return
    update({ ...snapshot, windows: snapshot.windows.filter(entry => entry.id !== id) })
  },
  setWindowTopmost(id: string, topmost: boolean): void {
    update({
      ...snapshot,
      windows: snapshot.windows.map(entry => entry.id === id ? { ...entry, pin: undefined, topmost } : entry),
    })
  },
  setWindowRect(id: string, rect: DockRect): void {
    const next = validRect(rect)
    if (!next) return
    update({
      ...snapshot,
      windows: snapshot.windows.map(entry => entry.id === id ? { ...entry, nativeRect: next } : entry),
    })
  },
  focusNative(id?: string): void {
    if (id === undefined && snapshot.placement !== 'native') return
    globalThis.window?.dispatchEvent(new CustomEvent('omp:canvas-focus', { detail: { id: id ?? 'canvas:main' } }))
  },
  reset(): void {
    if (!snapshot.open && snapshot.placement === 'main' && !snapshot.topmost && snapshot.windows.length === 0) return
    update({ ...snapshot, open: false, placement: 'main', topmost: false, windows: [] })
  },
}