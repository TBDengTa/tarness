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