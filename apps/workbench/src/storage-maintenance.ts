/**
 * 本地存储容量统计与缓存清理。
 *
 * - 目录统计只读，不修改用户数据；顶层目录允许是符号链接（聊天记录 junction）。
 * - 缓存清理只处理固定白名单目录与 Electron session 缓存，不触碰聊天记录、
 *   下载文件、画布工程、登录状态与模型/MCP 配置。
 * - 所有路径在 Main 侧计算，Renderer 只能传缓存分组 ID。
 */

import { lstat, readdir, rm, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'

import type { StorageCategory, StorageCategoryState } from './storage-policy.js'

export const STORAGE_CACHE_IDS = ['networkCache', 'codeCache', 'gpuCache', 'logs', 'tempFiles'] as const
export type StorageCacheId = (typeof STORAGE_CACHE_IDS)[number]

export interface StorageScanResult {
  readonly bytes: number
  readonly files: number
  readonly exists: boolean
  readonly partial: boolean
}

export interface StorageCategoryUsage extends StorageScanResult {
  readonly id: StorageCategory
  readonly path: string
}

export interface StorageCacheUsage extends StorageScanResult {
  readonly id: StorageCacheId
}

export interface StorageUsageSnapshot {
  readonly scannedAt: string
  readonly categories: readonly StorageCategoryUsage[]
  readonly caches: readonly StorageCacheUsage[]
  readonly totalCategoryBytes: number
  readonly totalCategoryFiles: number
  readonly totalCacheBytes: number
  readonly reclaimableBytes: number
}

export interface StorageCleanupItemResult {
  readonly id: StorageCacheId
  readonly clearedBytes: number
  readonly freedBytes: number
  readonly message?: string
  readonly failed?: string
}

export interface StorageCleanupResult {
  readonly clearedIds: readonly StorageCacheId[]
  readonly freedBytes: number
  readonly results: readonly StorageCleanupItemResult[]
  readonly usage: StorageUsageSnapshot
}

export interface StorageSessionCleaner {
  clearCache(): Promise<void>
  clearCodeCaches?(options: { urls?: string[] }): Promise<void> | void
}

export interface StorageMaintenanceOptions {
  readonly userDataDir: string
  readonly stateRoot: string
  readonly logsRoot: string
  readonly categories: () => Promise<readonly StorageCategoryState[]>
  readonly defaultSession?: StorageSessionCleaner
  readonly partitionSessions?: () => Promise<readonly StorageSessionCleaner[]>
  readonly now?: () => Date
  readonly limits?: {
    readonly maxEntries?: number
    readonly maxDepth?: number
    readonly yieldEvery?: number
  }
}

const GPU_CACHE_NAMES = [
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache',
] as const
const NETWORK_CACHE_NAMES = ['Cache'] as const
const CODE_CACHE_NAMES = ['Code Cache'] as const
const MANAGED_BROWSER_PREFIX = 'omp-managed-browser-'
const HOST_LOG_FILE = /^host-\d{4}-\d{2}-\d{2}\.log$/u
const DEFAULT_MAX_ENTRIES = 200_000
const DEFAULT_MAX_DEPTH = 24
const DEFAULT_YIELD_EVERY = 2_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined
}

/** Host 日志文件名使用 UTC 日期（host-log.ts 用 toISOString().slice(0, 10)）。 */
function utcDateStamp(date: Date): string {
  return date.toISOString().slice(0, 10)
}

async function yieldEventLoop(): Promise<void> {
  await new Promise<void>(resolveYield => setImmediate(resolveYield))
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel.length > 0 && !rel.startsWith('..') && !rel.startsWith('/') && !rel.startsWith('\\')
}

interface ScanBudget {
  remaining: number
  partial: boolean
}

