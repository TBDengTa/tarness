import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type {
  MemoryOptimizePolicy,
  MemoryOptimizeResult,
  StoragePolicySnapshot,
  StorageUsageSnapshot,
} from '../../../workbench/src/storage-ipc-shared'
import { StoragePolicySettings } from './StoragePolicySettings'
import { PLATFORM } from '../platform'

function snapshot(customChat = true): StoragePolicySnapshot {
  return {
    categories: [
      { id: 'defaultWorkspace', path: '/data/workspace', defaultPath: '/data/workspace', custom: false, exists: true },
      { id: 'chatHistory', path: customChat ? '/data/chats' : '/home/.omp/agent/sessions', defaultPath: '/home/.omp/agent/sessions', custom: customChat, exists: true, linked: customChat },
      { id: 'downloads', path: '/data/downloads', defaultPath: '/home/Downloads', custom: true, exists: true },
      { id: 'canvasProjects', path: '/data/canvas', defaultPath: '/app/infinite-canvas', custom: true, exists: true },
    ],
    backups: { chatHistory: '/data/chats', canvasProjects: '/app/infinite-canvas' },
  }
}

function usageFixture(): StorageUsageSnapshot {
  const caches = [
    { id: 'networkCache' as const, bytes: 5 * 1024 * 1024, files: 4, exists: true, partial: false },
    { id: 'codeCache' as const, bytes: 2048, files: 2, exists: true, partial: false },
    { id: 'gpuCache' as const, bytes: 0, files: 0, exists: false, partial: false },
    { id: 'logs' as const, bytes: 1024, files: 1, exists: true, partial: false },
    { id: 'tempFiles' as const, bytes: 0, files: 0, exists: false, partial: false },
  ]
  return {
    scannedAt: new Date(2026, 11, 18, 10, 2, 3).toISOString(),
    categories: [
      { id: 'defaultWorkspace', path: '/data/workspace', bytes: 1536, files: 12, exists: true, partial: false },
      { id: 'chatHistory', path: '/data/chats', bytes: 10 * 1024 * 1024, files: 230, exists: true, partial: false },
      { id: 'downloads', path: '/data/downloads', bytes: 0, files: 0, exists: false, partial: false },
      { id: 'canvasProjects', path: '/data/canvas', bytes: 3 * 1024 * 1024, files: 42, exists: true, partial: false },
    ],
    caches,
    totalCategoryBytes: 13 * 1024 * 1024 + 1536,
    totalCategoryFiles: 284,
    totalCacheBytes: 5 * 1024 * 1024 + 3072,
    reclaimableBytes: 5 * 1024 * 1024 + 3072,
  }
}

const MEMORY_SAMPLE = {
  capturedAt: '2026-12-18T02:00:00.000Z',
  platform: 'win32',
  rows: [
    { kind: 'Browser', ordinal: 1, workingSetKb: 1000, privateWorkingSetKb: 700 },
    { kind: 'Tab', ordinal: 1, workingSetKb: 2000, privateWorkingSetKb: 1500 },
  ],
  totalWorkingSetKb: 3000,
  totalPrivateWorkingSetKb: 2200,
}

const DEFAULT_POLICY: MemoryOptimizePolicy = { auto: false, thresholdMb: 2048, minIntervalMinutes: 5 }

function baseApi(overrides: Record<string, unknown> = {}) {
  return {
    snapshot: vi.fn(async () => snapshot(true)),
    chooseDirectory: vi.fn(async () => '/data/new-chats'),
    setDirectory: vi.fn(async () => snapshot(true)),
    restoreDefault: vi.fn(async () => snapshot(false)),
    usage: vi.fn(async () => usageFixture()),
    clearCache: vi.fn(async ids => ({
      clearedIds: ids,
      freedBytes: 1024,
      results: ids.map((id: string) => ({ id, clearedBytes: 1024, freedBytes: 1024 })),
      usage: { ...usageFixture(), totalCacheBytes: 0, reclaimableBytes: 0 },
    })),
    optimizeMemory: vi.fn(),
    getMemoryPolicy: vi.fn(async () => DEFAULT_POLICY),
    setMemoryPolicy: vi.fn(async (patch: Partial<MemoryOptimizePolicy>) => ({ ...DEFAULT_POLICY, ...patch })),
    onMemoryOptimized: vi.fn(() => () => undefined),
    onMemoryRelease: vi.fn(() => () => undefined),
    ...overrides,
  }
}

function mockChrome(sample: unknown = MEMORY_SAMPLE) {
  ;(globalThis as { ompStudioChrome?: unknown }).ompStudioChrome = {
    sampleProcessMemory: vi.fn(async () => sample),
  }
}

afterEach(() => {
  cleanup()
  delete (globalThis as { ompStudioStorage?: unknown }).ompStudioStorage
  delete (globalThis as { ompStudioChrome?: unknown }).ompStudioChrome
  vi.restoreAllMocks()
})

