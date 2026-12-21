import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { installCanvasIntegration } from '../../../workbench/src/canvas-integration'

async function delay(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(getter: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (getter()) return
    await delay(15)
  }
  throw new Error('condition not met in time')
}

function buildFixture() {
  document.body.innerHTML = `
    <header>
      <div id="agent-toolbar-wrap"><button id="agent-toolbar"><span>Agent</span></button></div>
    </header>
    <div role="dialog">
      <button role="tab">渠道</button>
      <button role="tab">Agent配置</button>
      <button role="tab">MCP</button>
    </div>
    <div id="panel-wrapper">
      <aside data-canvas-shortcuts-ignore="true">
        <div role="tablist">
          <button role="tab" aria-selected="true">聊天</button>
          <button role="tab" aria-selected="false">历史</button>
          <button role="tab" aria-selected="false">MCP</button>
        </div>
        <button aria-label="新对话" id="new-chat">新对话</button>
        <div class="rounded-2xl" id="composer">
          <textarea class="agent-chat-input"></textarea>
          <div>
            <button id="model-trigger" title="GPT-4o"><span class="truncate">GPT-4o</span></button>
            <button aria-label="添加参考图" title="添加参考图"></button>
            <button aria-label="发送消息" id="send-button" disabled>发送</button>
          </div>
        </div>
        <div role="log"><div class="flex flex-col gap-5" id="messages"></div></div>
      </aside>
    </div>
  `
  const textarea = document.querySelector('textarea.agent-chat-input') as HTMLTextAreaElement
  const sendButton = document.getElementById('send-button') as HTMLButtonElement
  const newChat = document.getElementById('new-chat') as HTMLButtonElement
  const messages = document.getElementById('messages') as HTMLDivElement
  const modelTrigger = document.getElementById('model-trigger') as HTMLButtonElement
  const composer = document.getElementById('composer') as HTMLDivElement
  let running = false
  let stopButton: HTMLButtonElement | undefined
  let sendCount = 0
  let stopCount = 0
  let newChatCount = 0
  const models = [
    { value: 'openai/gpt-4o\u0000默认渠道', label: 'GPT-4o', description: '默认渠道' },
    { value: 'GPT-4o\u0000备用渠道', label: 'GPT-4o', description: '备用渠道' },
    { value: 'anthropic/claude-sonnet\u0000备用渠道', label: 'Claude Sonnet', description: '备用渠道' },
  ]
  let selectedModel = 0

  const setRunning = (next: boolean) => {
    running = next
    newChat.disabled = running
    textarea.readOnly = running
    if (running) {
      if (!stopButton) {
        stopButton = document.createElement('button')
        stopButton.setAttribute('aria-label', '停止回复')
        stopButton.textContent = '停止'
        stopButton.addEventListener('click', () => {
          stopCount += 1
          setRunning(false)
        })
        composer.appendChild(stopButton)
      }
    } else if (stopButton) {
      stopButton.remove()
      stopButton = undefined
      sendButton.disabled = textarea.value.trim().length === 0
    }
  }

  const updateModelLabel = () => {
    const model = models[selectedModel]!
    modelTrigger.title = model.label
    const span = modelTrigger.querySelector('span.truncate')
    if (span) span.textContent = model.label
  }

  const closePopover = () => {
    document.querySelector('[role="listbox"][aria-label="模型列表"]')?.remove()
  }

  const openPopover = () => {
    closePopover()
    const listbox = document.createElement('div')
    listbox.setAttribute('role', 'listbox')
    listbox.setAttribute('aria-label', '模型列表')
    models.forEach((model, index) => {
      const option = document.createElement('button')
      option.setAttribute('role', 'option')
      option.setAttribute('aria-selected', index === selectedModel ? 'true' : 'false')
      option.innerHTML = `<span><span class="min-w-0 flex-1"><span class="block truncate">${model.label}</span><span class="block truncate text-xs">${model.description}</span></span></span>`
      option.addEventListener('click', () => {
        selectedModel = index
        updateModelLabel()
        closePopover()
      })
      listbox.appendChild(option)
    })
    document.body.appendChild(listbox)
  }

  modelTrigger.addEventListener('click', () => {
    if (document.querySelector('[role="listbox"][aria-label="模型列表"]')) closePopover()
    else openPopover()
  })

  textarea.addEventListener('input', () => {
    if (!running) sendButton.disabled = textarea.value.trim().length === 0
  })

  sendButton.addEventListener('click', () => {
    if (sendButton.disabled || running) return
    const text = textarea.value
    sendCount += 1
    const user = document.createElement('div')
    user.className = 'is-user'
    const body = document.createElement('div')
    body.className = 'whitespace-pre-wrap'
    body.textContent = text
    user.appendChild(body)
    messages.appendChild(user)
    textarea.value = ''
    sendButton.disabled = true
    setRunning(true)
  })

  newChat.addEventListener('click', () => {
    if (newChat.disabled) return
    newChatCount += 1
    messages.innerHTML = ''
    textarea.value = ''
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') closePopover()
  }
  document.addEventListener('keydown', onKeyDown)

  return {
    textarea,
    sendButton,
    newChat,
    messages,
    modelTrigger,
    setRunning,
    counts: () => ({ sendCount, stopCount, newChatCount }),
    dispose: () => document.removeEventListener('keydown', onKeyDown),
  }
}

function installHost() {
  let commandListener: ((request: { id: string; command: Record<string, unknown> }) => Promise<unknown>) | undefined
  const reportAgentSnapshot = vi.fn(async (_snapshot: Record<string, any>) => undefined)
  const host = {
    bootstrap: vi.fn(async () => ({
    theme: { theme: 'dark', tokens: { bg: '#121519' } },
  })),
    pickDirectory: vi.fn(async () => ({ canceled: true })),
    pickFiles: vi.fn(async () => ({ canceled: true })),
    subscribeTheme: vi.fn(() => () => undefined),
    subscribeAgentCommand: vi.fn((listener) => {
      commandListener = listener
      return () => { commandListener = undefined }
    }),
    reportAgentSnapshot,
    workspaceDirectory: vi.fn(async () => undefined),
    getPathForFile: vi.fn(() => null),
  }
  Object.defineProperty(globalThis, '__tarnessCanvasHost', { value: host, configurable: true, writable: true })
  return {
    host,
    reportAgentSnapshot,
    sendCommand: async (command: Record<string, unknown>) => {
      if (!commandListener) throw new Error('agent command listener not registered')
      return await commandListener({ id: `test-${Date.now()}`, command })
    },
    lastSnapshot: () => {
      const calls = reportAgentSnapshot.mock.calls
      return calls[calls.length - 1]?.[0] as Record<string, any> | undefined
    },
  }
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).__tarnessCanvasIntegrationInstalled__ = false
  document.documentElement.className = ''
  document.documentElement.removeAttribute('data-workbench-palette')
  document.documentElement.removeAttribute('style')
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  document.title = ''
  window.history.replaceState({}, '', '/canvas/project-1')
  localStorage.clear()
})