async function scanDirectory(
  root: string,
  budget: ScanBudget,
  options: { maxEntries: number; maxDepth: number; yieldEvery: number },
): Promise<StorageScanResult> {
  const resolvedRoot = resolve(root)
  let rootInfo
  try {
    // 顶层允许跟随目录链接（聊天记录是 junction/symlink）。
    rootInfo = await stat(resolvedRoot)
  } catch (error) {
    const code = errorCode(error)
    return { bytes: 0, files: 0, exists: false, partial: code !== 'ENOENT' && code !== 'ENOTDIR' }
  }
  if (!rootInfo.isDirectory()) {
    return { bytes: rootInfo.size, files: 1, exists: true, partial: false }
  }

  let bytes = 0
  let files = 0
  let partial = false
  let operations = 0
  const stack: Array<{ path: string; depth: number }> = [{ path: resolvedRoot, depth: 0 }]

  while (stack.length > 0) {
    const current = stack.pop()
    if (current === undefined) break
    if (current.depth > options.maxDepth) {
      partial = true
      continue
    }
    if (budget.remaining <= 0) {
      partial = true
      break
    }
    let entries
    try {
      entries = await readdir(current.path, { withFileTypes: true })
    } catch (error) {
      const code = errorCode(error)
      if (code !== 'ENOENT') partial = true
      continue
    }
    for (const entry of entries) {
      if (budget.remaining <= 0) {
        partial = true
        break
      }
      budget.remaining -= 1
      operations += 1
      if (options.yieldEvery > 0 && operations % options.yieldEvery === 0) await yieldEventLoop()
      // 不跟随嵌套符号链接，避免循环或越界统计。
      if (entry.isSymbolicLink()) continue
      const full = join(current.path, entry.name)
      if (entry.isDirectory()) {
        stack.push({ path: full, depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      try {
        const info = await lstat(full)
        bytes += info.size
        files += 1
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') partial = true
      }
    }
  }

  // 预算耗尽时由上层统一标记；这里也把 partial 传给调用方。
  return { bytes, files, exists: true, partial: partial || budget.partial }
}

async function scanRoots(
  roots: readonly string[],
  options: { maxEntries: number; maxDepth: number; yieldEvery: number },
): Promise<StorageScanResult> {
  const unique = [...new Set(roots.map(root => resolve(root)))]
  const budget: ScanBudget = { remaining: options.maxEntries, partial: false }
  let bytes = 0
  let files = 0
  let exists = false
  let partial = false
  for (const root of unique) {
    const result = await scanDirectory(root, budget, options)
    bytes += result.bytes
    files += result.files
    exists = exists || result.exists
    partial = partial || result.partial
    if (budget.remaining <= 0) {
      partial = true
      break
    }
  }
  return { bytes, files, exists, partial: partial || budget.partial }
}

function totalUniqueRoots(paths: readonly string[]): string[] {
  const resolved = [...new Set(paths.map(path => resolve(path)))].sort((a, b) => a.length - b.length)
  const kept: string[] = []
  for (const candidate of resolved) {
    if (kept.some(root => root === candidate || isInside(root, candidate))) continue
    kept.push(candidate)
  }
  return kept
}

export class StorageMaintenanceService {
  readonly #options: StorageMaintenanceOptions
  #pendingUsage: Promise<StorageUsageSnapshot> | undefined
  #queue: Promise<unknown> = Promise.resolve()

  constructor(options: StorageMaintenanceOptions) {
    this.#options = options
  }

  #limits() {
    return {
      maxEntries: this.#options.limits?.maxEntries ?? DEFAULT_MAX_ENTRIES,
      maxDepth: this.#options.limits?.maxDepth ?? DEFAULT_MAX_DEPTH,
      yieldEvery: this.#options.limits?.yieldEvery ?? DEFAULT_YIELD_EVERY,
    }
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date()
  }

  async #managedPartitionNames(): Promise<string[]> {
    try {
      const entries = await readdir(join(resolve(this.#options.userDataDir), 'Partitions'), { withFileTypes: true })
      return entries
        .filter(entry => entry.isDirectory() && entry.name.startsWith(MANAGED_BROWSER_PREFIX))
        .map(entry => entry.name)
        .sort()
    } catch {
      return []
    }
  }

  async #cacheRoots(): Promise<Record<StorageCacheId, string[]>> {
    const userData = resolve(this.#options.userDataDir)
    const partitions = await this.#managedPartitionNames()
    const partitionRoot = join(userData, 'Partitions')
    const perPartition = (names: readonly string[]) =>
      partitions.flatMap(partition => names.map(name => join(partitionRoot, partition, name)))
    const tempRoots = [...new Set([
      join(userData, 'tmp'),
      join(resolve(this.#options.stateRoot), 'tmp'),
    ])]
    return {
      networkCache: [...NETWORK_CACHE_NAMES.map(name => join(userData, name)), ...perPartition(NETWORK_CACHE_NAMES)],
      codeCache: [...CODE_CACHE_NAMES.map(name => join(userData, name)), ...perPartition(CODE_CACHE_NAMES)],
      gpuCache: [...GPU_CACHE_NAMES.map(name => join(userData, name)), ...perPartition(GPU_CACHE_NAMES)],
      logs: [resolve(this.#options.logsRoot)],
      tempFiles: tempRoots,
    }
  }

  usage(): Promise<StorageUsageSnapshot> {
    // 合并并发扫描；清理或手动刷新会等待当前扫描后再重新扫描。
    if (this.#pendingUsage !== undefined) return this.#pendingUsage
    const run = this.#computeUsage().finally(() => {
      if (this.#pendingUsage === run) this.#pendingUsage = undefined
    })
    this.#pendingUsage = run
    return run
  }

  async #computeUsage(): Promise<StorageUsageSnapshot> {
    const limits = this.#limits()
    const categories = await this.#options.categories()
    const topRoots = totalUniqueRoots(categories.map(category => category.path))
    const topBudget: ScanBudget = { remaining: limits.maxEntries, partial: false }
    const topResults = new Map<string, StorageScanResult>()
    for (const root of topRoots) {
      topResults.set(root, await scanDirectory(root, topBudget, limits))
    }
    const categoryUsage: StorageCategoryUsage[] = []
    for (const category of categories) {
      const resolved = resolve(category.path)
      const cached = topResults.get(resolved)
      const result = cached ?? await scanDirectory(
        resolved,
        { remaining: Math.min(limits.maxEntries, 50_000), partial: false },
        limits,
      )
      categoryUsage.push({ id: category.id, path: category.path, ...result })
    }
    const cacheRoots = await this.#cacheRoots()
    const caches: StorageCacheUsage[] = []
    for (const id of STORAGE_CACHE_IDS) {
      const result = await scanRoots(cacheRoots[id], limits)
      caches.push({ id, ...result })
    }
    const totalCategoryBytes = [...topResults.values()].reduce((sum, result) => sum + result.bytes, 0)
    const totalCategoryFiles = [...topResults.values()].reduce((sum, result) => sum + result.files, 0)
    const totalCacheBytes = caches.reduce((sum, cache) => sum + cache.bytes, 0)
    return {
      scannedAt: this.#now().toISOString(),
      categories: categoryUsage,
      caches,
      totalCategoryBytes,
      totalCategoryFiles,
      totalCacheBytes,
      reclaimableBytes: totalCacheBytes,
    }
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(task, task)
    this.#queue = next.then(() => undefined, () => undefined)
    return next
  }

  async #sessions(): Promise<readonly StorageSessionCleaner[]> {
    const sessions: StorageSessionCleaner[] = []
    if (this.#options.defaultSession) sessions.push(this.#options.defaultSession)
    if (this.#options.partitionSessions) {
      try {
        sessions.push(...await this.#options.partitionSessions())
      } catch {
        /* 分区 session 不可用时仍清理默认 session */
      }
    }
    return sessions
  }

  async #clearSessionCaches(id: 'networkCache' | 'codeCache'): Promise<{ failed?: string; message?: string }> {
    const sessions = await this.#sessions()
    const failures: string[] = []
    let attempted = 0
    for (const session of sessions) {
      try {
        if (id === 'networkCache') {
          await session.clearCache()
          attempted += 1
        } else if (session.clearCodeCaches) {
          await session.clearCodeCaches({})
          attempted += 1
        }
      } catch (error) {
        failures.push(errorMessage(error))
      }
    }
    if (failures.length > 0 && attempted === 0) return { failed: failures[0] }
    if (failures.length > 0) return { message: `部分缓存正在使用：${failures[0]}` }
    return {}
  }

  async #clearDirectoryRoots(
    roots: readonly string[],
    options: { keepRoot?: boolean } = {},
  ): Promise<{ failed?: string; message?: string }> {
    const failures: string[] = []
    for (const root of [...new Set(roots.map(path => resolve(path)))]) {
      if (options.keepRoot) {
        let entries
        try {
          entries = await readdir(root)
        } catch (error) {
          if (errorCode(error) === 'ENOENT') continue
          failures.push(errorMessage(error))
          continue
        }
        for (const entry of entries) {
          try {
            await rm(join(root, entry), { recursive: true, force: true })
          } catch (error) {
            failures.push(errorMessage(error))
          }
        }
      } else {
        try {
          await rm(root, { recursive: true, force: true })
        } catch (error) {
          if (errorCode(error) !== 'ENOENT') failures.push(errorMessage(error))
        }
      }
    }
    if (failures.length === 0) return {}
    const unique = [...new Set(failures)]
    return { failed: unique[0], message: '部分文件正在使用，重启应用后可再次清理' }
  }

  async #clearLogs(logsRoot: string): Promise<{ failed?: string; message?: string }> {
    const today = `host-${utcDateStamp(this.#now())}.log`
    let entries
    try {
      entries = await readdir(logsRoot, { withFileTypes: true })
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return {}
      return { failed: errorMessage(error) }
    }
    const failures: string[] = []
    let skippedCurrent = 0
    for (const entry of entries) {
      if (!entry.isFile() || !HOST_LOG_FILE.test(entry.name)) continue
      if (entry.name === today) {
        skippedCurrent += 1
        continue
      }
      try {
        await rm(join(logsRoot, entry.name), { force: true })
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') failures.push(errorMessage(error))
      }
    }
    if (failures.length > 0) {
      return { failed: failures[0], message: `部分日志正在使用，已跳过（${failures.length} 项）` }
    }
    return skippedCurrent > 0 ? { message: '已保留当天日志' } : {}
  }

  async #clearCacheRoot(roots: readonly string[], keepRoot: boolean): Promise<{ failed?: string; message?: string }> {
    // 清理根目录内容（保留目录本身），不跟随符号链接删除目标。
    const safeRoots = roots.map(root => resolve(root))
    return await this.#clearDirectoryRoots(safeRoots, { keepRoot })
  }

  async clearCache(ids: readonly StorageCacheId[]): Promise<StorageCleanupResult> {
    const requested = [...new Set(ids)].filter((id): id is StorageCacheId => (STORAGE_CACHE_IDS as readonly string[]).includes(id))
    if (requested.length !== new Set(ids).size) throw new Error('不支持的缓存类型')
    return await this.#serialize(async () => {
      const before = await this.usage()
      const cacheRoots = await this.#cacheRoots()
      const results: StorageCleanupItemResult[] = []
      for (const id of requested) {
        const beforeItem = before.caches.find(cache => cache.id === id)
        const beforeBytes = beforeItem?.bytes ?? 0
        let outcome: { failed?: string; message?: string } = {}
        if (id === 'networkCache' || id === 'codeCache') {
          outcome = await this.#clearSessionCaches(id)
          // Electron API 清理后再处理残留的磁盘缓存文件；被占用文件会留待重启后清理。
          const residual = await this.#clearCacheRoot(cacheRoots[id], true)
          if (residual.failed) {
            if (outcome.failed) {
              outcome = {
                failed: `${outcome.failed}；${residual.failed}`,
                ...(residual.message ? { message: residual.message } : {}),
              }
            } else {
              // Electron session 已成功清理；残留的 journal/缓存文件被占用属于正常情况，
              // 只提示重启后可再次清理，不把本次清理标成失败。
              const warning = residual.message ?? '部分文件正在使用，重启应用后可再次清理'
              outcome = { ...outcome, message: outcome.message ? `${outcome.message}；${warning}` : warning }
            }
          } else if (residual.message) {
            outcome = { ...outcome, ...(outcome.message ? { message: `${outcome.message}；${residual.message}` } : { message: residual.message }) }
          }
        } else if (id === 'gpuCache') {
          outcome = await this.#clearCacheRoot(cacheRoots[id], true)
        } else if (id === 'logs') {
          outcome = await this.#clearLogs(resolve(this.#options.logsRoot))
        } else if (id === 'tempFiles') {
          // 删除临时目录本身（下一次使用会重新创建），避免残留空目录。
          outcome = await this.#clearDirectoryRoots(cacheRoots[id], { keepRoot: false })
        }
        results.push({
          id,
          clearedBytes: beforeBytes,
          freedBytes: 0,
          ...(outcome.message === undefined ? {} : { message: outcome.message }),
          ...(outcome.failed === undefined ? {} : { failed: outcome.failed }),
        })
      }
      this.#pendingUsage = undefined
      const after = await this.usage()
      const withFreed = results.map((item) => {
        const afterItem = after.caches.find(cache => cache.id === item.id)
        const remaining = afterItem?.bytes ?? 0
        return { ...item, freedBytes: Math.max(0, item.clearedBytes - remaining) }
      })
      const freedBytes = withFreed.reduce((sum, item) => sum + item.freedBytes, 0)
      return {
        clearedIds: requested,
        freedBytes,
        results: withFreed,
        usage: after,
      }
    })
  }
}