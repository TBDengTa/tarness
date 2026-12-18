import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  STORAGE_IPC_CHANNELS,
  parseEmptyStoragePayload,
  parseMemoryPolicyPatch,
  parseStorageCacheIds,
  parseStorageCategory,
} from '../src/storage-ipc-shared.js'
import { registerStorageIpc, type StorageIpcMain, type StorageIpcOptions } from '../src/storage-ipc.js'
import type { StorageCleanupResult, StorageUsageSnapshot } from '../src/storage-maintenance.js'
import type { MemoryOptimizePolicy, MemoryOptimizeResult } from '../src/memory-optimizer.js'

test('本地存储 IPC 只接受四类白名单目录', () => {
  assert.equal(parseStorageCategory('defaultWorkspace'), 'defaultWorkspace')
  assert.equal(parseStorageCategory('chatHistory'), 'chatHistory')
  assert.equal(parseStorageCategory('downloads'), 'downloads')
  assert.equal(parseStorageCategory('canvasProjects'), 'canvasProjects')
  assert.equal(parseStorageCategory('providerSecrets'), undefined)
  assert.equal(parseStorageCategory(undefined), undefined)
  assert.equal(parseStorageCategory('__proto__'), undefined)
})

test('缓存 ID 与内存策略参数严格校验，不接收任意路径或额外字段', () => {
  assert.deepEqual(parseStorageCacheIds(['logs', 'gpuCache', 'logs']), ['logs', 'gpuCache'])
  assert.equal(parseStorageCacheIds([]), undefined)
  assert.equal(parseStorageCacheIds(['logs', 'C:/Windows']), undefined)
  assert.equal(parseStorageCacheIds('logs'), undefined)
  assert.deepEqual(parseMemoryPolicyPatch({ auto: true, thresholdMb: 4096 }), { auto: true, thresholdMb: 4096 })
  assert.equal(parseMemoryPolicyPatch({ thresholdMb: 511 }), undefined)
  assert.equal(parseMemoryPolicyPatch({ thresholdMb: 512.5 }), undefined)
  assert.equal(parseMemoryPolicyPatch({ auto: 'true' }), undefined)
  assert.equal(parseMemoryPolicyPatch({ auto: true, thresholdMb: 2048, path: 'C:/x' }), undefined)
  assert.equal(parseMemoryPolicyPatch({}), undefined)
  assert.equal(parseMemoryPolicyPatch(null), undefined)
  assert.equal(parseEmptyStoragePayload({}), true)
  assert.equal(parseEmptyStoragePayload(undefined), true)
  assert.equal(parseEmptyStoragePayload({ path: 'C:/x' }), false)
})

const USAGE: StorageUsageSnapshot = {
  scannedAt: '2026-12-18T02:00:00.000Z',
  categories: [],
  caches: [],
  totalCategoryBytes: 0,
  totalCategoryFiles: 0,
  totalCacheBytes: 0,
  reclaimableBytes: 0,
}
const CLEANED: StorageCleanupResult = { clearedIds: ['logs'], freedBytes: 12, results: [], usage: USAGE }
const POLICY: MemoryOptimizePolicy = { auto: false, thresholdMb: 2048, minIntervalMinutes: 5 }
const OPTIMIZED: MemoryOptimizeResult = {
  optimizedAt: '2026-12-18T02:00:00.000Z',
  trigger: 'manual',
  beforeKb: 100,
  afterKb: 80,
  freedKb: 20,
  durationMs: 10,
  platform: 'win32',
  steps: { rendererRelease: true, mainGc: true, rendererGc: true, workingSetTrim: true },
}

