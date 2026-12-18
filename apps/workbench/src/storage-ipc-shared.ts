import type { StorageCategory, StoragePolicySnapshot } from './storage-policy.js'
import type {
  StorageCacheId,
  StorageCleanupResult,
  StorageUsageSnapshot,
} from './storage-maintenance.js'
import type {
  MemoryOptimizePolicy,
  MemoryOptimizePolicyPatch,
  MemoryOptimizeResult,
} from './memory-optimizer.js'

export const STORAGE_IPC_CHANNELS = Object.freeze({
  snapshot: 'tarness:storage:snapshot',
  choose: 'tarness:storage:choose-directory',
  setDirectory: 'tarness:storage:set-directory',
  restoreDefault: 'tarness:storage:restore-default',
  usage: 'tarness:storage:usage',
  clearCache: 'tarness:storage:clear-cache',
  optimizeMemory: 'tarness:storage:optimize-memory',
  getMemoryPolicy: 'tarness:storage:get-memory-policy',
  setMemoryPolicy: 'tarness:storage:set-memory-policy',
  memoryOptimized: 'tarness:storage:memory-optimized',
  releaseMemory: 'tarness:storage:release-memory',
})

export interface StorageBridgeApi {
  snapshot(): Promise<StoragePolicySnapshot | undefined>
  chooseDirectory(id: StorageCategory): Promise<string | undefined>
  setDirectory(id: StorageCategory, path: string): Promise<StoragePolicySnapshot>
  restoreDefault(id: StorageCategory): Promise<StoragePolicySnapshot>
  usage(): Promise<StorageUsageSnapshot | undefined>
  clearCache(ids: readonly StorageCacheId[]): Promise<StorageCleanupResult>
  optimizeMemory(): Promise<MemoryOptimizeResult>
  getMemoryPolicy(): Promise<MemoryOptimizePolicy | undefined>
  setMemoryPolicy(patch: MemoryOptimizePolicyPatch): Promise<MemoryOptimizePolicy>
  onMemoryOptimized(listener: (result: MemoryOptimizeResult) => void): () => void
  onMemoryRelease(listener: () => void): () => void
}

export const STORAGE_CACHE_ID_VALUES: readonly StorageCacheId[] = [
  'networkCache',
  'codeCache',
  'gpuCache',
  'logs',
  'tempFiles',
]

export const MEMORY_THRESHOLD_MIN_MB = 512
export const MEMORY_THRESHOLD_MAX_MB = 16_384
export const MEMORY_THRESHOLD_CHOICES_MB = [1024, 2048, 4096, 8192] as const

export function parseStorageCategory(value: unknown): StorageCategory | undefined {
  return value === 'chatHistory' || value === 'downloads' || value === 'canvasProjects' || value === 'defaultWorkspace' ? value : undefined
}

export function parseStorageCacheIds(value: unknown): StorageCacheId[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const selected: StorageCacheId[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !(STORAGE_CACHE_ID_VALUES as readonly string[]).includes(item)) return undefined
    const id = item as StorageCacheId
    if (!selected.includes(id)) selected.push(id)
  }
  return selected
}

export function parseMemoryPolicyPatch(value: unknown): MemoryOptimizePolicyPatch | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const source = value as Record<string, unknown>
  const keys = Object.keys(source)
  if (keys.length === 0 || keys.some(key => key !== 'auto' && key !== 'thresholdMb')) return undefined
  const patch: { auto?: boolean; thresholdMb?: number } = {}
  if ('auto' in source) {
    if (typeof source.auto !== 'boolean') return undefined
    patch.auto = source.auto
  }
  if ('thresholdMb' in source) {
    if (typeof source.thresholdMb !== 'number' || !Number.isInteger(source.thresholdMb)
      || source.thresholdMb < MEMORY_THRESHOLD_MIN_MB || source.thresholdMb > MEMORY_THRESHOLD_MAX_MB) {
      return undefined
    }
    patch.thresholdMb = source.thresholdMb
  }
  return patch
}

export function parseEmptyStoragePayload(value: unknown): boolean {
  if (value === undefined) return true
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.keys(value).length === 0
}

export type {
  StorageCategory,
  StoragePolicySnapshot,
  StorageCategoryState,
} from './storage-policy.js'
export type {
  StorageCacheId,
  StorageCleanupResult,
  StorageUsageSnapshot,
} from './storage-maintenance.js'
export type {
  MemoryOptimizePolicy,
  MemoryOptimizePolicyPatch,
  MemoryOptimizeResult,
} from './memory-optimizer.js'