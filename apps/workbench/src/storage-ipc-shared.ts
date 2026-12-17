import type { StorageCategory, StoragePolicySnapshot } from './storage-policy.js'

export const STORAGE_IPC_CHANNELS = Object.freeze({
  snapshot: 'tarness:storage:snapshot',
  choose: 'tarness:storage:choose-directory',
  setDirectory: 'tarness:storage:set-directory',
  restoreDefault: 'tarness:storage:restore-default',
})

export interface StorageBridgeApi {
  snapshot(): Promise<StoragePolicySnapshot | undefined>
  chooseDirectory(id: StorageCategory): Promise<string | undefined>
  setDirectory(id: StorageCategory, path: string): Promise<StoragePolicySnapshot>
  restoreDefault(id: StorageCategory): Promise<StoragePolicySnapshot>
}

export function parseStorageCategory(value: unknown): StorageCategory | undefined {
  return value === 'chatHistory' || value === 'downloads' || value === 'canvasProjects' || value === 'defaultWorkspace' ? value : undefined
}

export type { StorageCategory, StoragePolicySnapshot, StorageCategoryState } from './storage-policy.js'