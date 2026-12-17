import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { installCanvasIntegration } from '../../../workbench/src/canvas-integration'

const NATIVE_INPUT_CLICK = HTMLInputElement.prototype.click
const NATIVE_FILES_DESCRIPTOR = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files')

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).__tarnessCanvasIntegrationInstalled__ = false
  document.documentElement.className = ''
  document.documentElement.removeAttribute('data-workbench-palette')
  document.documentElement.removeAttribute('style')
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  document.title = ''
  localStorage.clear()
  HTMLInputElement.prototype.click = NATIVE_INPUT_CLICK
  delete (HTMLInputElement.prototype as unknown as Record<string, unknown>).__tarnessFileClickPatched
  // jsdom 的 files setter 只接受内部 FileList；测试里转存数组，真实 Chromium 走原生 DataTransfer。
  Object.defineProperty(HTMLInputElement.prototype, 'files', {
    configurable: true,
    get(this: HTMLInputElement & { __testFiles?: File[] }) {
      if (this.__testFiles !== undefined) return this.__testFiles
      return NATIVE_FILES_DESCRIPTOR?.get?.call(this)
    },
    set(this: HTMLInputElement & { __testFiles?: File[] }, value: unknown) {
      if (Array.isArray(value)) {
        Object.defineProperty(this, '__testFiles', { value, configurable: true, writable: true })
        return
      }
      NATIVE_FILES_DESCRIPTOR?.set?.call(this, value)
    },
  })
})

