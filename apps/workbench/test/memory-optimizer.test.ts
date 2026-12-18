import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  forceMainGc,
  MemoryOptimizer,
  type MemoryOptimizerOptions,
  type MemoryOptimizePolicy,
} from '../src/memory-optimizer.js'
import type { AppProcessMetric } from '../src/chrome-metrics-shared.js'

const METRICS: readonly AppProcessMetric[] = [
  { pid: 101, type: 'Browser', memory: { workingSetSize: 10_000 } },
  { pid: 202, type: 'Tab', memory: { workingSetSize: 20_000 } },
]

async function policyPath(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tarness-memory-opt-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'storage-maintenance.json')
}

test('优化按顺序释放缓存、GC、收缩工作集，并返回前后内存差', async (t) => {
  const filePath = await policyPath(t)
  const events: string[] = []
  let measureCount = 0
  let time = new Date('2026-12-18T01:00:00.000Z')
  const results: unknown[] = []
  const options: MemoryOptimizerOptions = {
    filePath,
    platform: 'win32',
    appMetrics: () => METRICS,
    privateWorkingSets: async (pids) => {
      measureCount += 1
      events.push(`measure:${measureCount}`)
      return measureCount === 1
        ? new Map(pids.map(pid => [pid, pid === 101 ? 7_000 : 16_000]))
        : new Map(pids.map(pid => [pid, pid === 101 ? 5_000 : 10_000]))
    },
    trimWorkingSets: async (pids) => {
      events.push(`trim:${pids.join(',')}`)
      return { attempted: pids.length, trimmed: pids.length }
    },
    gcMain: () => { events.push('mainGc') },
    releaseRenderers: async () => { events.push('release') },
    gcRenderers: async () => { events.push('rendererGc') },
    now: () => time,
    settleDelayMs: 0,
  }
  const optimizer = new MemoryOptimizer(options)
  optimizer.onResult(result => { results.push(result) })
  const result = await optimizer.optimize()
  assert.deepEqual(events, ['measure:1', 'release', 'mainGc', 'rendererGc', 'trim:101,202', 'measure:2'])
  assert.equal(result.beforeKb, 23_000)
  assert.equal(result.afterKb, 15_000)
  assert.equal(result.freedKb, 8_000)
  assert.deepEqual(result.steps, { rendererRelease: true, mainGc: true, rendererGc: true, workingSetTrim: true })
  assert.equal(result.trigger, 'manual')
  assert.equal(results.length, 1)
  const persisted = JSON.parse(await readFile(filePath, 'utf8')) as MemoryOptimizePolicy
  assert.equal(persisted.lastFreedKb, 8_000)
  assert.equal(persisted.lastTrigger, 'manual')
  assert.equal(persisted.lastOptimizedAt, time.toISOString())
})

test('并发调用合并为同一次优化，且策略写回后重新加载仍生效', async (t) => {
  const filePath = await policyPath(t)
  let releaseCount = 0
  let trimCount = 0
  const optimizer = new MemoryOptimizer({
    filePath,
    platform: 'win32',
    appMetrics: () => METRICS,
    privateWorkingSets: async pids => new Map(pids.map(pid => [pid, 4_000])),
    trimWorkingSets: async () => { trimCount += 1; return { attempted: 2, trimmed: 1 } },
    gcMain: () => undefined,
    releaseRenderers: async () => { releaseCount += 1 },
    gcRenderers: async () => undefined,
    settleDelayMs: 0,
  })
  const first = optimizer.optimize()
  const second = optimizer.optimize()
  assert.equal(first, second)
  await first
  assert.equal(releaseCount, 1)
  assert.equal(trimCount, 1)

  const saved = await optimizer.setPolicy({ auto: true, thresholdMb: 4096 })
  assert.equal(saved.auto, true)
  assert.equal(saved.thresholdMb, 4096)
  const reloaded = new MemoryOptimizer({ ...optimizerOptionsForRead(filePath) })
  const policy = await reloaded.getPolicy()
  assert.equal(policy.auto, true)
  assert.equal(policy.thresholdMb, 4096)
  await assert.rejects(optimizer.setPolicy({ thresholdMb: 100 }), /512–16384/u)
  await assert.rejects(optimizer.setPolicy({ auto: 'yes' }), /布尔值/u)
  await assert.rejects(optimizer.setPolicy({ thresholdMb: 1024, extra: true }), /不支持/u)
})