afterEach(() => {
  const doc = document as unknown as Record<string, unknown>
  for (const key of ['__tarnessRootObserver', '__tarnessBodyObserver', '__tarnessHeadObserver']) {
    (doc[key] as { disconnect?: () => void } | undefined)?.disconnect?.()
    delete doc[key]
  }
  document.documentElement.classList.remove('tarness-agent-probing')
  document.body.innerHTML = ''
  delete (globalThis as Record<string, unknown>).__tarnessCanvasHost
  delete (globalThis as Record<string, unknown>).__tarnessCanvasIntegrationInstalled__
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('canvas Agent in-page bridge', () => {
  it('hides the upstream toolbar Agent button and panel while leaving settings tabs handled separately', async () => {
    installHost()
    buildFixture()
    installCanvasIntegration()
    await waitFor(() => document.getElementById('panel-wrapper')?.getAttribute('data-tarness-upstream-agent-hidden') === 'true')

    expect(document.getElementById('agent-toolbar')?.getAttribute('data-tarness-upstream-agent-hidden')).toBe('true')
    expect(document.getElementById('agent-toolbar-wrap')?.getAttribute('data-tarness-upstream-agent-hidden')).toBe('true')
    const aside = document.querySelector('aside[data-canvas-shortcuts-ignore="true"]')
    expect(aside?.getAttribute('data-tarness-upstream-agent-hidden')).toBe('true')
    expect(document.getElementById('panel-wrapper')?.getAttribute('data-tarness-upstream-agent-hidden')).toBe('true')
    const style = document.getElementById('tarness-canvas-theme')?.textContent ?? ''
    expect(style).toContain('[data-tarness-upstream-agent-hidden="true"]')
    expect(style).toContain('html.tarness-agent-probing [data-radix-popper-content-wrapper]')
    const settingsAgentTab = [...document.querySelectorAll('[role="dialog"] button[role="tab"]')].find(tab => tab.textContent === 'Agent配置')
    expect(settingsAgentTab?.getAttribute('data-tarness-hidden')).toBe('true')
  })

  it('publishes normalized snapshots for messages, streaming text, tools, model and alerts', async () => {
    const bridge = installHost()
    const fixture = buildFixture()
    fixture.messages.innerHTML = `
      <div class="is-user"><div class="whitespace-pre-wrap">帮我整理节点</div></div>
      <div class="is-assistant"><div class="agent-streamdown"><p>正在读取</p></div></div>
      <div class="group not-prose"><span class="font-medium">读取画布</span><span>执行中</span></div>
    `
    fixture.setRunning(true)
    const alert = document.createElement('p')
    alert.setAttribute('role', 'alert')
    alert.textContent = '聊天记录暂时无法读取或保存'
    document.querySelector('aside')?.appendChild(alert)
    installCanvasIntegration()
    await waitFor(() => bridge.reportAgentSnapshot.mock.calls.length > 0)

    const snapshot = bridge.lastSnapshot()!
    expect(snapshot.projectId).toBe('project-1')
    expect(snapshot.available).toBe(true)
    expect(snapshot.ready).toBe(false)
    expect(snapshot.running).toBe(true)
    expect(snapshot.model).toBe('GPT-4o')
    expect(snapshot.alert).toContain('聊天记录暂时无法读取')
    expect(snapshot.messages).toEqual([
      { id: 'msg-0', role: 'user', text: '帮我整理节点' },
      { id: 'msg-1', role: 'assistant', text: '正在读取' },
      { id: 'msg-2', role: 'tool', text: '读取画布', label: '读取画布', status: 'running' },
    ])

    const assistantText = fixture.messages.querySelector('.is-assistant .agent-streamdown p') as HTMLParagraphElement
    assistantText.textContent = '已经读取 3 个节点并整理完成'
    const toolBadge = fixture.messages.querySelector('.not-prose span:last-child') as HTMLSpanElement
    toolBadge.textContent = '完成'
    fixture.setRunning(false)
    alert.remove()
    await waitFor(() => (bridge.lastSnapshot()?.messages?.[1]?.text as string | undefined) === '已经读取 3 个节点并整理完成')
    const updated = bridge.lastSnapshot()!
    expect(updated.running).toBe(false)
    expect(updated.ready).toBe(true)
    expect(updated.messages[2]?.status).toBe('done')
    expect(updated.alert).toBeUndefined()
  })

  it('sends and stops conversation through the hidden upstream panel', async () => {
    const bridge = installHost()
    const fixture = buildFixture()
    installCanvasIntegration()
    await waitFor(() => bridge.reportAgentSnapshot.mock.calls.length > 0)

    const result = await bridge.sendCommand({ kind: 'send', text: '  画一个圆  ' })
    expect((result as { ok: boolean }).ok).toBe(true)
    expect(fixture.counts().sendCount).toBe(1)
    expect(fixture.messages.querySelector('.is-user')?.textContent).toBe('画一个圆')
    const state = (result as { state?: Record<string, any> }).state
    expect(state?.running).toBe(true)
    expect(state?.messages?.[0]).toMatchObject({ role: 'user', text: '画一个圆' })

    const stop = await bridge.sendCommand({ kind: 'stop' })
    expect((stop as { ok: boolean }).ok).toBe(true)
    expect(fixture.counts().stopCount).toBe(1)
    expect((stop as { state?: Record<string, any> }).state?.running).toBe(false)
  })

  it('lists and selects models without leaving the hidden picker open', async () => {
    const bridge = installHost()
    buildFixture()
    installCanvasIntegration()
    await waitFor(() => bridge.reportAgentSnapshot.mock.calls.length > 0)

    const listing = await bridge.sendCommand({ kind: 'list-models' })
    expect((listing as { ok: boolean }).ok).toBe(true)
    expect((listing as { models?: Array<{ label: string }> }).models?.map(model => model.label)).toEqual(['GPT-4o', 'GPT-4o', 'Claude Sonnet'])
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(document.documentElement.classList.contains('tarness-agent-probing')).toBe(false)

    const other = 'GPT-4o\u0000备用渠道'
    await bridge.sendCommand({ kind: 'select-model', model: other })
    const refreshed = await bridge.sendCommand({ kind: 'list-models' }) as { models: Array<{ value: string; selected?: boolean }> }
    expect(refreshed.models.filter(model => model.selected).map(model => model.value)).toEqual([other])

    const selected = await bridge.sendCommand({ kind: 'select-model', model: 'Claude Sonnet\u0000备用渠道' })
    expect((selected as { ok: boolean }).ok).toBe(true)
    expect((selected as { model?: string }).model).toBe('Claude Sonnet')
    expect(document.getElementById('model-trigger')?.textContent).toBe('Claude Sonnet')
    expect(document.querySelector('[role="listbox"]')).toBeNull()

    const before = await bridge.sendCommand({ kind: 'new-conversation' })
    expect((before as { ok: boolean }).ok).toBe(true)
  })

  it('stops a running reply before creating a new conversation', async () => {
    const bridge = installHost()
    const fixture = buildFixture()
    fixture.messages.innerHTML = '<div class="is-user"><div class="whitespace-pre-wrap">旧消息</div></div>'
    fixture.setRunning(true)
    installCanvasIntegration()
    await waitFor(() => bridge.reportAgentSnapshot.mock.calls.length > 0)

    const result = await bridge.sendCommand({ kind: 'new-conversation' })
    expect((result as { ok: boolean }).ok).toBe(true)
    expect(fixture.counts().stopCount).toBe(1)
    expect(fixture.counts().newChatCount).toBe(1)
    expect((result as { state?: Record<string, any> }).state?.messages).toEqual([])
  })
})