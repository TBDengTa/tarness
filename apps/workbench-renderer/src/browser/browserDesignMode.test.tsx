import { cleanup, render, screen } from '@testing-library/react'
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

describe('browser toolbar', () => {
  it('keeps the built-in page picker without a second design mode', async () => {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, '0')
    stubDesktop()
    render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
      <ManagedBrowserPane sessionId="chat-1" pageId="page-1" visible width={1200} />
    </PreviewModeProvider></I18nProvider>)
    expect(await screen.findByRole('button', { name: '选择页面元素' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '设计模式' })).toBeNull()
  })
})
