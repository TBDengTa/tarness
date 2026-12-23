import { useSyncExternalStore } from 'react'
import { ConversationWorkspaceStore } from '../conversationWorkspace/store'
import { CanvasLink } from './CanvasLink'
import { DockProvider } from '../dock/DockContext'
import { WORKBENCH_PANELS } from '../panels/registry'
import { WindowTabAdd, useWindowTabs } from '../conversationWorkspace/Tabs'
import { SnapAssist } from '../dock/SnapLayout'
import { CanvasWorkspaceLayer } from './CanvasWorkspaceLayer'
import { WorkbenchWindows } from '../dock/windows'
import { snapTree, snapCells } from '../dock/snap'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CanvasAttachPayload, CanvasWindowStatus } from '../../../workbench/src/canvas-service-shared'
import { setCanvasIntent, takeCanvasIntent } from '../pageIntents'
import InfiniteCanvasPage from './InfiniteCanvasPage'
import { CanvasNativeWindowLayer, type CanvasNativeTopbarProps } from './CanvasNativeWindow'
import { canvasWindowState } from '../workbench/canvasWindowState'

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
  canvasWindowState.reset()
  delete (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('style')
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('InfiniteCanvasPage', () => {
  it('creates separate in-app canvas projects from the OMP add menu without recreating them on snap', async () => {
    const api = { ...createApi(), park: vi.fn(async () => undefined) }
    vi.stubGlobal('ompStudioCanvas', api)
    const store = new ConversationWorkspaceStore(null)
    const layer = document.createElement('div')
    document.body.append(layer)
    render(<DockProvider definitions={WORKBENCH_PANELS}>
      <WindowTabAdd workspace={store} />
      <CanvasWorkspaceLayer manager={store.manager} snapLayer={layer} workspace="A" session="chat" page={undefined} />
    </DockProvider>)
    for (const count of [1, 2]) {
      fireEvent.click(document.querySelector('.cw-tab-add')!)
      fireEvent.click(await screen.findByText(/新建画布|New canvas/))
      await waitFor(() => expect(document.querySelectorAll('.canvas-app-float')).toHaveLength(count))
    }
    const ids = canvasWindowState.getSnapshot().windows.map(w => w.id)
    expect(new Set(ids).size).toBe(2)
    act(() => store.manager.snap(ids[1]!, { template: 'halves', cell: 1 }))
    await waitFor(() => expect(api.attach.mock.calls.length).toBeGreaterThan(2))
    expect(api.attach.mock.calls.filter(([p]) => p.mode === 'new').map(([p]) => p.surfaceId)).toEqual(ids)
    expect(api.attach.mock.calls.every(([p]) => !p.windowKey)).toBe(true)
  })

  it('switches and disconnects the current chat using the OMP canvas selector', async () => {
    const targets = vi.fn(async (_session: string, selected = 'a') => ({
      selected, rows: [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }]
    }))
    vi.stubGlobal('ompStudioCanvas', { targets })
    render(<CanvasLink session="chat" zh />)
    const picker = await screen.findByRole('combobox')
    expect(picker.classList.contains('app-select')).toBe(true)
    fireEvent.click(picker)
    fireEvent.click(await screen.findByRole('option', { name: 'Beta' }))
    await waitFor(() => expect(picker.textContent).toContain('Beta'))
    expect(targets).toHaveBeenCalledWith('chat', 'b')
    fireEvent.click(picker)
    fireEvent.click(await screen.findByRole('option', { name: '断开画布' }))
    await waitFor(() => expect(picker.textContent).toContain('连接画布 MCP'))
    expect(targets).toHaveBeenCalledWith('chat', '')
  })

  it('keeps the upper-left canvas and its tab when focus moves between projects in a three-pane layout', async () => {
    const api = createApi()
    vi.stubGlobal('ompStudioCanvas', api)
    const store = new ConversationWorkspaceStore(null)
    const { manager } = store
    const right = store.open({ targetId: null, workspaceId: 'website', sessionId: 'right' })
    const bottom = store.open({ targetId: null, workspaceId: 'default', sessionId: 'bottom' }, 'float')
    const layer = document.createElement('div')
    document.body.append(layer)
    const id = 'canvas:main'
    canvasWindowState.float(id, 'workspace', 'website')
    function Layout() {
      const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
      const ref = store.documentFor(state.activeViewId)?.ref
      const tabs = useWindowTabs(store)
      return <>
        <output>{tabs.map(tab => tab.key).join(',')}</output>
        <CanvasWorkspaceLayer manager={manager} snapLayer={layer} workspace={ref?.workspaceId}
          session={ref?.sessionId} page={undefined} />
      </>
    }
    store.focus(right)
    render(<Layout />)
    act(() => {
      manager.snap(id, { template: 'stack-left', cell: 0 })
      manager.snap(bottom, { template: 'stack-left', cell: 1 })
      manager.snap(right, { template: 'stack-left', cell: 2 })
    })
    const frame = layer.querySelector<HTMLElement>('.canvas-app-float')!
    await waitFor(() => expect(api.attach).toHaveBeenCalled())
    api.detach.mockClear()
    for (const view of [bottom, right, bottom]) {
      act(() => store.focus(view))
      expect(store.getSnapshot().activeViewId).toBe(view)
      expect(frame.style.display).toBe('flex')
      expect(layer.querySelector('.canvas-app-float')).toBe(frame)
      expect(document.querySelector('output')?.textContent).toContain(id)
      expect(manager.cell(id)).toBe(0)
    }
    expect(api.detach).not.toHaveBeenCalled()
    act(() => manager.minimize(id))
    expect(document.querySelector('output')?.textContent).toContain(id)
    act(() => manager.activate(id))
    expect(manager.cell(id)).toBe(0)
    expect(layer.querySelector<HTMLElement>('.canvas-app-float')?.style.display).toBe('flex')
  })

  it('tiles a canvas alongside a conversation using the OMP picker and shared divider geometry', async () => {
    vi.stubGlobal('ompStudioCanvas', createApi())
    const manager = new WorkbenchWindows()
    manager.geometry.canvas.width = 1800
    manager.register({ id: 'chat', content: { kind: 'conversation', documentId: 'chat-doc' },
      placement: 'main', rect: rect(0, 0, 640, 500), minimized: false, maximized: false, pin: 'none',
      minimum: { width: 320, height: 200 }, title: 'Chat' })
    const layer = document.createElement('div')
    layer.className = 'cw-snap-surface'
    document.body.append(layer)
    canvasWindowState.float('canvas:main', 'workspace', 'A')
    render(<CanvasWorkspaceLayer manager={manager} snapLayer={layer} workspace="A" page={undefined} session="chat-a" />)
    expect(document.querySelector('.canvas-app-float .dock-pin-button')).toBeTruthy()
    fireEvent.mouseEnter(document.querySelector('.canvas-app-float .cw-snap-button')!)
    await waitFor(() => expect(document.querySelectorAll('.cw-snap-template')).toHaveLength(6))
    fireEvent.click(document.querySelectorAll('.cw-snap-cell')[1]!)
    expect(manager.cell('canvas:main')).toBe(1)
    expect(manager.cell('chat')).toBe(0)
    const frame = layer.querySelector<HTMLElement>('.canvas-app-float.is-snapped')!
    const tree = snapTree('halves', { columns: [0.6], row: 0.5 })
    act(() => manager.resize(tree))
    const cell = snapCells('halves', tree, manager.size())[1]!
    expect(frame.style.left).toBe(cell.x + 'px')
    expect(frame.style.width).toBe(cell.width + 'px')
    act(() => {
      manager.float('canvas:main')
      manager.snap('chat', { template: 'halves', cell: 1 })
    })
    const { snap, assist } = manager.getSnapshot()
    expect(assist).toBe(0)
    render(<SnapAssist manager={manager} layout={snap!} cell={assist} size={manager.size()} />)
    fireEvent.click(document.querySelector('.cw-snap-candidate')!)
    expect(manager.cell('canvas:main')).toBe(0)
    expect(manager.cell('chat')).toBe(1)
    act(() => canvasWindowState.close())
    expect(manager.get('canvas:main')).toBeUndefined()
    expect(manager.get('chat')).toBeTruthy()
  })

  it('hosts pins over the conversation without creating a desktop window and links the selected session', async () => {
    const targets = vi.fn(async (_session: string, id?: string) => ({ selected: id ?? '', rows: [{ id: 'canvas:main', title: 'Project' }] }))
    const api = { ...createApi(), targets }
    vi.stubGlobal('ompStudioCanvas', api)
    const prepareFloatWindow = vi.fn()
    vi.stubGlobal('ompStudioChrome', { prepareFloatWindow, controlFloatWindow: vi.fn() })
    const view = (project: string) => <><textarea aria-label="chat" /><CanvasNativeWindowLayer topbar={{
      state: { route: 'workbench' }, chrome: { selectedProject: { id: project } }, chatId: 'chat-a'
    } as unknown as CanvasNativeTopbarProps} /></>
    canvasWindowState.float('canvas:main', 'workspace', 'A')
    const root = render(view('A'))
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    expect(api.attach.mock.calls[0]![0].windowKey).toBeUndefined()
    const frame = document.querySelector<HTMLElement>('.canvas-app-float')!
    expect(frame.style.display).toBe('flex')
    expect(screen.getByLabelText('chat')).toBeTruthy()
    const button = await screen.findByRole('button', { name: /连接 MCP|Connect/ })
    await act(async () => button.click())
    expect(targets).toHaveBeenCalledWith('chat-a', 'canvas:main')
    root.rerender(view('B'))
    expect(frame.style.display).toBe('none')
    act(() => canvasWindowState.float('canvas:main', 'app', 'A'))
    expect(frame.style.display).toBe('flex')
    expect(prepareFloatWindow).not.toHaveBeenCalled()
  })
  it('attaches the embedded canvas with stage bounds and pushes theme tokens', async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const openModels = vi.fn()
    render(<InfiniteCanvasPage onOpenModelConfig={openModels} />)

    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1))
    const payload = api.attach.mock.calls[0]![0]
    const surfaceId = payload.surfaceId
    expect(surfaceId).toBe('canvas:main')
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
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith('new', 'canvas:main'))
    act(() => {
      window.dispatchEvent(new CustomEvent('omp-canvas-command', { detail: { action: 'choose' } }))
    })
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith('choose', 'canvas:main'))
    act(() => {
      window.dispatchEvent(new CustomEvent('omp-canvas-command', { detail: { action: 'recent' } }))
    })
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith('recent', 'canvas:main'))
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
    await waitFor(() => expect(api.navigate).toHaveBeenCalledWith('new', 'canvas:main'))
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
