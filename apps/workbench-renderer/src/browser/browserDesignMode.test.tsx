import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '../i18n'
import { PreviewModeProvider } from '../preview/PreviewContext'
import { PREVIEW_MODE_STORAGE_KEY } from '../preview/mode'
import { ManagedBrowserPane } from './ManagedBrowserPane'

const page = {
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
    capabilities: { observe: true, control: true, pick: true, reasons: {} },
  },
}

function browserState(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'chat-1',
    pages: [page],
    activePageId: 'page-1',
    spaces: [{ id: 'shared', name: 'Shared' }],
    control: 'agent',
    connection: 'connected',
    settings: { maxTabs: 16, downloadDirectory: '', askDownloadLocation: false },
    downloads: [],
    permissions: [],
    ...overrides,
  }
}

function stubDesktop(options: { pick?: (input: unknown) => Promise<unknown>; pages?: unknown[] } = {}) {
  const state = browserState({ pages: options.pages ?? [page] })
  const managedBrowser = {
    available: vi.fn(async () => true),
    read: vi.fn(async () => state),
    execute: vi.fn(async () => state),
    present: vi.fn(async () => undefined),
    subscribe: vi.fn(() => () => undefined),
  }
  vi.stubGlobal('ompStudioChrome', { managedBrowser })
  const design = {
    pick: vi.fn(options.pick ?? (async () => ({ cancelled: false, prompt: 'Design element — "Hello"', screenshot: { name: 'design.png', width: 120, height: 60, dataUrl: 'data:image/png;base64,AAAA' } }))),
    cancel: vi.fn(async () => undefined),
  }
  vi.stubGlobal('ompStudioDesignMode', design)
  return { managedBrowser, design }
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('browser design mode', () => {
  it('picks on the existing page and inserts the design prompt into the owning chat', async () => {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, '0')
    const { design } = stubDesktop()
    const onDesignInsert = vi.fn()
    render(
      <I18nProvider forcedLanguage="zh">
        <PreviewModeProvider switchEnabled>
          <ManagedBrowserPane sessionId="chat-1" pageId="page-1" visible onDesignInsert={onDesignInsert} />
        </PreviewModeProvider>
      </I18nProvider>,
    )

    const button = await screen.findByRole('button', { name: '设计模式' })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button)

    await waitFor(() => expect(design.pick).toHaveBeenCalledWith({ sessionId: 'chat-1', pageId: 'page-1' }))
    await waitFor(() => expect(onDesignInsert).toHaveBeenCalledTimes(1))
    const inserted = onDesignInsert.mock.calls[0]?.[0]
    expect(inserted.prompt).toContain('Design element')
    expect(inserted.screenshot?.dataUrl).toMatch(/^data:image\/png;base64,/)
    expect(await screen.findByText('设计模式结果')).toBeTruthy()
    expect(screen.getByText(/已插入当前对话输入框/)).toBeTruthy()
  })

  it('shows the design mode bar and cancels with Esc', async () => {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, '0')
    let settle: ((value: unknown) => void) | undefined
    const { design } = stubDesktop({ pick: () => new Promise(resolve => { settle = resolve }) })
    render(
      <I18nProvider forcedLanguage="zh">
        <PreviewModeProvider switchEnabled>
          <ManagedBrowserPane sessionId="chat-1" pageId="page-1" visible />
        </PreviewModeProvider>
      </I18nProvider>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '设计模式' }))
    expect(await screen.findByText(/设计模式：点击网页中的元素/)).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(design.cancel).toHaveBeenCalledWith({ sessionId: 'chat-1', pageId: 'page-1' }))
    settle?.({ cancelled: true })
  })

  it('disables design mode for pages owned by another chat', async () => {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, '0')
    stubDesktop()
    render(
      <I18nProvider forcedLanguage="zh">
        <PreviewModeProvider switchEnabled>
          <ManagedBrowserPane sessionId="chat-1" pageId="page-1" visible foreign />
        </PreviewModeProvider>
      </I18nProvider>,
    )
    const button = await screen.findByRole('button', { name: '设计模式' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
  })
})
