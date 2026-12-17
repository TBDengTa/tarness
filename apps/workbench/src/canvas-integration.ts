/**
 * 注入到无限画布页面主世界的集成脚本。
 *
 * 关键约束：本函数会被 `contextBridge.executeInMainWorld` 序列化后执行，
 * 因此函数体内不能引用模块作用域的任何变量或导入函数——所有常量与辅助函数
 * 都必须写在 body 里。测试可直接在 jsdom 中调用它。
 */
export function installCanvasIntegration(): void {
  const win = globalThis as any
  const doc = win.document as any
  if (!win || !doc) return
  if (win.__tarnessCanvasIntegrationInstalled__ === true) return
  win.__tarnessCanvasIntegrationInstalled__ = true

  const DESIRED_TITLE = '无限画布 · Tarness'
  const HIDDEN_CSS = [
    '[data-application-action="builtin:config"]',
    '[data-application-action="builtin:theme"]',
    '[data-application-action="builtin:docs"]',
    '[data-application-action="builtin:version"]',
    '[data-application-action="builtin:github"]',
    'a[href*="docs.canvas.best"]',
    'a[href*="github.com/basketikun"]',
    'a[href="/"] span[style*="logo.svg"]',
    '[data-tarness-hidden="true"]',
    '[data-tarness-brand-hidden="true"]',
  ].join(',\n')

  const state: { theme: any; workspaceDirectory: string | undefined } = {
    theme: undefined,
    workspaceDirectory: undefined,
  }

  const host = win.__tarnessCanvasHost as any

  function ensureStyleElement(): any {
    let style = doc.getElementById('tarness-canvas-theme')
    if (!style) {
      style = doc.createElement('style')
      style.id = 'tarness-canvas-theme'
      style.setAttribute('data-tarness', 'canvas-integration');
      (doc.head || doc.documentElement).appendChild(style)
    }
    return style
  }

  function buildThemeCss(tokens: Record<string, string>, theme: string): string {
    const pick = (...keys: string[]): string | undefined => {
      for (const key of keys) {
        const value = tokens[key]
        if (typeof value === 'string' && value.trim().length > 0) return value.trim()
      }
      return undefined
    }
    const bg = pick('bg', 'surface')
    const surface = pick('surface', 'bg')
    const surface2 = pick('surface2', 'surface')
    const border = pick('border', 'borderStrong')
    const borderStrong = pick('borderStrong', 'border')
    const text = pick('text')
    const text2 = pick('text2', 'text')
    const text3 = pick('text3', 'text2', 'text')
    const textFaint = pick('textFaint', 'text3', 'text2')
    const accent = pick('accent')
    const accentSoft = pick('accentSoft', 'surface2')
    const surfaceHover = pick('surfaceHover', 'surface2')
    const textOnAccent = pick('textOnAccent', 'surface')
    const vars: Record<string, string | undefined> = {
      '--background': bg,
      '--foreground': text,
      '--card': surface,
      '--card-foreground': text,
      '--popover': surface,
      '--popover-foreground': text,
      '--primary': accent,
      '--primary-foreground': textOnAccent,
      '--secondary': surface2,
      '--secondary-foreground': text,
      '--muted': surface2,
      '--muted-foreground': text3,
      '--accent': surfaceHover,
      '--accent-foreground': text,
      '--border': border,
      '--input': borderStrong,
      '--ring': accent,
      '--destructive': pick('red'),
      '--destructive-foreground': textOnAccent,
      '--sidebar': surface,
      '--sidebar-foreground': text,
      '--sidebar-primary': accent,
      '--sidebar-primary-foreground': textOnAccent,
      '--sidebar-accent': surfaceHover,
      '--sidebar-accent-foreground': text,
      '--sidebar-border': border,
      '--sidebar-ring': accent,
      '--chart-1': accent,
      '--chart-2': pick('green'),
      '--chart-3': pick('amber'),
      '--chart-4': pick('red'),
      '--chart-5': pick('blue'),
      '--radius': pick('radius'),
      '--font-sans': pick('fontUi'),
      '--workbench-button-hover': surface2,
      '--workbench-button-focus': accent,
      '--workbench-button-disabled-border': border,
      '--workbench-elevated-panel': surface,
      '--workbench-elevated-text': text,
      '--workbench-message-success': pick('green'),
      '--workbench-message-error': pick('red'),
      '--canvas-canvas-background': bg,
      '--canvas-canvas-dot': pick('borderStrong', 'textFaint'),
      '--canvas-canvas-line': border,
      '--canvas-canvas-selectionStroke': accent,
      '--canvas-canvas-selectionFill': accentSoft,
      '--canvas-node-label': text2,
      '--canvas-node-fill': surface2,
      '--canvas-node-panel': surface,
      '--canvas-node-stroke': borderStrong,
      '--canvas-node-activeStroke': accent,
      '--canvas-node-placeholder': textFaint,
      '--canvas-node-text': text,
      '--canvas-node-muted': text2,
      '--canvas-node-faint': text3,
      '--canvas-toolbar-panel': surface,
      '--canvas-toolbar-border': border,
      '--canvas-toolbar-item': text2,
      '--canvas-toolbar-itemHover': surfaceHover,
      '--canvas-toolbar-activeBg': accentSoft,
      '--canvas-toolbar-activeText': accent,
    }
    const declarations: string[] = []
    for (const [name, value] of Object.entries(vars)) {
      if (typeof value === 'string' && value.length > 0) declarations.push(`${name}: ${value} !important;`)
    }
    const rootBlock = declarations.join('\n  ')
    return [
      `${HIDDEN_CSS} { display: none !important; }`,
      `html { color-scheme: ${theme === 'dark' ? 'dark' : 'light'}; }`,
      ':root, :root.dark, :root[data-workbench-palette], :root[data-workbench-palette].dark {',
      `  ${rootBlock}`,
      '}',
      'html, body { background-color: var(--background) !important; }',
      `.channels, :is(.storage-overview, .storage-contents) { --channel-line: ${border ?? 'initial'} !important; --channel-secondary: ${text2 ?? 'initial'} !important; --channel-tertiary: ${text3 ?? 'initial'} !important; --workbench-button-hover: ${surfaceHover ?? 'initial'} !important; --workbench-elevated-panel: ${surface ?? 'initial'} !important; --workbench-elevated-text: ${text ?? 'initial'} !important; }`,
    ].join('\n')
  }

  function applyTheme(payload: any): void {
    if (!payload || (payload.theme !== 'light' && payload.theme !== 'dark')) return
    const tokens = payload.tokens && typeof payload.tokens === 'object' ? payload.tokens : {}
    state.theme = payload
    const root = doc.documentElement
    const isDark = payload.theme === 'dark'
    if (root) {
      if (root.classList.contains('dark') !== isDark) root.classList.toggle('dark', isDark)
      if (root.style.colorScheme !== payload.theme) root.style.colorScheme = payload.theme
      if (!root.hasAttribute('data-workbench-palette')) root.setAttribute('data-workbench-palette', '')
    }
    const style = ensureStyleElement()
    const css = buildThemeCss(tokens, payload.theme)
    if (style.textContent !== css) style.textContent = css
  }

  function proxyAgentEntries(): void {
    // 上游“Agent配置 / 插件”入口改为打开 Tarness 原生 OMP 同步面板。
    const candidates = doc.querySelectorAll('button, a, [role="button"], [role="tab"], [role="menuitem"]')
    for (const node of Array.from(candidates) as any[]) {
      const text = String(node.textContent || '').replace(/\s+/g, '')
      if (text === 'Agent配置' || text === 'Agent配置与插件') node.setAttribute('data-tarness-proxy', 'agent')
      else if (text === '插件' || text === '插件管理') node.setAttribute('data-tarness-proxy', 'plugins')
      else if (node.getAttribute && node.getAttribute('data-tarness-proxy')) node.removeAttribute('data-tarness-proxy')
    }
  }

  function installAgentEntryProxy(): void {
    if (!doc || typeof doc.addEventListener !== 'function') return
    doc.addEventListener('click', (event: any) => {
      const target = event && event.target
      if (!target || typeof target.closest !== 'function') return
      const entry = target.closest('[data-tarness-proxy]')
      if (!entry) return
      const kind = entry.getAttribute('data-tarness-proxy') === 'plugins' ? 'plugins' : 'agent'
      event.preventDefault()
      event.stopPropagation()
      if (host && typeof host.openAgentPanel === 'function') {
        void Promise.resolve(host.openAgentPanel(kind)).catch(() => undefined)
      }
    }, true)
  }

  function hideUpstreamChrome(): void {
    proxyAgentEntries()
    const brandLinks = doc.querySelectorAll('header a[href="/"]')
    for (const link of Array.from(brandLinks) as any[]) {
      const hasLogo = typeof link.querySelector === 'function' && link.querySelector('span[style*="logo.svg"]') !== null
      const text = (link.textContent || '').trim()
      if (hasLogo || text === '无限画布') link.setAttribute('data-tarness-brand-hidden', 'true')
    }
    const tabs = doc.querySelectorAll('[role="dialog"] button[role="tab"]')
    for (const tab of Array.from(tabs) as any[]) {
      const text = (tab.textContent || '').trim()
      if (text === '渠道' || text === '模型配置' || text === '渠道配置') tab.setAttribute('data-tarness-hidden', 'true')
    }
    if (doc.title !== DESIRED_TITLE) doc.title = DESIRED_TITLE
  }

  function installFetchGuard(): void {
    const originalFetch = win.fetch
    if (typeof originalFetch !== 'function' || originalFetch.__tarnessGuarded === true) return
    const guarded = function (input: any, init?: any): any {
      try {
        const rawUrl = typeof input === 'string'
          ? input
          : input && typeof input.url === 'string'
            ? input.url
            : String(input)
        const base = (win.location && typeof win.location.href === 'string') ? win.location.href : 'http://127.0.0.1/'
        const url = new win.URL(rawUrl, base)
        const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase()
        if (/^\/api\/channels(?:\/|$)/.test(url.pathname) && method !== 'GET' && method !== 'HEAD') {
          const blockedBody = JSON.stringify({ error: 'channels_managed_by_tarness', message: '模型配置由 Tarness 统一管理' })
          const blocked = (): any => {
            const ResponseCtor = win.Response || globalThis.Response
            if (typeof ResponseCtor === 'function') {
              return Promise.resolve(new ResponseCtor(blockedBody, { status: 403, headers: { 'content-type': 'application/json' } }))
            }
            return Promise.reject(new Error('模型配置由 Tarness 统一管理'))
          }
          let channels: any[] | undefined
          try {
            const rawBody = init && typeof init.body === 'string' ? init.body : ''
            const parsed = rawBody ? JSON.parse(rawBody) : undefined
            channels = Array.isArray(parsed && parsed.channels) ? parsed.channels : undefined
          } catch {
            /* 非 JSON 请求体按受管写入拦截 */
          }
          // 画布首次启动时若本地还没有渠道文件，会在 GET 返回 null 后回写一份上游默认渠道。
          // 这是上游初始化流程，不是用户改模型配置；只有“当前确实为空且写入的是默认占位渠道”才放行，
          // 否则画布启动会因 403 卡在“暂时无法打开工作台”。
          const onlyDefaultPlaceholder = channels !== undefined
            && channels.length === 1
            && channels[0]
            && channels[0].id === 'default'
            && (!Array.isArray(channels[0].groups) || channels[0].groups.length === 0)
          if (onlyDefaultPlaceholder) {
            return originalFetch.call(win, '/api/channels', { method: 'GET' })
              .then((response: any) => response && typeof response.json === 'function' ? response.json().catch(() => null) : null)
              .then((current: any) => {
                const empty = current === null || current === undefined || current.channels === null || current.channels === undefined
                return empty ? originalFetch.call(win, input, init) : blocked()
              })
              .catch(() => blocked())
          }
          return blocked()
        }
      } catch {
        /* URL 解析失败时按原请求放行 */
      }
      return originalFetch.call(win, input, init)
    }
    guarded.__tarnessGuarded = true
    win.fetch = guarded
  }

  function installInputAdapter(): void {
    const InputCtor = win.HTMLInputElement
    if (InputCtor && InputCtor.prototype && typeof InputCtor.prototype.click === 'function') {
      const proto = InputCtor.prototype
      if (proto.__tarnessFileClickPatched !== true) {
        const nativeClick = proto.click
        proto.click = function (this: any, ...args: any[]): any {
          if (this && this.type === 'file' && host && typeof host.pickFiles === 'function') {
            const input = this
            const directory = Boolean(input.webkitdirectory || input.webkitDirectory)
            void Promise.resolve(host.pickFiles({
              ...(directory ? { directory: true } : {}),
              ...(input.multiple ? { multiple: true } : {}),
              ...(input.accept ? { accept: String(input.accept) } : {}),
            })).then((result: any) => {
              if (!result || result.canceled) {
                input.dispatchEvent(new win.Event('cancel'))
                return
              }
              try {
                const DataTransferCtor = win.DataTransfer || globalThis.DataTransfer
                const dataTransfer = new DataTransferCtor()
                for (const entry of result.files || []) {
                  const rawBytes = entry.bytes
                  const bytes = rawBytes instanceof Uint8Array
                    ? rawBytes
                    : rawBytes instanceof ArrayBuffer
                      ? new Uint8Array(rawBytes)
                      : new Uint8Array(rawBytes ?? [])
                  const file = new win.File([bytes], String(entry.name || 'file'), {
                    type: String(entry.type || ''),
                    lastModified: Number(entry.lastModified) || Date.now(),
                  })
                  if (entry.relativePath) {
                    try {
                      Object.defineProperty(file, 'webkitRelativePath', { value: String(entry.relativePath) })
                    } catch {
                      /* ignore */
                    }
                  }
                  dataTransfer.items.add(file)
                }
                input.files = dataTransfer.files
                input.dispatchEvent(new win.Event('change', { bubbles: true }))
              } catch (error) {
                console.error('[tarness] 填充画布文件选择失败', error)
                input.dispatchEvent(new win.Event('cancel'))
              }
            }).catch((error: any) => {
              console.error('[tarness] 画布文件选择失败', error)
              try { input.dispatchEvent(new win.Event('cancel')) } catch { /* ignore */ }
            })
            return
          }
          return nativeClick.apply(this, args)
        }
        proto.__tarnessFileClickPatched = true
      }
    }

    if (host && typeof host.pickDirectory === 'function') {
      win.showDirectoryPicker = async function (options?: any): Promise<any> {
        const result = await host.pickDirectory({
          ...(options && typeof options.id === 'string' ? { title: options.id } : {}),
        })
        if (!result || result.canceled) {
          throw new win.DOMException('The user aborted a request.', 'AbortError')
        }
        return {
          kind: 'directory',
          name: result.name,
          __tarnessPath: result.path,
          path: result.path,
          queryPermission: async () => 'granted',
          requestPermission: async () => 'granted',
        }
      }
    }

    if (host && typeof host.pickFiles === 'function') {
      win.showOpenFilePicker = async function (options?: any): Promise<any[]> {
        const accept = options && Array.isArray(options.types)
          ? options.types.map((entry: any) => entry && entry.accept ? Object.values(entry.accept).flat().join(',') : '').filter(Boolean).join(',')
          : undefined
        const result = await host.pickFiles({
          ...(options && options.multiple ? { multiple: true } : {}),
          ...(accept ? { accept } : {}),
        })
        if (!result || result.canceled) {
          throw new win.DOMException('The user aborted a request.', 'AbortError')
        }
        return (result.files || []).map((entry: any) => ({
          kind: 'file',
          name: entry.name,
          __tarnessPath: entry.path,
          path: entry.path,
          async getFile() {
            const rawBytes = entry.bytes
            const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes ?? [])
            return new win.File([bytes], String(entry.name || 'file'), {
              type: String(entry.type || ''),
              lastModified: Number(entry.lastModified) || Date.now(),
            })
          },
        }))
      }
    }
  }

  let chromeTimer: any
  function scheduleChromeScan(): void {
    if (chromeTimer !== undefined) return
    chromeTimer = setTimeout(() => {
      chromeTimer = undefined
      hideUpstreamChrome()
    }, 120)
  }

  function boot(): void {
    hideUpstreamChrome()
    installAgentEntryProxy()
    installFetchGuard()
    installInputAdapter()
    ensureStyleElement()
    if (host && typeof host.subscribeTheme === 'function') {
      try {
        host.subscribeTheme((payload: any) => applyTheme(payload))
      } catch (error) {
        console.error('[tarness] 订阅画布主题失败', error)
      }
    }
    if (host && typeof host.bootstrap === 'function') {
      void Promise.resolve(host.bootstrap()).then((payload: any) => {
        if (payload) {
          if (payload.theme) applyTheme(payload.theme)
          if (payload.workspaceDirectory) state.workspaceDirectory = String(payload.workspaceDirectory)
        }
        scheduleChromeScan()
      }).catch((error: any) => {
        console.error('[tarness] 读取画布启动配置失败', error)
      })
    }
    const root = doc.documentElement
    if (root && typeof win.MutationObserver === 'function') {
      const rootObserver = new win.MutationObserver(() => {
        if (!state.theme) return
        const isDark = state.theme.theme === 'dark'
        const mismatched = root.classList.contains('dark') !== isDark
          || root.style.colorScheme !== state.theme.theme
          || !root.hasAttribute('data-workbench-palette')
        if (mismatched) applyTheme(state.theme)
      })
      rootObserver.observe(root, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme', 'data-workbench-palette', 'data-palette', 'data-density'],
      })
      doc.__tarnessRootObserver = rootObserver
    }
    if (doc.body && typeof win.MutationObserver === 'function') {
      const bodyObserver = new win.MutationObserver(() => scheduleChromeScan())
      bodyObserver.observe(doc.body, { childList: true, subtree: true })
      doc.__tarnessBodyObserver = bodyObserver
    }
    if (doc.head && typeof win.MutationObserver === 'function') {
      const headObserver = new win.MutationObserver(() => {
        if (doc.title !== DESIRED_TITLE) doc.title = DESIRED_TITLE
      })
      headObserver.observe(doc.head, { childList: true, subtree: true, characterData: true })
      doc.__tarnessHeadObserver = headObserver
    }
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', boot, { once: true })
  } else {
    boot()
  }
}
