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
    '[data-tarness-upstream-agent-hidden="true"]',
    'html.tarness-agent-probing [data-radix-popper-content-wrapper]',
  ].join(',\n')
  const AGENT_SEND_LABELS = ['发送消息', '重试发送']
  const AGENT_STOP_LABELS = ['停止回复', '取消发送']
  const AGENT_TOOL_STATUSES: Record<string, string> = {
    待确认: 'running',
    准备中: 'running',
    执行中: 'running',
    完成: 'done',
    已确认: 'done',
    失败: 'failed',
    已拒绝: 'failed',
  }
  const AGENT_BLOCK_TAGS = new Set([
    'P', 'DIV', 'LI', 'UL', 'OL', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'BLOCKQUOTE', 'TR', 'TABLE', 'HR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER',
  ])

  const state: {
    theme: any
    workspaceDirectory: string | undefined
    hiddenTabRedirectPending: boolean
    agentModels: any[]
    agentLastSnapshot: string
    agentScanTimer: any
    agentChatTabPending: boolean
  } = {
    theme: undefined,
    workspaceDirectory: undefined,
    hiddenTabRedirectPending: false,
    agentModels: [],
    agentLastSnapshot: '',
    agentScanTimer: undefined,
    agentChatTabPending: false,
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
      `.tarness-picker { width: min(346px, calc(100vw - 24px)) !important; border: 1px solid var(--border); border-radius: 14px !important; box-shadow: 0 12px 36px #1713341a !important; }
       .tarness-picker [role=listbox] { max-height: min(38vh, 300px); overflow-y: auto; }
       .tarness-picker [role=option] { border-radius: 8px; font-size: 13px; text-align: left; }
       .tarness-picker [role=option]:is(:hover,[aria-selected=true]), .tarness-filters [aria-pressed=true] { background: var(--canvas-toolbar-activeBg) !important; color: var(--canvas-toolbar-activeText) !important; }
       .tarness-filters { display: flex; gap: 5px; overflow-x: auto; padding: 6px 8px; scrollbar-width: thin; }
       .tarness-filters button { white-space: nowrap; border: 1px solid var(--border); border-radius: 16px; padding: 3px 10px; font-size: 12px; cursor: pointer; }
       [data-tarness-filtered] { display: none !important; }
       .tarness-efforts { display: flex !important; gap: 6px; }
       .tarness-efforts button { flex: 1; cursor: pointer; font-size: 13px; }
       .tarness-efforts button:hover { background: var(--canvas-toolbar-activeBg); }`,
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

  function normalizeAgentText(value: unknown): string {
    return String(value ?? '').replace(/\s+/g, ' ').trim()
  }

  function markAgentHidden(el: any): void {
    if (!el || typeof el.setAttribute !== 'function') return
    if (el.getAttribute('data-tarness-upstream-agent-hidden') !== 'true') {
      el.setAttribute('data-tarness-upstream-agent-hidden', 'true')
    }
  }

  function getAgentPanel(): any {
    const asides = Array.from(doc.querySelectorAll('aside[data-canvas-shortcuts-ignore="true"]')) as any[]
    for (const aside of asides) {
      if (!aside || typeof aside.querySelector !== 'function') continue
      if (aside.querySelector('textarea.agent-chat-input') || aside.querySelector('button[aria-label="新对话"]')) return aside
    }
    return null
  }

  function ensureAgentChatTab(): any {
    const aside = getAgentPanel()
    if (!aside) return null
    if (aside.querySelector('textarea.agent-chat-input')) return aside
    const tabs = Array.from(aside.querySelectorAll('[role="tab"]')) as any[]
    const chatTab = tabs.find((tab: any) => normalizeAgentText(tab.textContent) === '聊天')
    if (chatTab && chatTab.getAttribute('aria-selected') !== 'true' && !state.agentChatTabPending) {
      state.agentChatTabPending = true
      pressAgentButton(chatTab)
      setTimeout(() => {
        state.agentChatTabPending = false
        scheduleAgentScan()
      }, 140)
    }
    return aside
  }

  function pressAgentButton(el: any): boolean {
    if (!el || el.disabled || typeof el.dispatchEvent !== 'function') return false
    try {
      const base = { bubbles: true, cancelable: true, button: 0, buttons: 1 }
      if (typeof win.PointerEvent === 'function') {
        el.dispatchEvent(new win.PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }))
      }
      el.dispatchEvent(new win.MouseEvent('mousedown', base))
      if (typeof win.PointerEvent === 'function') {
        el.dispatchEvent(new win.PointerEvent('pointerup', { ...base, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }))
      }
      el.dispatchEvent(new win.MouseEvent('mouseup', { ...base, buttons: 0 }))
      if (typeof el.click === 'function') el.click()
      return true
    } catch {
      try {
        if (typeof el.click === 'function') {
          el.click()
          return true
        }
      } catch {
        /* ignore */
      }
    }
    return false
  }

  function waitAgentMs(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  async function waitAgentFor<T>(getter: () => T | undefined | null, timeoutMs = 800, intervalMs = 40): Promise<T | undefined> {
    const started = Date.now()
    while (Date.now() - started <= timeoutMs) {
      const value = getter()
      if (value) return value
      await waitAgentMs(intervalMs)
    }
    const last = getter()
    return last || undefined
  }

  function findAgentButton(aside: any, labels: string[]): any {
    if (!aside || typeof aside.querySelectorAll !== 'function') return null
    const buttons = Array.from(aside.querySelectorAll('button')) as any[]
    return buttons.find((button: any) => labels.includes(String(button.getAttribute('aria-label') || '').trim())) || null
  }

  function findAgentComposer(aside: any): any {
    const textarea = aside && aside.querySelector ? aside.querySelector('textarea.agent-chat-input') : null
    if (!textarea) return null
    let node = textarea.parentElement
    for (let depth = 0; node && depth < 6; depth += 1, node = node.parentElement) {
      const buttons = Array.from(node.querySelectorAll('button')) as any[]
      const hasAction = buttons.some((button: any) => {
        const label = String(button.getAttribute('aria-label') || '').trim()
        return AGENT_SEND_LABELS.includes(label) || AGENT_STOP_LABELS.includes(label)
      })
      if (hasAction) return node
    }
    return textarea.parentElement?.parentElement ?? null
  }

  function findAgentModelTrigger(aside: any): any {
    const composer = findAgentComposer(aside)
    if (!composer) return null
    const buttons = Array.from(composer.querySelectorAll('button')) as any[]
    return buttons.find((button: any) => {
      if (button.getAttribute('aria-label')) return false
      if (button.getAttribute('role') === 'tab') return false
      return Boolean(button.getAttribute('title') || button.querySelector('span.truncate'))
    }) || buttons.find((button: any) => !button.getAttribute('aria-label')) || null
  }

  function readAgentModelLabel(aside: any): string | undefined {
    const trigger = findAgentModelTrigger(aside)
    if (!trigger) return undefined
    const span = trigger.querySelector('span.truncate')
    const text = normalizeAgentText(span ? span.textContent : trigger.textContent)
    return text || undefined
  }

  function readAgentAlert(aside: any): string | undefined {
    if (!aside) return undefined
    const alert = aside.querySelector('p[role="alert"]')
    if (!alert) return undefined
    const text = readAgentReadableText(alert)
    return text || undefined
  }

  function readAgentReadableText(root: any): string {
    let output = ''
    const walk = (node: any): void => {
      if (!node) return
      if (node.nodeType === 3) {
        output += String(node.nodeValue || '')
        return
      }
      if (node.nodeType !== 1) return
      const tag = String(node.tagName || '').toUpperCase()
      if (tag === 'BUTTON' || tag === 'SVG' || tag === 'IMG' || tag === 'STYLE' || tag === 'SCRIPT' || tag === 'NOSCRIPT') return
      if (tag === 'BR') {
        output += '\n'
        return
      }
      const block = AGENT_BLOCK_TAGS.has(tag)
      if (block) output += '\n'
      const children = Array.from(node.childNodes || []) as any[]
      for (const child of children) walk(child)
      if (block) output += '\n'
    }
    walk(root)
    return output
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  function readAgentToolRow(el: any): { label: string; status: string } {
    let statusText = ''
    let statusRaw = ''
    const candidates = Array.from(el.querySelectorAll('span,div')) as any[]
    for (const node of candidates) {
      const text = normalizeAgentText(node.textContent)
      if (text && text.length <= 4 && AGENT_TOOL_STATUSES[text]) {
        statusRaw = text
        statusText = AGENT_TOOL_STATUSES[text] || ''
        break
      }
    }
    const labelNode = el.querySelector('span.font-medium')
    let label = normalizeAgentText(labelNode ? labelNode.textContent : '')
    if (!label) {
      label = readAgentReadableText(el)
      if (statusRaw) label = label.replace(statusRaw, '').trim()
    }
    return { label: label || '画布操作', status: statusText || 'done' }
  }

  function readAgentMessages(aside: any): any[] {
    const messages: any[] = []
    const log = aside ? aside.querySelector('[role="log"]') : null
    if (!log) return messages
    let container: any = null
    const bubble = log.querySelector('.is-user, .is-assistant')
    if (bubble && bubble.parentElement) {
      container = bubble.parentElement
    } else {
      const tool = log.querySelector('.not-prose')
      if (tool) {
        let node: any = tool
        while (node && node.parentElement && node.parentElement !== log) {
          if (node.parentElement.parentElement === log) {
            container = node.parentElement
            break
          }
          node = node.parentElement
        }
      }
      if (!container) {
        const notice = log.querySelector('p[role="status"]')
        if (notice && notice.parentElement && notice.parentElement !== log) container = notice.parentElement
      }
    }
    if (!container) return messages
    const children = Array.from(container.children || []) as any[]
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index]
      if (!child || typeof child.matches !== 'function') continue
      if (child.matches('.is-user')) {
        const textNode = child.querySelector('.whitespace-pre-wrap') || child
        const text = readAgentReadableText(textNode)
        if (text) messages.push({ id: `msg-${index}`, role: 'user', text })
        continue
      }
      if (child.matches('.is-assistant')) {
        const response = child.querySelector('.agent-streamdown') || child
        const text = readAgentReadableText(response)
        if (text) messages.push({ id: `msg-${index}`, role: 'assistant', text })
        continue
      }
      if (child.matches('p[role="status"]')) {
        const text = readAgentReadableText(child)
        if (text) {
          const looksLikeError = /(未完成|失败|不可用|不支持|异常|错误|无法|请检查|请稍后|请先|尚未)/.test(text)
          messages.push({ id: `msg-${index}`, role: looksLikeError ? 'error' : 'notice', text })
        }
        continue
      }
      const toolRoot = child.matches('.not-prose') ? child : (child.querySelector ? child.querySelector('.not-prose') : null)
      if (toolRoot) {
        const tool = readAgentToolRow(toolRoot)
        messages.push({ id: `msg-${index}`, role: 'tool', text: tool.label, label: tool.label, status: tool.status })
        continue
      }
      if (child.querySelector && !child.querySelector('.is-user,.is-assistant')) {
        const badge = (Array.from(child.querySelectorAll('span')) as any[]).find((span: any) => {
          const text = normalizeAgentText(span.textContent)
          return text.length > 0 && text.length <= 4 && Boolean(AGENT_TOOL_STATUSES[text])
        })
        if (badge) {
          const tool = readAgentToolRow(child)
          messages.push({ id: `msg-${index}`, role: 'tool', text: tool.label, label: tool.label, status: tool.status })
        }
      }
    }
    return messages
  }

  function syncAgentModelSelection(aside: any): string | undefined {
    const modelLabel = readAgentModelLabel(aside)
    if (state.agentModels.length > 0) {
      if (modelLabel && state.agentModels.some((item: any) => item.label === modelLabel)) {
        // The composer only displays a label. Preserve the channel chosen in the list.
        const active = state.agentModels.find(item => item.selected && item.label === modelLabel)
          ?? state.agentModels.find(item => item.label === modelLabel)
        state.agentModels = state.agentModels.map((item: any) => ({
          ...item,
          selected: item === active,
        }))
      } else {
        state.agentModels = state.agentModels.map((item: any) => {
          const next = { ...item }
          delete next.selected
          return next
        })
      }
    }
    return modelLabel
  }

  function scanAgentState(): any {
    const aside = getAgentPanel()
    const projectMatch = /\/canvas\/([^/?#]+)/.exec(String((win.location && win.location.pathname) || ''))
    let projectId: string | undefined
    if (projectMatch && projectMatch[1]) {
      try {
        projectId = decodeURIComponent(projectMatch[1])
      } catch {
        projectId = projectMatch[1]
      }
    }
    const snapshot: any = {
      available: false,
      ready: false,
      running: false,
      messages: [],
      models: state.agentModels.map((item: any) => ({ ...item })),
      updatedAt: Date.now(),
    }
    if (projectId) snapshot.projectId = projectId
    if (!aside) return snapshot
    const textarea = aside.querySelector('textarea.agent-chat-input')
    if (textarea) {
      snapshot.available = true
      snapshot.ready = !textarea.readOnly
    }
    const messages = readAgentMessages(aside)
    snapshot.messages = messages
    const stopButton = findAgentButton(aside, AGENT_STOP_LABELS)
    const log = aside.querySelector('[role="log"]')
    const thinkingNode = log ? log.querySelector('[role="status"][aria-live="polite"]') : null
    const thinking = thinkingNode ? normalizeAgentText(thinkingNode.textContent) : ''
    snapshot.running = Boolean(stopButton) || Boolean(thinking) || messages.some((item: any) => item.role === 'tool' && item.status === 'running')
    if (thinking) snapshot.thinking = thinking
    const modelLabel = syncAgentModelSelection(aside)
    if (modelLabel) snapshot.model = modelLabel
    snapshot.models = state.agentModels.map((item: any) => ({ ...item }))
    const alert = readAgentAlert(aside)
    if (alert) snapshot.alert = alert
    return snapshot
  }

  function publishAgentSnapshot(snapshot?: any): any {
    const next = snapshot || scanAgentState()
    const signature = JSON.stringify({ ...next, updatedAt: 0 })
    if (signature !== state.agentLastSnapshot) {
      state.agentLastSnapshot = signature
      if (host && typeof host.reportAgentSnapshot === 'function') {
        try {
          void Promise.resolve(host.reportAgentSnapshot(next)).catch(() => undefined)
        } catch {
          /* ignore */
        }
      }
    }
    return next
  }

  function scheduleAgentScan(): void {
    if (state.agentScanTimer !== undefined) return
    state.agentScanTimer = setTimeout(() => {
      state.agentScanTimer = undefined
      publishAgentSnapshot()
    }, 90)
  }

  function hideUpstreamAgent(): void {
    const buttons = Array.from(doc.querySelectorAll('button')) as any[]
    for (const button of buttons) {
      if (button.getAttribute('role') === 'tab') continue
      if (button.closest && button.closest('[role="dialog"]')) continue
      if (normalizeAgentText(button.textContent) !== 'Agent') continue
      markAgentHidden(button)
      const parent = button.parentElement
      if (parent && parent !== doc.body && normalizeAgentText(parent.textContent) === 'Agent') markAgentHidden(parent)
    }
    const aside = ensureAgentChatTab()
    if (!aside) return
    markAgentHidden(aside)
    const wrapper = aside.parentElement
    if (wrapper && wrapper !== doc.body && wrapper !== doc.documentElement) markAgentHidden(wrapper)
    const resizer = aside.querySelector('button[aria-label="调整右侧面板宽度"]')
    if (resizer) markAgentHidden(resizer)
  }

  async function closeAgentPopover(trigger: any): Promise<void> {
    const findPopover = (): any => doc.querySelector(
      '[role="listbox"][aria-label="模型列表"], [data-radix-popper-content-wrapper] [data-slot="popover-content"], [data-radix-popper-content-wrapper] input[placeholder^="搜索模型"], [data-radix-popper-content-wrapper] input[placeholder*="Search model"]',
    )
    const isOpen = (): boolean => Boolean(findPopover())
    if (!isOpen()) return
    try {
      const target = doc.activeElement || doc.body || doc
      const eventInit: any = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }
      const event = new win.KeyboardEvent('keydown', eventInit)
      target.dispatchEvent(event)
      if (target !== doc) doc.dispatchEvent(new win.KeyboardEvent('keydown', eventInit))
    } catch {
      /* ignore */
    }
    await waitAgentFor(() => !isOpen(), 180, 30)
    if (isOpen() && trigger) {
      pressAgentButton(trigger)
      await waitAgentFor(() => !isOpen(), 200, 30)
    }
    // 上游在空模型时渲染的是普通提示气泡而不是模型列表，Escape/按钮有时关不掉；再点一次页面空白兜底。
    if (isOpen()) {
      try {
        const body = doc.body
        if (body && typeof body.dispatchEvent === 'function') {
          body.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }))
          body.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
          body.click()
        }
      } catch {
        /* ignore */
      }
      await waitAgentFor(() => !isOpen(), 160, 30)
    }
  }

  async function probeAgentModels(selectValue?: string): Promise<any> {
    ensureAgentChatTab()
    const aside = await waitAgentFor(() => {
      const panel = getAgentPanel()
      return panel && panel.querySelector('textarea.agent-chat-input') ? panel : undefined
    }, 400, 40)
    if (!aside) return { ok: false, error: '画布 Agent 尚未就绪，请等待画布加载完成后再试。' }
    const trigger = findAgentModelTrigger(aside)
    if (!trigger) return { ok: false, error: '画布模型选择器尚未就绪，请稍后重试。' }
    const root = doc.documentElement
    if (root) root.classList.add('tarness-agent-probing')
    let outcome: any
    try {
      pressAgentButton(trigger)
      const listbox = await waitAgentFor(() => doc.querySelector('[role="listbox"][aria-label="模型列表"]'), 900, 40)
      if (!listbox) {
        outcome = { ok: false, error: '无法读取画布模型列表，请稍后重试。' }
      } else {
        const options = Array.from(listbox.querySelectorAll('button[role="option"], [role="option"]')) as any[]
        const entries = options.map((option: any) => {
          const main = option.querySelector('span.min-w-0.flex-1') || option
          const labelNode = main.querySelector('span.block.truncate:not(.text-xs)') || main.children?.[0] || null
          const descNode = main.querySelector('span.block.truncate.text-xs') || null
          const label = normalizeAgentText(labelNode ? labelNode.textContent : '') || normalizeAgentText(main.textContent)
          const description = normalizeAgentText(descNode ? descNode.textContent : '')
          const value = description ? `${label}\u0000${description}` : label
          return {
            option,
            model: {
              value,
              label,
              ...(description ? { description } : {}),
              ...(option.getAttribute('aria-selected') === 'true' ? { selected: true } : {}),
            },
          }
        }).filter((entry: any) => Boolean(entry.model.label))
        const models = entries.map((entry: any) => entry.model)
        if (selectValue !== undefined) {
          const target = entries.find((entry: any) => entry.model.value === selectValue)
            || entries.find((entry: any) => entry.model.label === selectValue)
          if (!target) {
            outcome = { ok: false, error: '未找到所选模型，请刷新模型列表后重试。' }
          } else {
            if (!pressAgentButton(target.option)) return { ok: false, error: '当前模型不可选，请刷新列表后重试。' }
            await waitAgentFor(() => !doc.querySelector('[role="listbox"][aria-label="模型列表"]'), 500, 40)
            state.agentModels = models.map((model: any) => ({
              ...model,
              ...(model.value === target.model.value ? { selected: true } : { selected: false }),
            }))
            await waitAgentMs(80)
            const modelLabel = readAgentModelLabel(aside) || target.model.label
            outcome = { ok: true, models: state.agentModels.map((item: any) => ({ ...item })), model: modelLabel }
          }
        } else {
          const current = readAgentModelLabel(aside)
          const active = models.find(model => model.selected) ?? models.find(model => model.label === current)
          state.agentModels = models.map((model: any) => {
            const selected = model === active
            const next: any = { ...model }
            if (selected) next.selected = true
            else delete next.selected
            return next
          })
          outcome = { ok: true, models: state.agentModels.map((item: any) => ({ ...item })), model: current }
        }
      }
    } finally {
      await closeAgentPopover(trigger)
      if (root) root.classList.remove('tarness-agent-probing')
    }
    if (outcome && outcome.ok) scheduleAgentScan()
    return outcome
  }

  async function sendAgentText(text: string): Promise<any> {
    ensureAgentChatTab()
    const aside = await waitAgentFor(() => {
      const panel = getAgentPanel()
      return panel && panel.querySelector('textarea.agent-chat-input') ? panel : undefined
    }, 450, 40)
    if (!aside) return { ok: false, error: '画布 Agent 尚未就绪，请等待画布加载完成后再试。' }
    if (findAgentButton(aside, AGENT_STOP_LABELS)) {
      return { ok: false, error: 'Agent 正在回复，请稍候或先停止当前回复。' }
    }
    const textarea = aside.querySelector('textarea.agent-chat-input')
    if (!textarea) return { ok: false, error: '画布 Agent 尚未就绪，请等待画布加载完成后再试。' }
    if (textarea.readOnly) {
      const alertText = readAgentAlert(aside)
      return { ok: false, error: alertText || '画布聊天记录暂时不可用，请稍后重试。' }
    }
    const before = scanAgentState()
    try {
      const proto = win.HTMLTextAreaElement && win.HTMLTextAreaElement.prototype
      const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : undefined
      if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(textarea, text)
      else textarea.value = text
    } catch {
      textarea.value = text
    }
    textarea.dispatchEvent(new win.Event('input', { bubbles: true }))
    const sendButton = await waitAgentFor(() => {
      const button = findAgentButton(aside, AGENT_SEND_LABELS)
      return button && !button.disabled ? button : undefined
    }, 900, 40)
    if (!sendButton) {
      const alertText = readAgentAlert(aside)
      const current = scanAgentState()
      if (current.running) return { ok: false, error: 'Agent 正在回复，请稍候或先停止当前回复。' }
      return {
        ok: false,
        error: alertText || (textarea.readOnly
          ? '画布聊天记录暂时不可用，请稍后重试。'
          : '当前无法发送消息：请先在模型配置中启用可用的文本模型，并确认画布对话已加载完成。'),
      }
    }
    pressAgentButton(sendButton)
    const wanted = text.trim()
    const accepted = await waitAgentFor(() => {
      const current = scanAgentState()
      if (current.running) return current
      const lastUser = [...current.messages].reverse().find((item: any) => item.role === 'user')
      if (lastUser && String(lastUser.text || '').trim() === wanted) return current
      if (current.messages.length > before.messages.length) return current
      if (current.alert && current.alert !== before.alert) return current
      return undefined
    }, 2400, 60)
    if (!accepted) {
      const alertText = readAgentAlert(aside)
      const current = scanAgentState()
      if (current.running) return { ok: true, state: current }
      return { ok: false, error: alertText || '消息未发送：当前画布对话或模型尚未就绪，请稍后重试。' }
    }
    scheduleAgentScan()
    return { ok: true, state: accepted }
  }

  async function stopAgentRun(): Promise<any> {
    const aside = getAgentPanel()
    if (!aside) return { ok: true, state: scanAgentState() }
    const stopButton = findAgentButton(aside, AGENT_STOP_LABELS)
    if (!stopButton) return { ok: true, state: scanAgentState() }
    pressAgentButton(stopButton)
    const stopped = await waitAgentFor(() => !findAgentButton(aside, AGENT_STOP_LABELS), 1800, 50)
    scheduleAgentScan()
    const snapshot = scanAgentState()
    if (!stopped && snapshot.running) return { ok: false, error: '停止回复超时，请稍后重试。', state: snapshot }
    return { ok: true, state: snapshot }
  }

  async function newAgentConversation(): Promise<any> {
    let aside = getAgentPanel()
    if (!aside) return { ok: false, error: '画布 Agent 尚未就绪，请等待画布加载完成后再试。' }
    const stopButton = findAgentButton(aside, AGENT_STOP_LABELS)
    if (stopButton) {
      pressAgentButton(stopButton)
      await waitAgentFor(() => !findAgentButton(aside, AGENT_STOP_LABELS), 1800, 50)
    }
    aside = getAgentPanel()
    const newButton = await waitAgentFor(() => {
      const button = aside && aside.querySelector('button[aria-label="新对话"]')
      return button && !button.disabled ? button : undefined
    }, 2200, 50)
    if (!newButton) return { ok: false, error: '当前对话仍在回复或聊天记录不可用，请稍后重试。' }
    pressAgentButton(newButton)
    const cleared = await waitAgentFor(() => {
      const snapshot = scanAgentState()
      return snapshot.messages.length === 0 && !snapshot.running ? snapshot : undefined
    }, 1200, 50)
    scheduleAgentScan()
    return { ok: true, state: cleared || scanAgentState() }
  }

  async function handleAgentCommand(request: any): Promise<any> {
    const command = request && typeof request === 'object' ? request.command : undefined
    if (!command || typeof command !== 'object' || typeof command.kind !== 'string') {
      return { ok: false, error: '无效的画布 Agent 指令。' }
    }
    try {
      if (command.kind === 'state') {
        ensureAgentChatTab()
        await waitAgentFor(() => {
          const panel = getAgentPanel()
          return panel && panel.querySelector('textarea.agent-chat-input') ? panel : undefined
        }, 350, 40)
        const snapshot = publishAgentSnapshot()
        return { ok: true, state: snapshot }
      }
      if (command.kind === 'list-models') {
        const result = await probeAgentModels()
        if (!result || !result.ok) return result || { ok: false, error: '读取模型列表失败，请稍后重试。' }
        return { ok: true, models: result.models, model: result.model, state: scanAgentState() }
      }
      if (command.kind === 'select-model') {
        const model = typeof command.model === 'string' ? command.model.trim() : ''
        if (!model || model.length > 320) return { ok: false, error: '请选择一个可用的文本模型。' }
        const result = await probeAgentModels(model)
        if (!result || !result.ok) return result || { ok: false, error: '切换模型失败，请稍后重试。' }
        const snapshot = publishAgentSnapshot()
        return { ok: true, model: result.model || snapshot.model, models: result.models, state: snapshot }
      }
      if (command.kind === 'send') {
        const text = typeof command.text === 'string' ? command.text.trim() : ''
        if (!text) return { ok: false, error: '请输入要发送的消息。' }
        if (text.length > 20000) return { ok: false, error: '消息过长，请缩短到 20000 字以内再发送。' }
        const result = await sendAgentText(text)
        if (result && result.ok) publishAgentSnapshot(result.state)
        return result
      }
      if (command.kind === 'stop') {
        const result = await stopAgentRun()
        if (result && result.state) publishAgentSnapshot(result.state)
        return result
      }
      if (command.kind === 'new-conversation') {
        const result = await newAgentConversation()
        if (result && result.state) publishAgentSnapshot(result.state)
        return result
      }
      return { ok: false, error: '不支持画布 Agent 指令。' }
    } catch (error: any) {
      const message = error && error.message ? String(error.message) : String(error)
      return { ok: false, error: `画布 Agent 操作失败：${message}` }
    }
  }

  function hideUpstreamChrome(): void {
    localizeAudioVoiceLabels()
    localizeAudioSummaryLabels()
    hideUpstreamAgent()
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
    let lastIdentity = ''
    const guarded = function (input: any, init?: any): any {
      try {
        const rawUrl = typeof input === 'string'
          ? input
          : input && typeof input.url === 'string'
            ? input.url
            : String(input)
        const base = (win.location && typeof win.location.href === 'string') ? win.location.href : 'http://127.0.0.1/'
        const url = new win.URL(rawUrl, base)
        if (url.pathname === '/canvas/state' && typeof init?.body === 'string' && host?.identity) {
          const data = JSON.parse(init.body)?.snapshot
          const client = url.searchParams.get('clientId')
          const title = String(data?.projectTitle || data?.title || data?.projectName || '')
          const key = JSON.stringify([client, data?.projectId, title])
          if (client && key !== lastIdentity) {
            lastIdentity = key
            void Promise.resolve(host.identity(client, data?.projectId || '', title)).catch(() => { lastIdentity = '' })
          }
        }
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

  let modelEfforts: Record<string, readonly string[]> = {}
  function decorateNodePickers(): void {
    if (doc.documentElement.classList.contains('tarness-agent-probing')) return
    for (const list of doc.querySelectorAll('[role=listbox][aria-label="模型列表"]')) {
      const panel = list.closest('[data-slot=popover-content]')
      if (!panel || panel.closest('aside')) continue
      panel.classList.add('tarness-picker')
      const options = Array.from(list.querySelectorAll('[role=option]')) as HTMLElement[]
      const provider = (option: HTMLElement) => (option.querySelector('.truncate.text-xs')?.textContent || '').trim().replace(/^(.+)-\1$/, '$1')
      const names = Array.from(new Set(options.map(provider).filter(Boolean)))
      let filters = panel.querySelector('.tarness-filters')
      if (!filters && names.length > 1) {
        filters = doc.createElement('div')
        filters.className = 'tarness-filters'
        list.before(filters)
      }
      if (!filters) continue
      const active = filters.dataset.provider || ''
      if (names.length > 1 && filters.dataset.names !== JSON.stringify(names)) {
        filters.dataset.names = JSON.stringify(names)
        filters.replaceChildren(...['', ...names].map(name => {
          const button = doc.createElement('button')
          button.type = 'button'
          button.textContent = name || '全部'
          button.dataset.name = name
          button.onclick = () => {
            filters.dataset.provider = name
            decorateNodePickers()
          }
          return button
        }))
      }
      for (const button of filters.children) button.setAttribute('aria-pressed', String(button.dataset.name === active))
      for (const option of options) option.toggleAttribute('data-tarness-filtered', !!active && provider(option) !== active)
    }
    for (const label of doc.querySelectorAll('div[class~="space-y-2.5"] > div:first-child')) {
      if (label.textContent !== '推理强度') continue
      const row = label.nextElementSibling
      if (!row?.querySelector('button')) continue
      row.classList.add('tarness-efforts')
      const trigger = Array.from(doc.querySelectorAll('button[title*="（"]') as NodeListOf<HTMLButtonElement>)
        .find(button => !button.closest('aside') && button.title.includes(' / ') && button.offsetWidth)
      if (!trigger) continue
      const [id, group] = trigger.title.split('（')
      const levels = modelEfforts[group?.split(' / ')[0] + '/' + id]
      if (!levels) continue
      const values: Record<string, string[]> = { 低: ['low'], 中: ['medium'], 高: ['high'], 极高: ['xhigh'] }
      for (const button of row.querySelectorAll('button')) {
        const choices = values[button.textContent.trim()]
        const hide = !!choices && !choices.some(level => levels.includes(level))
        button.toggleAttribute('data-tarness-filtered', hide)
        if (hide && button.style.borderColor.includes('--canvas-node-text')) row.querySelector('button')?.click()
      }
    }
  }

  let chromeTimer: any
  function scheduleChromeScan(): void {
    if (chromeTimer !== undefined) return
    chromeTimer = setTimeout(() => {
      chromeTimer = undefined
      hideUpstreamChrome()
      decorateNodePickers()
      scheduleAgentScan()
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
          modelEfforts = payload.modelEfforts ?? {}
          if (payload.theme) applyTheme(payload.theme)
          if (payload.workspaceDirectory) state.workspaceDirectory = String(payload.workspaceDirectory)
        }
        scheduleChromeScan()
      }).catch((error: any) => {
        console.error('[tarness] 读取画布启动配置失败', error)
      })
    }
    if (host && typeof host.subscribeAgentCommand === 'function') {
      try {
        host.subscribeAgentCommand((request: any) => handleAgentCommand(request))
      } catch (error) {
        console.error('[tarness] 订阅画布 Agent 指令失败', error)
      }
    }
    scheduleChromeScan()
    scheduleAgentScan()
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
      const bodyObserver = new win.MutationObserver(() => {
        scheduleChromeScan()
        scheduleAgentScan()
      })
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