afterEach(() => {
  const doc = document as unknown as Record<string, unknown>
  for (const key of ['__tarnessRootObserver', '__tarnessBodyObserver', '__tarnessHeadObserver']) {
    (doc[key] as { disconnect?: () => void } | undefined)?.disconnect?.()
    delete doc[key]
  }
  document.getElementById('tarness-canvas-theme')?.remove()
  document.documentElement.className = ''
  document.documentElement.removeAttribute('data-workbench-palette')
  document.documentElement.removeAttribute('style')
  document.body.innerHTML = ''
  localStorage.clear()
  delete (globalThis as Record<string, unknown>).__tarnessCanvasHost
  delete (globalThis as Record<string, unknown>).__tarnessCanvasIntegrationInstalled__
  delete (globalThis as Record<string, unknown>).showDirectoryPicker
  delete (globalThis as Record<string, unknown>).showOpenFilePicker
  delete (globalThis as Record<string, unknown>).__tarnessDroppedPaths
  HTMLInputElement.prototype.click = NATIVE_INPUT_CLICK
  delete (HTMLInputElement.prototype as unknown as Record<string, unknown>).__tarnessFileClickPatched
  if (NATIVE_FILES_DESCRIPTOR) Object.defineProperty(HTMLInputElement.prototype, 'files', NATIVE_FILES_DESCRIPTOR)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function installHost(overrides: Record<string, unknown> = {}) {
  let themeListener: ((payload: unknown) => void) | undefined
  const host = {
    bootstrap: vi.fn(async () => ({
      theme: {
        theme: 'dark',
        tokens: {
          bg: '#121519',
          surface: '#1a1b1f',
          surface2: '#222329',
          border: 'rgba(255,255,255,.07)',
          borderStrong: 'rgba(255,255,255,.12)',
          text: '#e7e8eb',
          text2: '#a7abb4',
          text3: '#8b909a',
          textFaint: '#7c828c',
          textOnAccent: '#121316',
          accent: '#9e8cfc',
          accentSoft: 'rgba(158,140,252,.14)',
          surfaceHover: '#222329',
          green: '#46b983',
          amber: '#e0a23c',
          red: '#f06568',
          blue: '#5da9e0',
          fontUi: 'Segoe UI, sans-serif',
          radius: '12px',
        },
      },
      workspaceDirectory: 'H:\\project',
    })),
    pickDirectory: vi.fn(async (_options?: unknown): Promise<{ canceled: boolean; path?: string; name?: string }> => ({
      canceled: false,
      path: 'H:\\project\\docs',
      name: 'docs',
    })),
    pickFiles: vi.fn(async (_options?: unknown): Promise<{ canceled: boolean; files?: Array<{
      name: string
      path: string
      relativePath?: string
      type: string
      size: number
      lastModified: number
      bytes: Uint8Array
    }> }> => ({ canceled: true })),
    subscribeTheme: vi.fn((listener: (payload: unknown) => void) => {
      themeListener = listener
      return () => undefined
    }),
    workspaceDirectory: vi.fn(async () => 'H:\\project'),
    getPathForFile: vi.fn(() => null),
    ...overrides,
  }
  Object.defineProperty(globalThis, '__tarnessCanvasHost', { value: host, configurable: true, writable: true })
  return { host, emitTheme: (payload: unknown) => themeListener?.(payload) }
}

describe('canvas main-world integration', () => {
  it('hides upstream chrome, forces the Tarness title and applies theme tokens live', async () => {
    document.body.innerHTML = `
      <header>
        <a href="/"><span style="mask: url('/logo.svg') center / contain no-repeat"></span><span>无限画布</span></a>
        <button data-application-action="builtin:config">配置</button>
        <button data-application-action="builtin:theme">主题</button>
        <button data-application-action="builtin:docs">文档</button>
        <button data-application-action="builtin:version">v1.0.0</button>
        <button data-application-action="builtin:github">GitHub</button>
      </header>
      <div role="dialog">
        <button role="tab">渠道</button>
        <button role="tab">Agent配置</button>
        <button role="tab">MCP</button>
        <button role="tab">插件</button>
        <button role="tab">本地代理</button>
        <button role="tab">对象存储</button>
        <button role="tab">本地存储</button>
        <button role="tab">外观</button>
        <button role="tab">偏好设置</button>
        <button role="tab">提示词来源</button>
      </div>
    `
    const { host, emitTheme } = installHost()
    installCanvasIntegration()
    await flush()

    expect(host.subscribeTheme).toHaveBeenCalledTimes(1)
    expect(host.bootstrap).toHaveBeenCalledTimes(1)
    expect(document.title).toBe('无限画布 · Tarness')
    expect(document.querySelector('header a')?.getAttribute('data-tarness-brand-hidden')).toBe('true')
    const tabs = [...document.querySelectorAll('[role="dialog"] button[role="tab"]')]
    const hiddenTabs = new Set(['渠道', 'Agent配置', 'MCP', '插件', '本地代理', '对象存储', '本地存储'])
    for (const tab of tabs) {
      if (hiddenTabs.has(tab.textContent ?? '')) expect(tab.getAttribute('data-tarness-hidden')).toBe('true')
      else expect(tab.getAttribute('data-tarness-hidden')).toBeNull()
    }

    const style = document.getElementById('tarness-canvas-theme')
    expect(style).toBeTruthy()
    const css = style?.textContent ?? ''
    expect(css).toContain('a[href="/"] span[style*="logo.svg"]')
    expect(css).toContain('[data-application-action="builtin:config"]')
    expect(css).toContain('[data-application-action="builtin:theme"]')
    expect(css).toContain('[data-application-action="builtin:docs"]')
    expect(css).toContain('[data-application-action="builtin:version"]')
    expect(css).toContain('[data-application-action="builtin:github"]')
    expect(css).toContain('--background: #121519 !important;')
    expect(css).toContain('--primary: #9e8cfc !important;')
    expect(css).toContain('--accent: #222329 !important;')
    expect(css).toContain('--canvas-canvas-background: #121519 !important;')
    expect(css).toContain('--canvas-toolbar-activeText: #9e8cfc !important;')
    expect(css).toContain('html { color-scheme: dark; }')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.hasAttribute('data-workbench-palette')).toBe(true)

    // Upstream trying to reset its own theme attributes is pulled back to the OMP theme.
    document.documentElement.setAttribute('data-theme', 'light')
    document.documentElement.classList.remove('dark')
    await flush()
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    emitTheme({
      theme: 'light',
      tokens: {
        bg: '#fbfbfc',
        surface: '#ffffff',
        surface2: '#f2f2f5',
        text: '#1d2129',
        accent: '#6e56cf',
        accentSoft: 'rgba(110,86,207,.1)',
        surfaceHover: '#f2f2f5',
      },
    })
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(style?.textContent).toContain('--background: #fbfbfc !important;')
    expect(style?.textContent).toContain('html { color-scheme: light; }')

    // Upstream trying to change title again is reset.
    document.title = 'Infinite Canvas'
    await flush()
    expect(document.title).toBe('无限画布 · Tarness')
  })

  it('switches away from a hidden settings tab and no longer proxies Agent/plugins to the native panel', async () => {
    document.body.innerHTML = `
      <div role="dialog">
        <button role="tab" data-state="active" aria-selected="true">Agent配置</button>
        <button role="tab" data-state="inactive" aria-selected="false">外观</button>
        <button role="tab" data-state="inactive" aria-selected="false">偏好设置</button>
      </div>
    `
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[role="tab"]')]
    const [agentTab, appearanceTab] = tabs
    const openAgentPanel = vi.fn(async () => undefined)
    const appearanceClick = vi.fn(() => {
      agentTab?.setAttribute('data-state', 'inactive')
      agentTab?.setAttribute('aria-selected', 'false')
      appearanceTab?.setAttribute('data-state', 'active')
      appearanceTab?.setAttribute('aria-selected', 'true')
    })
    appearanceTab?.addEventListener('click', appearanceClick)
    installHost({ openAgentPanel })
    installCanvasIntegration()
    await flush()

    expect(agentTab?.getAttribute('data-tarness-hidden')).toBe('true')
    expect(agentTab?.hasAttribute('data-tarness-proxy')).toBe(false)
    expect(appearanceTab?.getAttribute('data-tarness-hidden')).toBeNull()
    expect(appearanceClick).toHaveBeenCalledTimes(1)
    agentTab?.click()
    expect(openAgentPanel).not.toHaveBeenCalled()
  })

  it('localizes saved and rendered audio voice labels without changing option values', async () => {
    localStorage.setItem('infinite-canvas-v1:ai_config_store', JSON.stringify({
      state: {
        config: {
          generationOptions: {
            audioVoice: [
              { value: 'alloy', label: 'Alloy', enabled: true },
              { value: 'echo', label: 'Echo', enabled: false },
              { value: 'custom', label: '自定音色', enabled: true },
            ],
          },
        },
      },
      version: 3,
    }))
    document.body.innerHTML = `
      <div class="audio-panel">
        <div>音频设置</div>
        <div class="space-y-2.5">
          <div>声音</div>
          <div class="grid">
            <button type="button">Alloy</button>
            <button type="button">Echo</button>
            <button type="button">自定音色</button>
          </div>
        </div>
      </div>
      <button type="button" id="unrelated">Nova</button>
      <button type="button" id="audio-summary">Alloy · MP3 · 1x</button>
      <span id="audio-summary-split">Alloy<!-- --> · <!-- -->MP3<!-- --> · <!-- -->1x</span>
      <div class="min-w-0">
        <div class="header"><span>音频声音<span>2/3</span></span></div>
        <div class="pills"><button type="button"><span class="check"></span>Ballad</button></div>
      </div>
    `
    installHost()
    installCanvasIntegration()
    await flush()

    const saved = JSON.parse(localStorage.getItem('infinite-canvas-v1:ai_config_store') ?? '{}')
    expect(saved.state.config.generationOptions.audioVoice).toEqual([
      { value: 'alloy', label: '合金', enabled: true },
      { value: 'echo', label: '回声', enabled: false },
      { value: 'custom', label: '自定音色', enabled: true },
    ])
    const audioButtons = [...document.querySelectorAll('.audio-panel button')]
    expect(audioButtons.map(button => button.textContent)).toEqual(['合金', '回声', '自定音色'])
    expect(audioButtons[0]?.textContent).toBe('合金')
    expect(document.querySelector('#unrelated')?.textContent).toBe('Nova')
    expect(document.querySelector('#audio-summary')?.textContent).toBe('合金 · MP3 · 1x')
    expect(document.querySelector('#audio-summary-split')?.textContent).toBe('合金 · MP3 · 1x')
    localStorage.setItem('infinite-canvas-v1:ai_config_store', JSON.stringify({
      state: { config: { generationOptions: { audioVoice: [{ value: 'alloy', label: 'Alloy', enabled: true }] } } },
      version: 3,
    }))
    expect(JSON.parse(localStorage.getItem('infinite-canvas-v1:ai_config_store') ?? '{}').state.config.generationOptions.audioVoice)
      .toEqual([{ value: 'alloy', label: '合金', enabled: true }])
    const preferenceButton = document.querySelector('.pills button')
    expect(preferenceButton?.textContent).toBe('歌谣')
    expect(preferenceButton?.querySelector('.check')).toBeTruthy()
  })

  it('blocks writes to /api/channels while letting ordinary requests through', async () => {
    const { host } = installHost()
    const originalFetch = vi.fn(async () => new Response('original', { status: 200 }))
    vi.stubGlobal('fetch', originalFetch)
    installCanvasIntegration()
    await flush()

    const blocked = await fetch('/api/channels', { method: 'PUT', body: '{}' })
    expect(blocked.status).toBe(403)
    await expect(blocked.json()).resolves.toEqual({
      error: 'channels_managed_by_tarness',
      message: '模型配置由 Tarness 统一管理',
    })
    const blockedNested = await fetch('http://127.0.0.1:1234/api/channels/models', { method: 'POST' })
    expect(blockedNested.status).toBe(403)
    expect(originalFetch).not.toHaveBeenCalled()

    const read = await fetch('/api/channels', { method: 'GET' })
    expect(read.status).toBe(200)
    await expect(read.text()).resolves.toBe('original')
    const execute = await fetch('/api/models/execute', { method: 'POST', body: '{}' })
    expect(execute.status).toBe(200)
    expect(originalFetch).toHaveBeenCalledTimes(2)
  })

  it('allows the upstream initial empty channel save only while canvas channels are unset', async () => {
    installHost()
    let savedChannels: unknown = null
    const originalFetch = vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/channels' && method === 'GET') {
        return new Response(JSON.stringify(savedChannels), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === '/api/channels' && method === 'PUT') {
        const body = JSON.parse(init?.body ?? '{}') as { channels?: unknown[] }
        savedChannels = { channels: body.channels ?? [] }
        return new Response(JSON.stringify(savedChannels), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('original', { status: 200 })
    })
    vi.stubGlobal('fetch', originalFetch)
    installCanvasIntegration()
    await flush()

    const initial = await fetch('/api/channels', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channels: [{ id: 'default', name: '默认渠道', baseUrl: '', groups: [] }], clientId: 'canvas-ui' }),
    })
    expect(initial.status).toBe(200)
    expect(savedChannels).toEqual({ channels: [{ id: 'default', name: '默认渠道', baseUrl: '', groups: [] }] })
    expect(originalFetch).toHaveBeenCalledTimes(2)

    const blocked = await fetch('/api/channels', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channels: [{ id: 'default', name: '默认渠道', baseUrl: '', groups: [] }], clientId: 'canvas-ui' }),
    })
    expect(blocked.status).toBe(403)
  })

  it('routes directory picker calls to the native host bridge', async () => {
    const { host } = installHost()
    installCanvasIntegration()
    await flush()

    const picker = (globalThis as unknown as { showDirectoryPicker: (options?: unknown) => Promise<any> }).showDirectoryPicker
    const handle = await picker({ id: 'workspace' })
    expect(host.pickDirectory).toHaveBeenCalledWith({ title: 'workspace' })
    expect(handle).toMatchObject({ kind: 'directory', name: 'docs', path: 'H:\\project\\docs' })
    await expect(handle.queryPermission()).resolves.toBe('granted')
    await expect(handle.requestPermission()).resolves.toBe('granted')

    host.pickDirectory.mockResolvedValueOnce({ canceled: true })
    await expect(picker()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('converts native file picks into File objects and dispatches change/cancel', async () => {
    class FakeDataTransfer {
      files: File[] = []
      items = { add: (file: File) => { this.files.push(file) } }
    }
    vi.stubGlobal('DataTransfer', FakeDataTransfer)
    const { host } = installHost()
    host.pickFiles.mockResolvedValueOnce({
      canceled: false,
      files: [{
        name: 'photo.png',
        path: 'H:\\project\\photo.png',
        relativePath: 'assets/photo.png',
        type: 'image/png',
        size: 4,
        lastModified: 1700000000000,
        bytes: new Uint8Array([137, 80, 78, 71]),
      }],
    })
    installCanvasIntegration()
    await flush()

    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = 'image/*'
    document.body.appendChild(input)
    const changed = vi.fn()
    input.addEventListener('change', changed)
    input.click()
    await flush()

    expect(host.pickFiles).toHaveBeenCalledWith({ multiple: true, accept: 'image/*' })
    expect(changed).toHaveBeenCalledTimes(1)
    expect(input.files?.length).toBe(1)
    expect(input.files?.[0]?.name).toBe('photo.png')
    expect(input.files?.[0]?.type).toBe('image/png')
    expect((input.files?.[0] as File & { webkitRelativePath?: string })?.webkitRelativePath).toBe('assets/photo.png')

    host.pickFiles.mockResolvedValueOnce({ canceled: true })
    const second = document.createElement('input')
    second.type = 'file'
    document.body.appendChild(second)
    const canceled = vi.fn()
    const secondChanged = vi.fn()
    second.addEventListener('cancel', canceled)
    second.addEventListener('change', secondChanged)
    second.click()
    await flush()
    expect(canceled).toHaveBeenCalledTimes(1)
    expect(secondChanged).not.toHaveBeenCalled()
  })

  it('passes whole folders as directory file picks when webkitdirectory is set', async () => {
    class FakeDataTransfer {
      files: File[] = []
      items = { add: (file: File) => { this.files.push(file) } }
    }
    vi.stubGlobal('DataTransfer', FakeDataTransfer)
    const { host } = installHost()
    host.pickFiles.mockResolvedValueOnce({
      canceled: false,
      files: [{
        name: 'clip.mp4',
        path: 'H:\\project\\clips\\clip.mp4',
        relativePath: 'clips/clip.mp4',
        type: 'video/mp4',
        size: 2,
        lastModified: 1,
        bytes: new Uint8Array([1, 2]),
      }],
    })
    installCanvasIntegration()
    await flush()
    const input = document.createElement('input')
    input.type = 'file'
    Object.defineProperty(input, 'webkitdirectory', { value: true, configurable: true })
    document.body.appendChild(input)
    input.click()
    await flush()
    expect(host.pickFiles).toHaveBeenCalledWith({ directory: true })
    expect(input.files?.[0]?.name).toBe('clip.mp4')
  })
})
