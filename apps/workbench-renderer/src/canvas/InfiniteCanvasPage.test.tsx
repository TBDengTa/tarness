import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CanvasAttachPayload, CanvasWindowStatus } from '../../../workbench/src/canvas-service-shared'
import { setCanvasIntent, takeCanvasIntent } from '../pageIntents'
import InfiniteCanvasPage from './InfiniteCanvasPage'

const runningStatus: CanvasWindowStatus = {
  state: 'running',
  ready: true,
  attached: true,
  visible: true,
  modelSync: {
    state: 'synced',
    providerCount: 2,
    modelCount: 5,
    skipped: ['Disabled：渠道已停用'],
    syncedAt: 123,
  },
}

function rect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({}),
  } as DOMRect
}

function createApi(overrides: Partial<CanvasWindowStatus> = {}) {
  const status: CanvasWindowStatus = { ...runningStatus, ...overrides }
  return {
    status: vi.fn(async () => status),
    attach: vi.fn(async (_payload: CanvasAttachPayload) => status),
    setBounds: vi.fn(async (_surfaceId: string, _bounds: CanvasAttachPayload['bounds']) => undefined),
    setVisible: vi.fn(async (_surfaceId: string, _visible: boolean) => undefined),
    detach: vi.fn(async (_surfaceId: string) => undefined),
    navigate: vi.fn(async () => status),
    reload: vi.fn(async () => status),
    refreshModels: vi.fn(async () => status),
    setTheme: vi.fn(async () => undefined),
  }
}

beforeEach(() => {
  takeCanvasIntent()
  document.documentElement.setAttribute('data-theme', 'light')
  document.documentElement.style.setProperty('--bg', '#fbfbfc')
  document.documentElement.style.setProperty('--surface', '#ffffff')
  document.documentElement.style.setProperty('--accent', '#6e56cf')
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
    return setTimeout(() => callback(performance.now()), 0)
  }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: ReturnType<typeof setTimeout>) => {
    clearTimeout(id)
  }))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('canvas-host-stage')) return rect(0, 0, 800, 600)
    if (this.getAttribute('role') === 'menu') return rect(0, 50, 240, 180)
    return rect(0, 0, 0, 0)
  })
})