function harness() {
  const handlers = new Map<string, (event: { sender: unknown }, ...args: unknown[]) => unknown>()
  const broadcasts: Array<{ channel: string; payload: unknown }> = []
  let resultListener: ((result: MemoryOptimizeResult) => void) | undefined
  let unsubscribed = 0
  const cleared: unknown[] = []
  const saved: unknown[] = []
  const ipcMain: StorageIpcMain = {
    handle(channel, listener) { handlers.set(channel, listener) },
    removeHandler(channel) { handlers.delete(channel) },
  }
  const options: StorageIpcOptions = {
    ipcMain,
    isTrustedSender: sender => sender.getURL().startsWith('http://localhost:5173'),
    service: {
      snapshot: async () => ({ categories: [], backups: {} }),
      setDirectory: async () => ({ categories: [], backups: {} }),
      restoreDefault: async () => ({ categories: [], backups: {} }),
      usage: async () => USAGE,
      clearCache: async (ids) => { cleared.push(ids); return CLEANED },
    },
    memory: {
      optimize: async () => OPTIMIZED,
      getPolicy: async () => POLICY,
      setPolicy: async (patch) => { saved.push(patch); return { ...POLICY, ...patch } },
      onResult(listener) {
        resultListener = listener
        return () => { unsubscribed += 1; resultListener = undefined }
      },
    },
    broadcast: (channel, payload) => { broadcasts.push({ channel, payload }) },
    chooseDirectory: async () => undefined,
  }
  const registration = registerStorageIpc(options)
  const sender = { getURL: () => 'http://localhost:5173/app' }
  const untrusted = { getURL: () => 'https://evil.example' }
  const invoke = (channel: string, args: unknown[] = [], who = sender): Promise<unknown> => {
    const handler = handlers.get(channel)
    assert.ok(handler, `missing handler ${channel}`)
    return Promise.resolve().then(() => handler({ sender: who }, ...args))
  }
  return {
    handlers,
    broadcasts,
    invoke,
    registration,
    cleared,
    saved,
    emitResult: (result: MemoryOptimizeResult) => resultListener?.(result),
    unsubscribed: () => unsubscribed,
  }
}

test('registerStorageIpc 校验来源与载荷，并正确透传缓存/内存请求', async () => {
  const h = harness()
  assert.equal(await h.invoke(STORAGE_IPC_CHANNELS.usage, [{}], { getURL: () => 'https://evil.example' }), undefined)
  await assert.rejects(h.invoke(STORAGE_IPC_CHANNELS.clearCache, [{ ids: ['logs'] }], { getURL: () => 'https://evil.example' }), /未授权/u)
  assert.deepEqual(await h.invoke(STORAGE_IPC_CHANNELS.usage, [{}]), USAGE)
  await assert.rejects(h.invoke(STORAGE_IPC_CHANNELS.clearCache, [{ ids: ['C:/Windows'] }]), /不支持的缓存类型/u)
  await assert.rejects(h.invoke(STORAGE_IPC_CHANNELS.clearCache, [{ ids: [] }]), /不支持的缓存类型/u)
  assert.deepEqual(await h.invoke(STORAGE_IPC_CHANNELS.clearCache, [{ ids: ['logs'] }]), CLEANED)
  assert.deepEqual(h.cleared, [['logs']])
  assert.deepEqual(await h.invoke(STORAGE_IPC_CHANNELS.optimizeMemory, [{}]), OPTIMIZED)
  await assert.rejects(h.invoke(STORAGE_IPC_CHANNELS.optimizeMemory, [{ extra: true }]), /无效/u)
  assert.deepEqual(await h.invoke(STORAGE_IPC_CHANNELS.getMemoryPolicy, [{}]), POLICY)
  await assert.rejects(h.invoke(STORAGE_IPC_CHANNELS.setMemoryPolicy, [{ thresholdMb: 100 }]), /无效的内存优化策略/u)
  const next = await h.invoke(STORAGE_IPC_CHANNELS.setMemoryPolicy, [{ auto: true }])
  assert.equal((next as MemoryOptimizePolicy).auto, true)
  assert.deepEqual(h.saved, [{ auto: true }])
})

test('内存优化结果通过固定事件广播，dispose 后注销订阅与 handler', async () => {
  const h = harness()
  h.emitResult(OPTIMIZED)
  assert.deepEqual(h.broadcasts, [{ channel: STORAGE_IPC_CHANNELS.memoryOptimized, payload: OPTIMIZED }])
  h.registration.dispose()
  assert.equal(h.unsubscribed(), 1)
  assert.equal(h.handlers.size, 0)
})