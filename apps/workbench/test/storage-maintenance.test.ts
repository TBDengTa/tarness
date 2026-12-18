import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { StorageMaintenanceService, type StorageSessionCleaner } from '../src/storage-maintenance.js'
import type { StorageCategoryState } from '../src/storage-policy.js'

async function putFile(path: string, bytes: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, Buffer.alloc(bytes, 1))
}

function category(id: StorageCategoryState['id'], path: string, defaultPath = path): StorageCategoryState {
  return { id, path, defaultPath, custom: path !== defaultPath, exists: true, ...(id === 'chatHistory' ? { linked: true } : {}) }
}

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'tarness-storage-maint-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const userData = join(root, 'userData')
  const stateRoot = join(root, 'state')
  const logsRoot = join(stateRoot, 'logs')
  const workspace = join(root, 'workspace')
  const realChats = join(root, 'real-chats')
  const chatLink = join(root, 'chat-link')
  const downloads = workspace
  const canvas = join(root, 'canvas')

  await putFile(join(workspace, 'a.bin'), 100)
  await putFile(join(workspace, 'nested', 'b.bin'), 50)
  await putFile(join(realChats, 'session.json'), 30)
  await symlink(realChats, chatLink, process.platform === 'win32' ? 'junction' : 'dir')
  await putFile(join(canvas, 'project.bin'), 20)
  try {
    await symlink(canvas, join(canvas, 'loop'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    /* 某些 Windows 环境禁止创建链接时跳过循环测试 */
  }

  await putFile(join(userData, 'Cache', 'http.bin'), 1000)
  await putFile(join(userData, 'Code Cache', 'js', 'code.bin'), 200)
  await putFile(join(userData, 'GPUCache', 'gpu.bin'), 300)
  await putFile(join(userData, 'Partitions', 'omp-managed-browser-space-1', 'Cache', 'p.bin'), 400)
  await putFile(join(userData, 'tmp', 'tmp.bin'), 50)
  await putFile(join(stateRoot, 'tmp', 'state-tmp.bin'), 60)
  await putFile(join(logsRoot, 'host-2026-12-17.log'), 70)
  await putFile(join(logsRoot, 'host-2026-12-18.log'), 80)
  await putFile(join(logsRoot, 'keep.txt'), 90)

  const categories = [
    category('defaultWorkspace', workspace),
    category('chatHistory', chatLink, realChats),
    category('downloads', downloads, join(root, 'downloads-default')),
    category('canvasProjects', canvas),
  ]
  const defaultSession: StorageSessionCleaner & {
    clearCache: () => Promise<void>
    clearCodeCaches: (options: { urls?: string[] }) => Promise<void>
  } = {
    clearCache: async () => undefined,
    clearCodeCaches: async () => undefined,
  }
  return { root, userData, stateRoot, logsRoot, workspace, realChats, chatLink, canvas, categories, defaultSession }
}

test('目录统计跟随顶层链接、跳过嵌套链接，并对重复路径去重', async (t) => {
  const f = await fixture(t)
  const service = new StorageMaintenanceService({
    userDataDir: f.userData,
    stateRoot: f.stateRoot,
    logsRoot: f.logsRoot,
    categories: async () => f.categories,
    defaultSession: f.defaultSession,
    now: () => new Date('2026-12-18T10:00:00+08:00'),
  })
  const usage = await service.usage()
  const byId = new Map(usage.categories.map(item => [item.id, item]))
  assert.equal(byId.get('defaultWorkspace')?.bytes, 150)
  assert.equal(byId.get('defaultWorkspace')?.files, 2)
  assert.equal(byId.get('chatHistory')?.bytes, 30)
  assert.equal(byId.get('chatHistory')?.files, 1)
  assert.equal(byId.get('downloads')?.bytes, 150)
  assert.equal(byId.get('canvasProjects')?.bytes, 20)
  assert.equal(byId.get('canvasProjects')?.files, 1, '嵌套的链接不会被递归统计')
  assert.equal(usage.totalCategoryBytes, 200, '重复的下载目录只计入一次')
  assert.equal(usage.totalCategoryFiles, 4)
  assert.equal(usage.scannedAt, '2026-12-18T02:00:00.000Z')
})

test('缓存分组按固定白名单统计，不混入配置或其他文件', async (t) => {
  const f = await fixture(t)
  const service = new StorageMaintenanceService({
    userDataDir: f.userData,
    stateRoot: f.stateRoot,
    logsRoot: f.logsRoot,
    categories: async () => f.categories,
    defaultSession: f.defaultSession,
  })
  const usage = await service.usage()
  const caches = new Map(usage.caches.map(item => [item.id, item]))
  assert.equal(caches.get('networkCache')?.bytes, 1400)
  assert.equal(caches.get('codeCache')?.bytes, 200)
  assert.equal(caches.get('gpuCache')?.bytes, 300)
  assert.equal(caches.get('logs')?.bytes, 240)
  assert.equal(caches.get('tempFiles')?.bytes, 110)
  assert.equal(usage.totalCacheBytes, 2250)
  assert.equal(usage.reclaimableBytes, 2250)
})

test('清理只删除缓存、旧日志与自有临时文件，保留当天日志与用户数据', async (t) => {
  const f = await fixture(t)
  const clearedSessions: string[] = []
  const defaultSession: StorageSessionCleaner = {
    async clearCache() { clearedSessions.push('default:cache') },
    async clearCodeCaches() { clearedSessions.push('default:code') },
  }
  const partitionSession: StorageSessionCleaner = {
    async clearCache() { clearedSessions.push('partition:cache') },
    async clearCodeCaches() { clearedSessions.push('partition:code') },
  }
  const service = new StorageMaintenanceService({
    userDataDir: f.userData,
    stateRoot: f.stateRoot,
    logsRoot: f.logsRoot,
    categories: async () => f.categories,
    defaultSession,
    partitionSessions: async () => [partitionSession],
    now: () => new Date(2026, 11, 18, 10, 0, 0),
  })
  const result = await service.clearCache(['networkCache', 'codeCache', 'gpuCache', 'logs', 'tempFiles'])
  assert.deepEqual(new Set(clearedSessions), new Set(['default:cache', 'default:code', 'partition:cache', 'partition:code']))
  assert.equal(result.results.every(item => item.failed === undefined), true)
  assert.equal(result.freedBytes, 2250 - 170, '当天日志 80 与 keep.txt 90 保留，其余可清理')
  const after = new Map(result.usage.caches.map(item => [item.id, item]))
  assert.equal(after.get('networkCache')?.bytes, 0)
  assert.equal(after.get('codeCache')?.bytes, 0)
  assert.equal(after.get('gpuCache')?.bytes, 0)
  assert.equal(after.get('logs')?.bytes, 170)
  assert.equal(after.get('tempFiles')?.bytes, 0)
  assert.equal(await readFile(join(f.logsRoot, 'host-2026-12-18.log'), 'utf8').then(text => text.length), 80)
  assert.match(await readFile(join(f.logsRoot, 'keep.txt'), 'utf8'), /./u)
  await assert.rejects(readFile(join(f.logsRoot, 'host-2026-12-17.log')))
  assert.equal(await readFile(join(f.workspace, 'a.bin'), 'utf8').then(text => text.length), 100, '用户目录不受影响')
  assert.equal(await readFile(join(f.realChats, 'session.json'), 'utf8').then(text => text.length), 30, '链接目标不受影响')
})

test('单项 session 清理失败会上报但不会阻断其他缓存清理；非法缓存类型直接拒绝', async (t) => {
  const f = await fixture(t)
  const failingSession: StorageSessionCleaner = {
    clearCache: async () => { throw new Error('cache handle busy') },
    clearCodeCaches: async () => undefined,
  }
  const service = new StorageMaintenanceService({
    userDataDir: f.userData,
    stateRoot: f.stateRoot,
    logsRoot: f.logsRoot,
    categories: async () => f.categories,
    defaultSession: failingSession,
    now: () => new Date(2026, 11, 18, 10, 0, 0),
  })
  const result = await service.clearCache(['networkCache', 'gpuCache'])
  const networkResult = result.results.find(item => item.id === 'networkCache')
  assert.match(networkResult?.failed ?? '', /cache handle busy/u)
  const gpuResult = result.results.find(item => item.id === 'gpuCache')
  assert.equal(gpuResult?.failed, undefined)
  assert.equal(result.usage.caches.find(item => item.id === 'gpuCache')?.bytes, 0)
  assert.equal(result.results.every(item => item.freedBytes >= 0), true)
  await assert.rejects(service.clearCache(['gpuCache', 'bogus' as never]), /不支持的缓存类型/u)
})

test('扫描达到条目上限时返回 partial，不无限遍历', async (t) => {
  const f = await fixture(t)
  const service = new StorageMaintenanceService({
    userDataDir: f.userData,
    stateRoot: f.stateRoot,
    logsRoot: f.logsRoot,
    categories: async () => f.categories,
    limits: { maxEntries: 1, maxDepth: 2, yieldEvery: 0 },
  })
  const usage = await service.usage()
  assert.equal(usage.categories.some(item => item.partial), true)
})