afterEach(() => {
  cleanup()
  delete (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('style')
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('InfiniteCanvasPage', () => {
  it('attaches the embedded canvas with stage bounds and pushes theme tokens', async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const openModels = vi.fn()
    render(<InfiniteCanvasPage onOpenModelConfig={openModels} />)

    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    const payload = api.attach.mock.calls[0]![0]
    const surfaceId = payload.surfaceId
    expect(surfaceId).toMatch(/^[0-9a-f-]{8,}$/i)
    expect(payload.bounds).toEqual({ x: 0, y: 0, width: 800, height: 600 })
    expect(payload.mode).toBeUndefined()
    expect(payload.theme?.theme).toBe('light')
    expect(payload.theme?.tokens.bg).toBe('#fbfbfc')
    expect(payload.theme?.tokens.accent).toBe('#6e56cf')
    // 独立工具条已移除：页面自身不再渲染新建/选择/模型同步按钮，操作统一走应用菜单。
    expect(screen.queryByRole('button', { name: /新建画布/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /模型已同步/ })).toBeNull()

    act(() => {
      window.dispatchEvent(new CustomEvent('omp-canvas-command', { detail: { action: 'new' } }))
    })
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith('new'))
    act(() => {
      window.dispatchEvent(new CustomEvent('omp-canvas-command', { detail: { action: 'choose' } }))
    })
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith('choose'))
    act(() => {
      window.dispatchEvent(new CustomEvent('omp-canvas-command', { detail: { action: 'recent' } }))
    })
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith('recent'))
    act(() => {
      window.dispatchEvent(new CustomEvent('omp-canvas-command', { detail: { action: 'reload' } }))
    })
    await waitFor(() => expect(api.reload).toHaveBeenCalledTimes(1))
    act(() => {
      window.dispatchEvent(new CustomEvent('omp-canvas-command', { detail: { action: 'models' } }))
    })
    await waitFor(() => expect(api.refreshModels).toHaveBeenCalledTimes(1))
    expect(openModels).not.toHaveBeenCalled()

    act(() => {
      document.documentElement.setAttribute('data-theme', 'dark')
      document.documentElement.style.setProperty('--bg', '#121519')
    })
    await waitFor(() => expect(api.setTheme).toHaveBeenLastCalledWith(expect.objectContaining({
      theme: 'dark',
      tokens: expect.objectContaining({ bg: '#121519' }),
    })))
  })

  it('re-sends the latest theme after attach resolves even if the theme changed during startup', async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    let resolveAttach!: (value: CanvasWindowStatus) => void
    api.attach.mockImplementationOnce(() => new Promise<CanvasWindowStatus>((resolve) => { resolveAttach = resolve }))
    render(<InfiniteCanvasPage />)
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    expect(api.attach.mock.calls[0]![0].theme?.theme).toBe('light')

    act(() => {
      document.documentElement.setAttribute('data-theme', 'dark')
      document.documentElement.style.setProperty('--bg', '#121519')
    })
    await waitFor(() => expect(api.setTheme).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'dark' })))
    api.setTheme.mockClear()
    await act(async () => { resolveAttach(runningStatus) })
    await waitFor(() => expect(api.setTheme).toHaveBeenCalledWith(expect.objectContaining({
      theme: 'dark',
      tokens: expect.objectContaining({ bg: '#121519' }),
    })))
  })

  it('keeps a newer chat visible when a previous attachment finishes late', async () => {
    const api = createApi()
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    let resolveAttach!: (value: CanvasWindowStatus) => void
    api.attach.mockImplementationOnce(() => new Promise<CanvasWindowStatus>(resolve => { resolveAttach = resolve }))
    const view = render(<InfiniteCanvasPage variant="panel" chatSessionId="first" />)
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    view.rerender(<InfiniteCanvasPage variant="panel" chatSessionId="second" />)
    await waitFor(() => expect(api.setVisible.mock.calls.at(-1)?.[1]).toBe(true))
    expect(api.attach.mock.calls[1]?.[0].chatSessionId).toBe('second')
    const surfaceId = api.attach.mock.calls[0]![0].surfaceId
    expect(api.attach.mock.calls[1]?.[0].surfaceId).toBe(surfaceId)
    await act(async () => resolveAttach(runningStatus))
    expect(api.setVisible.mock.calls.at(-1)?.[1]).toBe(true)
    view.unmount()
    expect(api.detach).toHaveBeenLastCalledWith(surfaceId)
  })

  it('honors mode intents and menu commands while already mounted', async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    setCanvasIntent({ mode: 'choose' })
    render(<InfiniteCanvasPage />)
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    expect(api.attach.mock.calls[0]![0]).toMatchObject({ mode: 'choose' })
    await waitFor(() => expect(api.setVisible.mock.calls.at(-1)?.[1]).toBe(true))

    act(() => setCanvasIntent({ newProject: true }))
    await waitFor(() => expect(api.navigate).toHaveBeenCalledWith('new'))
  })

  it('hides the embedded view while menus overlap the stage and restores it afterwards', async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    render(<InfiniteCanvasPage />)
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(api.setVisible.mock.calls.at(-1)?.[1]).toBe(true))

    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    menu.style.opacity = '0'
    menu.style.animationName = 'omp-pop-in'
    document.body.appendChild(menu)
    await waitFor(() => expect(api.setVisible.mock.calls.at(-1)?.[1]).toBe(false))

    menu.remove()
    await waitFor(() => expect(api.setVisible.mock.calls.at(-1)?.[1]).toBe(true))
  })

  it('hides the view on unmount and shows start failures', async () => {
    const api = createApi({ state: 'failed', ready: false, error: '端口被占用' });
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const { unmount } = render(<InfiniteCanvasPage />)
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    expect((await screen.findByRole('alert')).textContent).toContain('端口被占用')
    unmount()
    expect(api.detach).toHaveBeenCalledTimes(1)
    expect(api.detach.mock.calls[0]?.[0]).toBe(api.attach.mock.calls[0]?.[0].surfaceId)
  })

  it('explains when running outside the Tarness desktop shell without independent toolbar', () => {
    render(<InfiniteCanvasPage />)
    expect(screen.getByText('无限画布需要 Tarness 桌面端')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /新建画布/ })).toBeNull()
  })

  it('renders panel variant inside a host container', async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const { container } = render(<InfiniteCanvasPage variant="panel" />)
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    expect(container.querySelector('.canvas-host-panel')).toBeTruthy()
    expect(container.querySelector('.canvas-host-bar')).toBeNull()
  })
})
