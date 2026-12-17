import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { StoragePolicySnapshot } from '../../../workbench/src/storage-ipc-shared'
import { StoragePolicySettings } from './StoragePolicySettings'

function snapshot(customChat = true): StoragePolicySnapshot {
  return {
    categories: [
      { id: 'chatHistory', path: customChat ? '/data/chats' : '/home/.omp/agent/sessions', defaultPath: '/home/.omp/agent/sessions', custom: customChat, exists: true, linked: customChat },
      { id: 'downloads', path: '/data/downloads', defaultPath: '/home/Downloads', custom: true, exists: true },
      { id: 'canvasProjects', path: '/data/canvas', defaultPath: '/app/infinite-canvas', custom: true, exists: true },
    ],
    backups: { chatHistory: '/data/chats', canvasProjects: '/app/infinite-canvas' },
  }
}

afterEach(() => {
  cleanup()
  delete (globalThis as { ompStudioStorage?: unknown }).ompStudioStorage
  vi.restoreAllMocks()
})

describe('StoragePolicySettings', () => {
  it('展示三类目录与当前路径，并通过主进程迁移', async () => {
    const current = snapshot(true)
    const api = {
      snapshot: vi.fn(async () => current),
      chooseDirectory: vi.fn(async () => '/data/new-chats'),
      setDirectory: vi.fn(async () => snapshot(true)),
      restoreDefault: vi.fn(async () => snapshot(false)),
    }
    ;(globalThis as { ompStudioStorage?: unknown }).ompStudioStorage = api
    const changed = vi.fn()
    render(<StoragePolicySettings onChanged={changed} />)

    expect(await screen.findByText('/data/chats')).toBeTruthy()
    expect(screen.getByText('聊天记录')).toBeTruthy()
    expect(screen.getByText('下载文件')).toBeTruthy()
    expect(screen.getByText('无限画布项目')).toBeTruthy()
    expect(screen.getByText('目录链接')).toBeTruthy()
    expect(screen.getByText(/备份目录：\/data\/chats/)).toBeTruthy()

    const changeButtons = screen.getAllByRole('button', { name: '更改位置…' })
    fireEvent.click(changeButtons[0]!)
    await waitFor(() => expect(api.chooseDirectory).toHaveBeenCalledWith('chatHistory'))
    await waitFor(() => expect(api.setDirectory).toHaveBeenCalledWith('chatHistory', '/data/new-chats'))
    expect(changed).toHaveBeenCalledWith('chatHistory')
    expect(await screen.findByRole('status')).toBeTruthy()

    const resetButtons = screen.getAllByRole('button', { name: '恢复默认' })
    fireEvent.click(resetButtons[2]!)
    await waitFor(() => expect(api.restoreDefault).toHaveBeenCalledWith('canvasProjects'))
  })

  it('展示迁移失败原因且不吞掉错误', async () => {
    const api = {
      snapshot: vi.fn(async () => snapshot(true)),
      chooseDirectory: vi.fn(async () => '/data/locked'),
      setDirectory: vi.fn(async () => { throw new Error('目标文件夹不为空且不是画布项目目录') }),
      restoreDefault: vi.fn(async () => snapshot(false)),
    }
    ;(globalThis as { ompStudioStorage?: unknown }).ompStudioStorage = api
    render(<StoragePolicySettings />)
    await screen.findByText('/data/chats')
    fireEvent.click(screen.getAllByRole('button', { name: '更改位置…' })[2]!)
    expect((await screen.findByRole('alert')).textContent).toContain('目标文件夹不为空')
  })
})