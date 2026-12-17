import { STORAGE_IPC_CHANNELS, parseStorageCategory } from './storage-ipc-shared.js'
import type { StorageCategory, StoragePolicySnapshot } from './storage-policy.js'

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
  }
  readonly chooseDirectory: (sender: unknown, id: StorageCategory) => Promise<string | undefined>
}

export function registerStorageIpc(options: StorageIpcOptions): { dispose(): void } {
  const { ipcMain, service } = options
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
  return {
    dispose(): void {
      for (const channel of channels) ipcMain.removeHandler(channel)
    },
  }
}