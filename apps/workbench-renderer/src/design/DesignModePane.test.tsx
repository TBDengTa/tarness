import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearPendingBrowserDesignPick, takePendingBrowserDesignPick } from '../browser/browserDesignMode'
import { DesignModePane } from './DesignModePane'

const fixture = vi.hoisted(() => ({
  pages: [] as Array<Record<string, unknown>>,
  closing: [] as string[],
}))

vi.mock('../browser/ManagedBrowserPane', () => ({
  useChatBrowser: () => ({
    session: null,
    snap: {
      state: { pages: fixture.pages },
      closing: fixture.closing,
    },
  }),
}))

function page(overrides: Record<string, unknown> = {}) {
  return {
    id: 'page-1',
    sessionId: 'chat-1',
    spaceId: 'shared',
    title: '本地应用',
    url: 'http://localhost:3000/',
    status: 'ready',
    canGoBack: false,
    canGoForward: false,
    zoom: 1,
    devtools: false,
    descriptor: {
      targetId: 'electron:1',
      ownerSessionId: 'chat-1',
      sessionId: 'chat-1',
      generation: 'g1',
      ownership: 'owned',
      engine: 'chromium',
      transport: 'embedded',
      capabilities: { pick: true, control: true, reasons: {} },
    },
    ...overrides,
  }
}

beforeEach(() => {
  fixture.pages = []
  fixture.closing = []
  ;(globalThis as { ompStudioDesignMode?: unknown }).ompStudioDesignMode = {
    pick: vi.fn(async () => ({ cancelled: true })),
    cancel: vi.fn(async () => undefined),
  }
})

afterEach(() => {
  cleanup()
  clearPendingBrowserDesignPick('chat-1')
  delete (globalThis as { ompStudioDesignMode?: unknown }).ompStudioDesignMode
  vi.restoreAllMocks()
})

describe('DesignModePane', () => {
  it('没有网页时引导打开对话浏览器，不再显示独立 URL 输入或内嵌舞台', () => {
    const onOpenBrowser = vi.fn()
    const { container } = render(<DesignModePane zh sessionId="chat-1" onOpenBrowser={onOpenBrowser} />)
    expect(screen.getByText(/当前对话还没有打开的网页/)).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(container.querySelector('.design-mode-stage')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: /打开浏览器|打开对话浏览器/ })[0]!)
    expect(onOpenBrowser).toHaveBeenCalledTimes(1)
  })

  it('列出当前对话网页并在 embedded 页上显示/聚焦浏览器后启动设计拾取', () => {
    fixture.pages = [page()]
    const onRevealBrowserPage = vi.fn()
    render(<DesignModePane zh sessionId="chat-1" onRevealBrowserPage={onRevealBrowserPage} />)

    expect(screen.getByText('本地应用')).toBeTruthy()
    expect(screen.getByText('http://localhost:3000/')).toBeTruthy()
    const button = screen.getByRole('button', { name: /设计模式/ }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    expect(onRevealBrowserPage).toHaveBeenCalledWith('chat-1', 'page-1')
    expect(takePendingBrowserDesignPick('chat-1', 'page-1')).toBeTypeOf('number')
  })

  it('对原生引擎、DevTools 打开或已释放的页面禁用按钮并显示原因', () => {
    fixture.pages = [
      page({
        id: 'page-native', title: '原生页', url: 'https://example.com/',
        descriptor: {
          engine: 'chromium', transport: 'cdp', targetId: 't', ownerSessionId: 'chat-1', sessionId: 'chat-1',
          generation: 'g', ownership: 'owned',
          capabilities: { pick: false, control: true, reasons: { pick: '设计模式仅支持 Tarness 内置浏览器页面。' } },
        },
      }),
      page({ id: 'page-devtools', title: '调试页', devtools: true }),
      page({ id: 'page-released', title: '已释放页', status: 'released', url: 'https://released.example/' }),
    ]
    render(<DesignModePane zh sessionId="chat-1" />)
    const buttons = screen.getAllByRole('button', { name: /设计模式/ }) as HTMLButtonElement[]
    expect(buttons).toHaveLength(3)
    expect(buttons.every(button => button.disabled)).toBe(true)
    expect(screen.getByText('设计模式仅支持 Tarness 内置浏览器页面。')).toBeTruthy()
    expect(screen.getByText(/请先关闭开发者工具/)).toBeTruthy()
    expect(screen.getByText(/网页已释放/)).toBeTruthy()
  })

  it('无桌面设计模式桥时提示仅桌面端可用', () => {
    delete (globalThis as { ompStudioDesignMode?: unknown }).ompStudioDesignMode
    fixture.pages = [page()]
    render(<DesignModePane zh sessionId="chat-1" />)
    expect(screen.getAllByText(/仅支持 Tarness 桌面端/).length).toBeGreaterThan(0)
    expect((screen.getByRole('button', { name: /设计模式/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})
