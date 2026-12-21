import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CanvasAgentSnapshot } from '../../../workbench/src/canvas-agent-sync'
import { CanvasAgentPanel } from './CanvasAgentPanel'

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
  delete (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas
  vi.restoreAllMocks()
})

describe('CanvasAgentPanel', () => {
  it('读取 OMP 快照并直接启停配置，Esc 关闭模态面板', async () => {
    const mutateAgent = vi.fn(async (input: { kind: string; name: string; enabled: boolean }) => ({ applied: true, message: '已写入 OMP 配置', snapshot: state }))
    const api = {
      getAgentState: vi.fn(async () => state),
      mutateAgent,
      revealSkillRoot: vi.fn(async () => undefined),
    }
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const onClose = vi.fn()
    render(<CanvasAgentPanel open onClose={onClose} />)

    expect(screen.queryByRole('tab', { name: 'Agent' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'MCP' }).getAttribute('aria-selected')).toBe('true')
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

  it('默认打开 MCP 配置且按 initialTab 打开插件页', async () => {
    const api = { getAgentState: vi.fn(async () => state) }
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const view = render(<CanvasAgentPanel open initialTab="plugins" onClose={() => undefined} />)
    expect(screen.getByRole('tab', { name: '插件' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText('image-kit')).toBeTruthy()
    view.rerender(<CanvasAgentPanel open initialTab="agent" onClose={() => undefined} />)
    expect(screen.getByRole('tab', { name: 'MCP' }).getAttribute('aria-selected')).toBe('true')
  })

  it('关闭时不渲染，刷新失败显示可读错误', async () => {
    const api = { getAgentState: vi.fn(async () => { throw new Error('配置读取失败') }) }
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    const view = render(<CanvasAgentPanel open={false} onClose={() => undefined} />)
    expect(view.container.innerHTML).toBe('')
    view.rerender(<CanvasAgentPanel open onClose={() => undefined} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(await screen.findByText('配置读取失败')).toBeTruthy()
  })

  it('变更失败保留当前页并显示错误', async () => {
    const api = {
      getAgentState: vi.fn(async () => state),
      mutateAgent: vi.fn(async () => { throw new Error('写入失败') }),
    }
    ;(globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api
    render(<CanvasAgentPanel open onClose={() => undefined} />)
    expect(await screen.findByText('tarness-canvas')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '停用' })[0]!)
    expect(await screen.findByText('写入失败')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'MCP' }).getAttribute('aria-selected')).toBe('true')
  })
})
