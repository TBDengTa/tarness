import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CanvasAgentSnapshot } from '../../../workbench/src/canvas-agent-sync'
import type { CanvasAgentChatState } from '../../../workbench/src/canvas-service-shared'
import { CanvasAgentPanel } from './CanvasAgentPanel'
import { resetCanvasAgentChatStoreForTests } from './canvasAgentChatStore'

const state: CanvasAgentSnapshot = {
  generatedAt: '2026-12-17T00:00:00.000Z',
  mcp: [
    { name: 'tarness-canvas', transport: 'http', enabled: true, status: 'enabled', sourceLabel: '用户配置', scope: 'user', instructions: true },
    { name: 'github', transport: 'stdio', enabled: false, status: 'disabled', sourceLabel: '用户配置', scope: 'user' },
  ],
  plugins: [
    { name: 'image-kit', version: '1.2.3', srcLabel: '用户插件', enabled: true, status: 'configured', tools: 4 },
  ],
  skills: [
    { name: 'canvas-design', desc: '设计画布', scope: 'user', enabled: true, toggleable: true },
    { name: 'builtin-skill', desc: '内置', scope: 'builtin', enabled: true, toggleable: false },
  ],
  agents: [
    { name: 'designer', description: '画布设计子代理', sourceLabel: '用户', disabled: false, model: ['openai/gpt-5'] },
  ],
  warnings: [],
}

