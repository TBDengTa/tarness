import { afterEach, describe, expect, it, vi } from 'vitest'
import { canvasWindowState } from './canvasWindowState'
import { dispatchCanvasCommand, registerCanvasCommandHandler } from '../canvas/canvasCommands'

afterEach(() => {
  canvasWindowState.reset()
})

describe('canvasWindowState multi-window support', () => {
  it('keeps workspace and app pins inside the workbench, including extra canvases', () => {
    canvasWindowState.pinNative()
    canvasWindowState.float('canvas:main', 'workspace', 'project-A')
    expect(canvasWindowState.getSnapshot()).toMatchObject({ placement: 'floating', pin: { mode: 'workspace', project: 'project-A' } })
    const other = canvasWindowState.openNativeWindow('new')
    canvasWindowState.float(other, 'app', 'project-B')
    expect(canvasWindowState.getSnapshot().windows[0]?.pin?.mode).toBe('app')
    expect(canvasWindowState.getSnapshot().windows[0]?.mode).toBeUndefined()
    canvasWindowState.setWindowTopmost(other, true)
    expect(canvasWindowState.getSnapshot().windows[0]?.pin).toBeUndefined()
    canvasWindowState.pinMain()
    expect(canvasWindowState.getSnapshot().pin).toBeUndefined()
  })

  it('opens multiple independent canvas windows without disturbing the primary placement', () => {
    canvasWindowState.open()
    canvasWindowState.pinNative({ x: 40, y: 50, width: 1000, height: 700 })
    const first = canvasWindowState.openNativeWindow('new', { x: 80, y: 90, width: 900, height: 640 })
    const second = canvasWindowState.openNativeWindow('choose')
    const snapshot = canvasWindowState.getSnapshot()
    expect(snapshot.placement).toBe('native')
    expect(snapshot.windows.map(entry => entry.id)).toEqual([first, second])
    expect(snapshot.windows[0]?.mode).toBe('new')
    expect(snapshot.windows[1]?.mode).toBe('choose')
    expect(snapshot.windows.every(entry => entry.id !== 'canvas:main')).toBe(true)
  })

  it('closes and toggles topmost per window', () => {
    const id = canvasWindowState.openNativeWindow('recent')
    canvasWindowState.setWindowTopmost(id, true)
    expect(canvasWindowState.getSnapshot().windows[0]?.topmost).toBe(true)
    canvasWindowState.setWindowRect(id, { x: 10, y: 20, width: 800, height: 600 })
    expect(canvasWindowState.getSnapshot().windows[0]?.nativeRect).toEqual({ x: 10, y: 20, width: 800, height: 600 })
    canvasWindowState.closeWindow(id)
    expect(canvasWindowState.getSnapshot().windows).toHaveLength(0)
  })

  it('dispatches canvas commands to a specific window handler', () => {
    const first = vi.fn()
    const second = vi.fn()
    const offFirst = registerCanvasCommandHandler('surface-a', first, 'canvas:a')
    const offSecond = registerCanvasCommandHandler('surface-b', second, 'canvas:b')
    try {
      expect(dispatchCanvasCommand('new', 'canvas:a')).toBe(true)
      expect(first).toHaveBeenCalledWith('new')
      expect(second).not.toHaveBeenCalled()
      // 不指定目标：派发给最近活跃的处理器
      expect(dispatchCanvasCommand('reload')).toBe(true)
      expect(second).toHaveBeenCalledWith('reload')
    } finally {
      offFirst()
      offSecond()
    }
  })
})