describe('StoragePolicySettings', () => {
  it('展示四类目录、容量大小与文件数，并通过主进程迁移', async () => {
    const api = baseApi()
    ;(globalThis as { ompStudioStorage?: unknown }).ompStudioStorage = api
    mockChrome()
    const changed = vi.fn()
    render(<StoragePolicySettings onChanged={changed} />)

    expect(await screen.findByText('/data/chats')).toBeTruthy()
    expect(screen.getByText('默认对话工作区')).toBeTruthy()
    expect(screen.getByText('聊天记录')).toBeTruthy()
    expect(screen.getByText('下载文件')).toBeTruthy()
    expect(screen.getByText('无限画布项目')).toBeTruthy()
    expect(screen.getByText('目录链接')).toBeTruthy()
    expect(screen.getByText(/备份目录：\/data\/chats/)).toBeTruthy()
    expect(await screen.findAllByText('5.00 MB')).not.toHaveLength(0)
    expect(await screen.findByText('12 个文件')).toBeTruthy()
    expect(screen.getByText('目录数据总占用')).toBeTruthy()
    expect(screen.getByText('13.0 MB')).toBeTruthy()

    const changeButtons = screen.getAllByRole('button', { name: '更改位置…' })
    fireEvent.click(changeButtons[1]!)
    await waitFor(() => expect(api.chooseDirectory).toHaveBeenCalledWith('chatHistory'))
    await waitFor(() => expect(api.setDirectory).toHaveBeenCalledWith('chatHistory', '/data/new-chats'))
    expect(changed).toHaveBeenCalledWith('chatHistory')
    expect(await screen.findByText(/聊天记录目录已切换/u)).toBeTruthy()

    const resetButtons = screen.getAllByRole('button', { name: '恢复默认' })
    fireEvent.click(resetButtons[3]!)
    await waitFor(() => expect(api.restoreDefault).toHaveBeenCalledWith('canvasProjects'))
  })

  it('展示迁移失败原因且不吞掉错误', async () => {
    const api = baseApi({
      chooseDirectory: vi.fn(async () => '/data/locked'),
      setDirectory: vi.fn(async () => { throw new Error('目标文件夹不为空且不是画布项目目录') }),
    })
    ;(globalThis as { ompStudioStorage?: unknown }).ompStudioStorage = api
    mockChrome()
    render(<StoragePolicySettings />)
    await screen.findByText('/data/chats')
    fireEvent.click(screen.getAllByRole('button', { name: '更改位置…' })[3]!)
    expect((await screen.findByRole('alert')).textContent).toContain('目标文件夹不为空')
  })

  it('支持勾选缓存清理，展示释放结果并刷新占用', async () => {
    const api = baseApi()
    ;(globalThis as { ompStudioStorage?: unknown }).ompStudioStorage = api
    mockChrome()
    render(<StoragePolicySettings />)

    expect(await screen.findByText('网络缓存')).toBeTruthy()
    expect(await screen.findAllByText('5.00 MB')).not.toHaveLength(0)
    const gpuCheckbox = screen.getByRole('checkbox', { name: /GPU 与着色器缓存/u })
    fireEvent.click(gpuCheckbox)
    fireEvent.click(screen.getByRole('button', { name: '清理所选' }))
    await waitFor(() => expect(api.clearCache).toHaveBeenCalledWith(['networkCache', 'codeCache', 'logs', 'tempFiles']))
    expect(await screen.findByText(/已清理 4 项缓存，释放 1\.00 KB/u)).toBeTruthy()
    expect(api.clearCache).toHaveBeenCalledTimes(1)
  })

  it('展示内存占用、执行一键优化并写回自动优化策略', async () => {
    const result: MemoryOptimizeResult = {
      optimizedAt: '2026-12-18T02:00:00.000Z',
      trigger: 'manual',
      beforeKb: 3072,
      afterKb: 2048,
      freedKb: 1024,
      durationMs: 420,
      platform: 'win32',
      steps: { rendererRelease: true, mainGc: true, rendererGc: true, workingSetTrim: true },
    }
    const api = baseApi({ optimizeMemory: vi.fn(async () => result) })
    ;(globalThis as { ompStudioStorage?: unknown }).ompStudioStorage = api
    mockChrome()
    render(<StoragePolicySettings />)

    expect(await screen.findByText(PLATFORM === 'win32' ? '2.1 MiB' : '2.9 MiB')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '立即优化' }))
    await waitFor(() => expect(api.optimizeMemory).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('已释放 1.0 MiB')).toBeTruthy()
    expect(screen.getByText(/3\.0 MiB → 2\.0 MiB/u)).toBeTruthy()

    const autoSwitch = screen.getByRole('switch', { name: '自动内存优化' })
    fireEvent.click(autoSwitch)
    await waitFor(() => expect(api.setMemoryPolicy).toHaveBeenCalledWith({ auto: true }))

    fireEvent.change(screen.getByLabelText('自动优化触发阈值'), { target: { value: '4096' } })
    await waitFor(() => expect(api.setMemoryPolicy).toHaveBeenCalledWith({ thresholdMb: 4096 }))
  })

  it('没有桌面存储桥接时展示提示而不渲染操作', () => {
    render(<StoragePolicySettings />)
    expect(screen.getByText('请在 Tarness 桌面应用中使用本地存储设置。')).toBeTruthy()
  })
})