function optimizerOptionsForRead(filePath: string): MemoryOptimizerOptions {
  return {
    filePath,
    platform: 'linux',
    appMetrics: () => [],
    gcMain: () => undefined,
    releaseRenderers: () => undefined,
    gcRenderers: () => undefined,
  }
}

test('步骤失败会降级返回，不抛出；非 Windows 不调用工作集收缩', async (t) => {
  const filePath = await policyPath(t)
  let trimCalled = false
  const optimizer = new MemoryOptimizer({
    filePath,
    platform: 'win32',
    appMetrics: () => METRICS,
    privateWorkingSets: async pids => new Map(pids.map(pid => [pid, 4_000])),
    trimWorkingSets: async () => { trimCalled = true; throw new Error('OpenProcess denied') },
    gcMain: () => { throw new Error('gc unavailable') },
    releaseRenderers: () => { throw new Error('renderer gone') },
    gcRenderers: async () => { throw new Error('debugger attached') },
    settleDelayMs: 0,
  })
  const result = await optimizer.optimize()
  assert.equal(trimCalled, true)
  assert.deepEqual(result.steps, { rendererRelease: false, mainGc: false, rendererGc: false, workingSetTrim: false })

  let linuxTrimCalled = false
  const linuxOptimizer = new MemoryOptimizer({
    filePath: `${filePath}.linux`,
    platform: 'linux',
    appMetrics: () => [{ pid: 1, type: 'Browser', memory: { workingSetSize: 9_000 } }],
    trimWorkingSets: async () => { linuxTrimCalled = true; return { attempted: 1, trimmed: 1 } },
    gcMain: () => undefined,
    releaseRenderers: () => undefined,
    gcRenderers: () => undefined,
    settleDelayMs: 0,
  })
  const linuxResult = await linuxOptimizer.optimize()
  assert.equal(linuxTrimCalled, false)
  assert.equal(linuxResult.steps.workingSetTrim, false)
  assert.equal(linuxResult.beforeKb, 9_000)
})

test('自动优化遵守开关、阈值、5 分钟冷却，并记录为 auto 触发', async (t) => {
  const filePath = await policyPath(t)
  const thresholdKb = 512 * 1024
  let time = new Date('2026-12-18T01:00:00.000Z')
  let currentKb = 300 * 1024
  let runs = 0
  const optimizer = new MemoryOptimizer({
    filePath,
    platform: 'win32',
    appMetrics: () => [{ pid: 101, type: 'Browser', memory: { workingSetSize: 1_000 } }],
    privateWorkingSets: async () => new Map([[101, currentKb]]),
    trimWorkingSets: async () => ({ attempted: 1, trimmed: 1 }),
    gcMain: () => { runs += 1; currentKb = thresholdKb },
    releaseRenderers: () => undefined,
    gcRenderers: () => undefined,
    now: () => time,
    settleDelayMs: 0,
  })
  const seen: string[] = []
  optimizer.onResult(result => { seen.push(`${result.trigger}:${result.freedKb}`) })

  assert.equal(await optimizer.checkAuto(), undefined, '默认关闭自动优化')
  await optimizer.setPolicy({ auto: true, thresholdMb: 512 })
  assert.equal(await optimizer.checkAuto(), undefined, '低于阈值不优化')

  currentKb = thresholdKb + 1024
  const first = await optimizer.checkAuto()
  assert.equal(first?.trigger, 'auto')
  assert.equal(first?.freedKb, 1024)
  assert.equal(runs, 1)
  assert.deepEqual(seen, ['auto:1024'])

  currentKb = thresholdKb + 2048
  time = new Date(time.getTime() + 60_000)
  assert.equal(await optimizer.checkAuto(), undefined, '冷却期内跳过')
  assert.equal(runs, 1)

  time = new Date(time.getTime() + 5 * 60_000)
  const second = await optimizer.checkAuto()
  assert.equal(second?.trigger, 'auto')
  assert.equal(runs, 2)
  assert.equal((await optimizer.getPolicy()).lastTrigger, 'auto')
})

test('主进程 GC 可在当前 Node 运行环境触发', () => {
  assert.doesNotThrow(() => forceMainGc())
})