afterEach(() => {
  cleanup()
  resetCanvasAgentChatStoreForTests()
  delete (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas
  vi.restoreAllMocks()
})

function agentChatFixture() {
  const modelOptions = [
    { value: 'GPT-4o\u0000默认渠道', label: 'GPT-4o', description: '默认渠道', selected: true },
    { value: 'Claude Sonnet\u0000备用渠道', label: 'Claude Sonnet', description: '备用渠道' },
  ]
  let snapshot: CanvasAgentChatState = {
    available: true,
    ready: true,
    running: false,
    projectId: 'project-1',
    model: 'GPT-4o',
    models: modelOptions,
    messages: [],
    updatedAt: 1,
  }
  let listener: ((state: CanvasAgentChatState) => void) | undefined
  const emit = (next: Partial<CanvasAgentChatState>) => {
    snapshot = { ...snapshot, ...next, updatedAt: snapshot.updatedAt + 1 }
    listener?.(snapshot)
  }
  const api = {
    getAgentState: vi.fn(async () => state),
    agentChatState: vi.fn(async () => snapshot),
    agentChatModels: vi.fn(async () => ({ ok: true as const, models: snapshot.models, model: snapshot.model, state: snapshot })),
    sendAgentMessage: vi.fn(async (text: string): Promise<
      | { ok: true; state: CanvasAgentChatState }
      | { ok: false; error: string }
    > => {
      const trimmed = text.trim()
      snapshot = {
        ...snapshot,
        running: true,
        ready: false,
        messages: [...snapshot.messages, { id: `msg-${snapshot.messages.length}`, role: 'user' as const, text: trimmed }],
        updatedAt: snapshot.updatedAt + 1,
      }
      return { ok: true, state: snapshot }
    }),
    stopAgentMessage: vi.fn(async () => {
      snapshot = { ...snapshot, running: false, ready: true, updatedAt: snapshot.updatedAt + 1 }
      return { ok: true as const, state: snapshot }
    }),
    resetAgentConversation: vi.fn(async () => {
      snapshot = { ...snapshot, running: false, ready: true, messages: [], updatedAt: snapshot.updatedAt + 1 }
      return { ok: true as const, state: snapshot }
    }),
    selectAgentModel: vi.fn(async (value: string) => {
      const selected = snapshot.models.find(model => model.value === value)
      snapshot = {
        ...snapshot,
        model: selected?.label ?? snapshot.model,
        models: snapshot.models.map(model => {
          if (model.value === value) return { ...model, selected: true }
          const { selected: _selected, ...rest } = model
          return rest
        }),
        updatedAt: snapshot.updatedAt + 1,
      }
      return { ok: true as const, model: snapshot.model, models: snapshot.models, state: snapshot }
    }),
    onAgentChatState: vi.fn((nextListener: (state: CanvasAgentChatState) => void) => {
      listener = nextListener
      return () => { listener = undefined }
    }),
  }
  return { api, emit, getSnapshot: () => snapshot }
}

describe('CanvasAgentPanel', () => {
  it('读取 OMP 快照并直接启停配置', async () => {
    const mutateAgent = vi.fn(async (input: { kind: string; name: string; enabled: boolean }) => ({ applied: true, message: '已写入 OMP 配置', snapshot: state }))
    const api = {
      getAgentState: vi.fn(async () => state),
      mutateAgent,
      revealSkillRoot: vi.fn(async () => undefined),
    }
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const onClose = vi.fn()
    render(<CanvasAgentPanel open initialTab="mcp" onClose={onClose} />)

    expect(await screen.findByText('tarness-canvas')).toBeTruthy()
    expect(screen.getByText('Tarness 托管')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '停用' })[0]!)
    await waitFor(() => expect(mutateAgent).toHaveBeenCalledWith({ kind: 'mcp', name: 'tarness-canvas', enabled: false, scope: 'user' }))
    expect(await screen.findByRole('status')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: '插件' }))
    expect(await screen.findByText('image-kit')).toBeTruthy()
    expect(screen.getByText(/4 个工具/)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '停用' })[0]!)
    await waitFor(() => expect(mutateAgent).toHaveBeenLastCalledWith({ kind: 'plugin', name: 'image-kit', enabled: false }))

    fireEvent.click(screen.getByRole('tab', { name: '技能' }))
    expect(await screen.findByText('builtin-skill')).toBeTruthy()
    expect(screen.getByText('只读')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '打开技能目录' }))
    expect(api.revealSkillRoot).toHaveBeenCalledWith('user')

    fireEvent.click(screen.getByRole('tab', { name: 'Agents' }))
    expect(await screen.findByText('designer')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '停用' })[0]!)
    await waitFor(() => expect(mutateAgent).toHaveBeenLastCalledWith({ kind: 'agent', name: 'designer', enabled: false }))

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('默认按上游入口打开插件页', async () => {
    const api = { getAgentState: vi.fn(async () => state) }
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    render(<CanvasAgentPanel open initialTab="plugins" onClose={() => undefined} />)
    expect(await screen.findByText('image-kit')).toBeTruthy()
  })

  it('默认打开 Agent 对话页，支持模型选择、快捷建议直发与流式回复', async () => {
    const fixture = agentChatFixture()
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = fixture.api
    const onClose = vi.fn()
    const view = render(<CanvasAgentPanel open variant="side" onClose={onClose} />)

    const agentTab = screen.getByRole('tab', { name: 'Agent' })
    expect(agentTab.getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText('描述你想在画布上完成的事情')).toBeTruthy()
    const input = screen.getByLabelText('给画布 Agent 的消息') as HTMLTextAreaElement
    expect(input.placeholder).toBe('告诉我你想做什么…')
    expect(fixture.api.agentChatState).toHaveBeenCalled()
    expect(fixture.api.agentChatModels).toHaveBeenCalled()

    const modelPicker = screen.getByRole('combobox', { name: '选择文本模型' })
    fireEvent.click(modelPicker)
    fireEvent.click(screen.getByRole('option', { name: /Claude Sonnet/ }))
    await waitFor(() => expect(fixture.api.selectAgentModel).toHaveBeenCalledWith('Claude Sonnet\u0000备用渠道'))
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择文本模型' }).textContent).toContain('Claude Sonnet'))

    fireEvent.click(screen.getByRole('button', { name: '帮我整理当前画布上的节点' }))
    await waitFor(() => expect(fixture.api.sendAgentMessage).toHaveBeenCalledWith('帮我整理当前画布上的节点'))
    expect(await screen.findByText('帮我整理当前画布上的节点')).toBeTruthy()

    // 运行期间发送按钮切换为停止按钮，并显示思考/工具状态。
    expect(await screen.findByRole('button', { name: '停止回复' })).toBeTruthy()
    act(() => {
      fixture.emit({
        running: true,
        ready: false,
        thinking: '正在思考…',
        messages: [
          { id: 'msg-0', role: 'user', text: '帮我整理当前画布上的节点' },
          { id: 'msg-1', role: 'assistant', text: '正在读取' },
          { id: 'msg-2', role: 'tool', text: '读取画布', label: '读取画布', status: 'running' },
        ],
      })
    })
    expect(await screen.findByText('正在读取')).toBeTruthy()
    expect(screen.getByText('读取画布')).toBeTruthy()
    expect(screen.getByText('执行中')).toBeTruthy()
    expect(screen.getByText('正在思考…')).toBeTruthy()

    act(() => {
      fixture.emit({
        running: true,
        ready: false,
        thinking: undefined,
        messages: [
          { id: 'msg-0', role: 'user', text: '帮我整理当前画布上的节点' },
          { id: 'msg-1', role: 'assistant', text: '正在读取并整理节点' },
          { id: 'msg-2', role: 'tool', text: '读取画布', label: '读取画布', status: 'done' },
        ],
      })
    })
    expect(await screen.findByText('正在读取并整理节点')).toBeTruthy()
    expect(screen.getByText('完成')).toBeTruthy()

    // 关闭重开侧栏，对话内容仍保留在外部 store 中。
    view.unmount()
    render(<CanvasAgentPanel open variant="side" onClose={onClose} />)
    expect(await screen.findByText('正在读取并整理节点')).toBeTruthy()
    expect(screen.getByText('帮我整理当前画布上的节点')).toBeTruthy()

    act(() => {
      fixture.emit({
        running: false,
        ready: true,
        messages: [
          { id: 'msg-0', role: 'user', text: '帮我整理当前画布上的节点' },
          { id: 'msg-1', role: 'assistant', text: '已经整理完成' },
        ],
      })
    })
    expect(await screen.findByText('已经整理完成')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '停止回复' })).toBeNull()
    // 恢复输入后 Enter 发送，Shift+Enter 不发送。
    const nextInput = screen.getByLabelText('给画布 Agent 的消息') as HTMLTextAreaElement
    fireEvent.change(nextInput, { target: { value: '再加一个节点' } })
    const sendsBefore = fixture.api.sendAgentMessage.mock.calls.length
    fireEvent.keyDown(nextInput, { key: 'Enter', shiftKey: true })
    expect(fixture.api.sendAgentMessage.mock.calls.length).toBe(sendsBefore)
    fireEvent.keyDown(nextInput, { key: 'Enter' })
    await waitFor(() => expect(fixture.api.sendAgentMessage).toHaveBeenLastCalledWith('再加一个节点'))
    await waitFor(() => expect(nextInput.value).toBe(''))

    // 运行态可停止，新对话可重置。
    act(() => {
      fixture.emit({ running: true, ready: false, messages: [...fixture.getSnapshot().messages] })
    })
    fireEvent.click(await screen.findByRole('button', { name: '停止回复' }))
    await waitFor(() => expect(fixture.api.stopAgentMessage).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: '新对话' }))
    await waitFor(() => expect(fixture.api.resetAgentConversation).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('描述你想在画布上完成的事情')).toBeTruthy()
  })

  it('面板先挂载后画布就绪时自动补拉模型并清除未就绪提示', async () => {
    const fixture = agentChatFixture()
    const modelOptions = [
      { value: 'GPT-4o\u0000默认渠道', label: 'GPT-4o', description: '默认渠道', selected: true },
      { value: 'Claude Sonnet\u0000备用渠道', label: 'Claude Sonnet', description: '备用渠道' },
    ]
    ;(fixture.api.agentChatState as any).mockResolvedValueOnce({
      available: false, ready: false, running: false, messages: [], models: [], updatedAt: 0,
    })
    ;(fixture.api.agentChatModels as any)
      .mockResolvedValueOnce({ ok: false, error: '画布 Agent 尚未就绪，请等待画布加载完成后再试。' })
      .mockResolvedValueOnce({
        ok: true,
        models: modelOptions,
        model: 'GPT-4o',
        state: {
          available: true, ready: true, running: false, model: 'GPT-4o', models: modelOptions, messages: [], updatedAt: 2,
        },
      })
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = fixture.api
    render(<CanvasAgentPanel open variant="side" onClose={() => undefined} />)

    expect(await screen.findByText('画布 Agent 尚未就绪，请等待画布加载完成后再试。')).toBeTruthy()
    expect(fixture.api.agentChatModels).toHaveBeenCalledTimes(1)

    act(() => {
      fixture.emit({ available: true, ready: true, models: [] })
    })
    await waitFor(() => expect(fixture.api.agentChatModels).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('描述你想在画布上完成的事情')).toBeTruthy()
    fireEvent.click(screen.getByRole('combobox', { name: '选择文本模型' }))
    expect(screen.getAllByRole('option')).toHaveLength(2)
    expect(screen.queryByText('画布 Agent 尚未就绪，请等待画布加载完成后再试。')).toBeNull()
  })

  it('聊天请求失败时保留草稿并展示错误', async () => {
    const fixture = agentChatFixture()
    fixture.api.sendAgentMessage.mockResolvedValueOnce({ ok: false, error: '当前调用方式尚未支持画布操作' })
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = fixture.api
    render(<CanvasAgentPanel open variant="side" onClose={() => undefined} />)
    const input = await screen.findByLabelText('给画布 Agent 的消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '画一只猫' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(await screen.findByText('当前调用方式尚未支持画布操作')).toBeTruthy()
    expect(input.value).toBe('画一只猫')
  })

  it('side 模式渲染为停靠右侧面板且不带模态遮罩', async () => {
    const api = { getAgentState: vi.fn(async () => state) }
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const onClose = vi.fn()
    render(<CanvasAgentPanel open variant="side" initialTab="mcp" onClose={onClose} />)

    expect(await screen.findByText('tarness-canvas')).toBeTruthy()
    const panel = document.querySelector('#canvasRightPanel')
    expect(panel?.tagName).toBe('ASIDE')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('.modal-backdrop')).toBeNull()
    // 右侧面板不使用 Esc 全局关闭，由顶部栏开关或关闭按钮控制。
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
