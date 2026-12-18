import {
  STORAGE_IPC_CHANNELS,
  parseEmptyStoragePayload,
  parseMemoryPolicyPatch,
  parseStorageCacheIds,
  parseStorageCategory,
} from './storage-ipc-shared.js'
import type { StorageCategory, StoragePolicySnapshot } from './storage-policy.js'
import type { StorageCacheId, StorageCleanupResult, StorageUsageSnapshot } from './storage-maintenance.js'
import type {
  MemoryOptimizePolicy,
  MemoryOptimizePolicyPatch,
  MemoryOptimizeResult,
} from './memory-optimizer.js'

export interface StorageIpcMain {
  handle(channel: string, listener: (event: { sender: unknown }, ...args: unknown[]) => unknown): void
  removeHandler(channel: string): void
}

export interface StorageIpcOptions {
  readonly ipcMain: StorageIpcMain
  readonly isTrustedSender: (sender: { getURL(): string }) => boolean
  readonly service: {
    snapshot(): Promise<StoragePolicySnapshot>
    setDirectory(id: StorageCategory, path: unknown): Promise<StoragePolicySnapshot>
    restoreDefault(id: StorageCategory): Promise<StoragePolicySnapshot>
    usage(): Promise<StorageUsageSnapshot>
    clearCache(ids: readonly StorageCacheId[]): Promise<StorageCleanupResult>
  }
  readonly memory: {
    optimize(): Promise<MemoryOptimizeResult>
    getPolicy(): Promise<MemoryOptimizePolicy>
    setPolicy(patch: MemoryOptimizePolicyPatch): Promise<MemoryOptimizePolicy>
    onResult(listener: (result: MemoryOptimizeResult) => void): () => void
  }
  /** 主进程向受信任的桌面窗口广播固定通道事件。 */
  readonly broadcast: (channel: string, payload: unknown) => void
  readonly chooseDirectory: (sender: unknown, id: StorageCategory) => Promise<string | undefined>
}

export function registerStorageIpc(options: StorageIpcOptions): { dispose(): void } {
  const { ipcMain, service, memory } = options
  const channels = Object.values(STORAGE_IPC_CHANNELS)
  for (const channel of channels) ipcMain.removeHandler(channel)
  const trusted = (sender: unknown): boolean => {
    if (typeof sender !== 'object' || sender === null || typeof (sender as { getURL?: unknown }).getURL !== 'function') return false
    const candidate = sender as { getURL(): string }
    try {
      return options.isTrustedSender(candidate)
    } catch {
      return false
    }
  }
  ipcMain.handle(STORAGE_IPC_CHANNELS.snapshot, async (event) => {
    if (!trusted(event.sender)) return undefined
    return await service.snapshot()
  })
  ipcMain.handle(STORAGE_IPC_CHANNELS.choose, async (event, rawId) => {
    if (!trusted(event.sender)) return undefined
    const id = parseStorageCategory(rawId)
    if (id === undefined) return undefined
    return await options.chooseDirectory(event.sender, id)
  })
  ipcMain.handle(STORAGE_IPC_CHANNELS.setDirectory, async (event, payload) => {
    if (!trusted(event.sender)) throw new Error('未授权的请求')
    const id = parseStorageCategory((payload as { id?: unknown } | null)?.id)
    if (id === undefined) throw new Error('不支持的存储类型')
    const path = (payload as { path?: unknown } | null)?.path
    return await service.setDirectory(id, path)
  })
  ipcMain.handle(STORAGE_IPC_CHANNELS.restoreDefault, async (event, rawId) => {
    if (!trusted(event.sender)) throw new Error('未授权的请求')
    const id = parseStorageCategory(rawId)
    if (id === undefined) throw new Error('不支持的存储类型')
    return await service.restoreDefault(id)
  })
  ipcMain.handle(STORAGE_IPC_CHANNELS.usage, async (event, payload) => {
    if (!trusted(event.sender)) return undefined
    if (!parseEmptyStoragePayload(payload)) return undefined
    return await service.usage()
  })
  ipcMain.handle(STORAGE_IPC_CHANNELS.clearCache, async (event, payload) => {
    if (!trusted(event.sender)) throw new Error('未授权的请求')
    const ids = parseStorageCacheIds((payload as { ids?: unknown } | null)?.ids)
    if (ids === undefined) throw new Error('不支持的缓存类型')
    return await service.clearCache(ids)
  })
  ipcMain.handle(STORAGE_IPC_CHANNELS.optimizeMemory, async (event, payload) => {
    if (!trusted(event.sender)) throw new Error('未授权的请求')
    if (!parseEmptyStoragePayload(payload)) throw new Error('无效的请求参数')
    return await memory.optimize()
  })
  ipcMain.handle(STORAGE_IPC_CHANNELS.getMemoryPolicy, async (event, payload) => {
    if (!trusted(event.sender)) return undefined
    if (!parseEmptyStoragePayload(payload)) return undefined
    return await memory.getPolicy()
  })
  ipcMain.handle(STORAGE_IPC_CHANNELS.setMemoryPolicy, async (event, payload) => {
    if (!trusted(event.sender)) throw new Error('未授权的请求')
    const patch = parseMemoryPolicyPatch(payload)
    if (patch === undefined) throw new Error('无效的内存优化策略')
    return await memory.setPolicy(patch)
  })

  // 自动优化完成时由主进程推送结果；手动优化仍通过 invoke 返回，不重复依赖该事件。
  const unsubscribe = memory.onResult(result => {
    options.broadcast(STORAGE_IPC_CHANNELS.memoryOptimized, result)
  })

  return {
    dispose(): void {
      unsubscribe()
      for (const channel of channels) ipcMain.removeHandler(channel)
    },
  }
}