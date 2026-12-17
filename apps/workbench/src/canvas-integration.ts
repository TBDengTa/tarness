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
  const CONFIG_STORE_KEY = 'infinite-canvas-v1:ai_config_store'
  const AUDIO_VOICE_LABELS_ZH: Record<string, string> = {
    alloy: '合金',
    ash: '灰烬',
    ballad: '歌谣',
    coral: '珊瑚',
    echo: '回声',
    fable: '寓言',
    nova: '新星',
    onyx: '黑曜石',
    sage: '鼠尾草',
    shimmer: '微光',
    verse: '诗篇',
    marin: '海风',
    cedar: '雪松',
  }
  const HIDDEN_SETTINGS_TABS = new Set([
    '渠道',
    '模型配置',
    '渠道配置',
    'Agent配置',
    'Agent配置与插件',
    'Agent',
    'MCP',
    'MCP配置',
    '插件',
    '插件管理',
    '本地代理',
    '对象存储',
    '本地存储',
  ])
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

  const state: { theme: any; workspaceDirectory: string | undefined; hiddenTabRedirectPending: boolean } = {
    theme: undefined,
    workspaceDirectory: undefined,
    hiddenTabRedirectPending: false,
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
      if (root.getAttribute('data-theme') !== payload.theme) root.setAttribute('data-theme', payload.theme)
      if (root.style.colorScheme !== payload.theme) root.style.colorScheme = payload.theme
      if (!root.hasAttribute('data-workbench-palette')) root.setAttribute('data-workbench-palette', '')
    }
    const style = ensureStyleElement()
    const css = buildThemeCss(tokens, payload.theme)
    if (style.textContent !== css) style.textContent = css
  }

  function localizedVoiceLabel(raw: unknown): string | undefined {
    return AUDIO_VOICE_LABELS_ZH[String(raw ?? '').trim().toLowerCase()]
  }

  function migrateStoredConfigRaw(raw: string): string {
    try {
      const parsed = JSON.parse(raw)
      const options = parsed && parsed.state && parsed.state.config && parsed.state.config.generationOptions
        ? parsed.state.config.generationOptions.audioVoice
        : undefined
      if (!Array.isArray(options)) return raw
      let changed = false
      for (const option of options as any[]) {
        if (!option || typeof option.label !== 'string') continue
        const zh = localizedVoiceLabel(option.label)
        if (zh && option.label !== zh) {
          option.label = zh
          changed = true
        }
      }
      return changed ? JSON.stringify(parsed) : raw
    } catch {
      return raw
    }
  }

  function migrateStoredVoiceLabels(): void {
    try {
      const storage = win.localStorage
      if (!storage) return
      const raw = storage.getItem(CONFIG_STORE_KEY)
      if (!raw) return
      const next = migrateStoredConfigRaw(raw)
      if (next !== raw) storage.setItem(CONFIG_STORE_KEY, next)
    } catch {
      /* localStorage 不可用或格式异常时由 DOM 兜底本地化 */
    }
  }

  function installStorageLabelHooks(): void {
    if (win.__tarnessStorageHooksInstalled__ === true) return
    try {
      const StorageCtor = win.Storage
      const proto = StorageCtor && StorageCtor.prototype
      if (!proto || typeof proto.getItem !== 'function' || typeof proto.setItem !== 'function') return
      const nativeGet = proto.getItem
      const nativeSet = proto.setItem
      proto.getItem = function (this: any, key: any): any {
        const value = nativeGet.call(this, key)
        if (String(key) !== CONFIG_STORE_KEY || typeof value !== 'string') return value
        const next = migrateStoredConfigRaw(value)
        if (next !== value) {
          try {
            nativeSet.call(this, key, next)
          } catch {
            /* 写入失败时至少返回中文标签视图 */
          }
        }
        return next
      }
      proto.setItem = function (this: any, key: any, value: any): any {
        if (String(key) === CONFIG_STORE_KEY && typeof value === 'string') {
          return nativeSet.call(this, key, migrateStoredConfigRaw(value))
        }
        return nativeSet.call(this, key, value)
      }
      win.__tarnessStorageHooksInstalled__ = true
    } catch {
      /* 无法挂接 Storage 时继续走 DOM 与启动迁移 */
    }
  }

  function hasVoiceSectionLabel(container: any, button: any): boolean {
    const normalize = (text: unknown): string => String(text || '').replace(/\s+/g, '').replace(/\d+\/\d+$/, '')
    for (const child of Array.from(container.children || []) as any[]) {
      if (child === button || (child.contains && child.contains(button))) continue
      const candidates: any[] = [child]
      if (child.children && child.children.length > 0) candidates.push(child.children[0])
      for (const node of candidates) {
        const text = normalize(node && node.textContent)
        if (text === '声音' || text === '音频声音') return true
      }
    }
    return false
  }

  function localizeAudioVoiceLabels(): void {
    const buttons = doc.querySelectorAll('button, [role="button"], [role="radio"], [role="option"]')
    for (const button of Array.from(buttons) as any[]) {
      const current = String(button.textContent || '').trim()
      if (!localizedVoiceLabel(current)) continue
      let inVoiceSection = false
      let ancestor = button.parentElement
      for (let depth = 0; ancestor && depth < 2; depth += 1, ancestor = ancestor.parentElement) {
        if (ancestor === doc.body || ancestor === doc.documentElement) break
        if (hasVoiceSectionLabel(ancestor, button)) {
          inVoiceSection = true
          break
        }
      }
      if (!inVoiceSection) continue
      const replaceText = (node: any): void => {
        for (const child of Array.from(node.childNodes || []) as any[]) {
          if (child.nodeType === 3) {
            const label = localizedVoiceLabel(child.nodeValue)
            if (label) child.nodeValue = String(child.nodeValue).replace(String(child.nodeValue).trim(), label)
          } else if (child.nodeType === 1) {
            replaceText(child)
          }
        }
      }
      replaceText(button)
    }
  }

  function localizeAudioSummaryLabels(): void {
    // React 会把摘要拆成多个文本节点（如 "Alloy" / " · " / "MP3" / " · " / "1x"），
    // 因此按叶子元素拼接后的整体文本判断，再只替换开头的音色文本节点。
    const elements = doc.querySelectorAll('span, button, p, div')
    for (const el of Array.from(elements) as any[]) {
      if (el.children && el.children.length > 0) continue
      const text = String(el.textContent || '').trim()
      const summary = /^([A-Za-z]+)(\s*·\s*.+)$/.exec(text)
      if (!summary) continue
      const voice = summary[1]
      const rest = summary[2]
      if (!voice || !rest || !/(\d+(?:\.\d+)?x)$/.test(rest.trim())) continue
      const zh = localizedVoiceLabel(voice)
      if (!zh) continue
      for (const child of Array.from(el.childNodes || []) as any[]) {
        if (child.nodeType !== 3) continue
        const value = String(child.nodeValue || '')
        const lead = /^\s*([A-Za-z]+)/.exec(value)
        if (!lead || !lead[1] || lead[1].toLowerCase() !== voice.toLowerCase()) continue
        const next = value.replace(lead[1], zh)
        if (next !== value) child.nodeValue = next
        break
      }
    }
  }

  function hideUpstreamChrome(): void {
    localizeAudioVoiceLabels()
    localizeAudioSummaryLabels()
    const brandLinks = doc.querySelectorAll('header a[href="/"]')
    for (const link of Array.from(brandLinks) as any[]) {
      const hasLogo = typeof link.querySelector === 'function' && link.querySelector('span[style*="logo.svg"]') !== null
      const text = (link.textContent || '').trim()
      if (hasLogo || text === '无限画布') link.setAttribute('data-tarness-brand-hidden', 'true')
    }
    const tabs = Array.from(doc.querySelectorAll('[role="dialog"] button[role="tab"]')) as any[]
    let activeHidden = false
    let firstVisible: any
    for (const tab of tabs) {
      const text = String(tab.textContent || '').replace(/\s+/g, '')
      if (HIDDEN_SETTINGS_TABS.has(text)) {
        if (tab.getAttribute('data-tarness-hidden') !== 'true') tab.setAttribute('data-tarness-hidden', 'true')
        if (tab.getAttribute('data-state') === 'active' || tab.getAttribute('aria-selected') === 'true') activeHidden = true
      } else if (!firstVisible && tab.getAttribute('data-tarness-hidden') !== 'true') {
        firstVisible = tab
      }
    }
    if (activeHidden && firstVisible) {
      if (!state.hiddenTabRedirectPending) {
        state.hiddenTabRedirectPending = true
        // Radix Tabs 通过 pointerdown/mousedown 激活页签，单纯 click() 不会切换。
        for (const type of ['pointerdown', 'mousedown', 'mouseup']) {
          try {
            firstVisible.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
          } catch {
            /* 环境不支持 MouseEvent 时继续尝试 click */
          }
        }
        if (typeof firstVisible.click === 'function') firstVisible.click()
      }
    } else {
      state.hiddenTabRedirectPending = false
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
    installStorageLabelHooks()
    migrateStoredVoiceLabels()
    hideUpstreamChrome()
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
          || root.getAttribute('data-theme') !== state.theme.theme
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
      bodyObserver.observe(doc.body, { childList: true, subtree: true, characterData: true })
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

  installStorageLabelHooks()
  migrateStoredVoiceLabels()
  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', boot, { once: true })
  } else {
    boot()
  }
}
