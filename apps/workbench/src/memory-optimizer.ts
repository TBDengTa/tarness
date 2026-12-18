/**
 * 内存优化（借鉴 PCL 启动器的内存优化思路）：
 * 先释放可重建缓存，再触发 V8 垃圾回收，最后收缩 Electron 进程工作集。
 *
 * Electron-free：所有平台动作由调用方注入，headless 测试可直接验证步骤顺序、
 * 并发合并、自动阈值与冷却逻辑。返回值不包含 PID 或路径。
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import {
  projectProcessMemory,
  type AppProcessMetric,
  type ProcessMemorySample,
} from './chrome-metrics-shared.js'

export const MEMORY_THRESHOLD_MIN_MB = 512
export const MEMORY_THRESHOLD_MAX_MB = 16_384
export const MEMORY_THRESHOLD_DEFAULT_MB = 2_048
export const MEMORY_MIN_INTERVAL_MINUTES = 5
export const MEMORY_CHECK_INTERVAL_MS = 60_000

export type MemoryOptimizeTrigger = 'manual' | 'auto'

export interface MemoryOptimizePolicy {
  readonly auto: boolean
  readonly thresholdMb: number
  readonly minIntervalMinutes: number
  readonly lastOptimizedAt?: string
  readonly lastFreedKb?: number
  readonly lastTrigger?: MemoryOptimizeTrigger
}

export interface MemoryOptimizePolicyPatch {
  readonly auto?: boolean
  readonly thresholdMb?: number
}

export interface MemoryOptimizeResult {
  readonly optimizedAt: string
  readonly trigger: MemoryOptimizeTrigger
  readonly beforeKb: number
  readonly afterKb: number
  readonly freedKb: number
  readonly durationMs: number
  readonly platform: string
  readonly steps: {
    readonly rendererRelease: boolean
    readonly mainGc: boolean
    readonly rendererGc: boolean
    readonly workingSetTrim: boolean
  }
}

export interface WorkingSetTrimOutcome {
  readonly attempted: number
  readonly trimmed: number
}

export interface MemoryOptimizerOptions {
  readonly filePath: string
  readonly platform: string
  readonly appMetrics: () => readonly AppProcessMetric[]
  readonly privateWorkingSets?: (pids: readonly number[]) => Promise<ReadonlyMap<number, number>>
  readonly trimWorkingSets?: (pids: readonly number[]) => Promise<WorkingSetTrimOutcome>
  readonly gcMain: () => void
  readonly releaseRenderers: () => Promise<void> | void
  readonly gcRenderers: () => Promise<void> | void
  readonly now?: () => Date
  readonly settleDelayMs?: number
  readonly checkIntervalMs?: number
}

let mainGc: (() => void) | undefined

/** Trigger a full V8 GC in the Electron Main process. */
export function forceMainGc(): void {
  if (mainGc === undefined) {
    setFlagsFromString('--expose_gc')
    const candidate = runInNewContext('gc') as unknown
    if (typeof candidate !== 'function') throw new Error('当前运行环境不支持手动垃圾回收')
    mainGc = candidate as () => void
  }
  mainGc()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function defaultPolicy(): MemoryOptimizePolicy {
  return {
    auto: false,
    thresholdMb: MEMORY_THRESHOLD_DEFAULT_MB,
    minIntervalMinutes: MEMORY_MIN_INTERVAL_MINUTES,
  }
}

function isTrigger(value: unknown): value is MemoryOptimizeTrigger {
  return value === 'manual' || value === 'auto'
}

function normalizePolicy(raw: unknown): MemoryOptimizePolicy {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return defaultPolicy()
  const source = raw as Record<string, unknown>
  const auto = typeof source.auto === 'boolean' ? source.auto : false
  const threshold = source.thresholdMb
  const thresholdMb = typeof threshold === 'number' && Number.isInteger(threshold)
    && threshold >= MEMORY_THRESHOLD_MIN_MB && threshold <= MEMORY_THRESHOLD_MAX_MB
    ? threshold
    : MEMORY_THRESHOLD_DEFAULT_MB
  const lastOptimizedAt = typeof source.lastOptimizedAt === 'string' && Number.isFinite(Date.parse(source.lastOptimizedAt))
    ? source.lastOptimizedAt
    : undefined
  const lastFreedKb = typeof source.lastFreedKb === 'number' && Number.isFinite(source.lastFreedKb) && source.lastFreedKb >= 0
    ? Math.round(source.lastFreedKb)
    : undefined
  const lastTrigger = isTrigger(source.lastTrigger) ? source.lastTrigger : undefined
  return {
    auto,
    thresholdMb,
    minIntervalMinutes: MEMORY_MIN_INTERVAL_MINUTES,
    ...(lastOptimizedAt === undefined ? {} : { lastOptimizedAt }),
    ...(lastFreedKb === undefined ? {} : { lastFreedKb }),
    ...(lastTrigger === undefined ? {} : { lastTrigger }),
  }
}

function parsePatch(patch: unknown): MemoryOptimizePolicyPatch {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new Error('内存优化策略参数无效')
  const source = patch as Record<string, unknown>
  for (const key of Object.keys(source)) {
    if (key !== 'auto' && key !== 'thresholdMb') throw new Error('不支持的内存优化策略字段')
  }
  const result: { auto?: boolean; thresholdMb?: number } = {}
  if ('auto' in source) {
    if (typeof source.auto !== 'boolean') throw new Error('自动内存优化开关必须是布尔值')
    result.auto = source.auto
  }
  if ('thresholdMb' in source) {
    const value = source.thresholdMb
    if (typeof value !== 'number' || !Number.isInteger(value)
      || value < MEMORY_THRESHOLD_MIN_MB || value > MEMORY_THRESHOLD_MAX_MB) {
      throw new Error(`内存阈值必须在 ${MEMORY_THRESHOLD_MIN_MB}–${MEMORY_THRESHOLD_MAX_MB} MB 之间`)
    }
    result.thresholdMb = value
  }
  return result
}

interface Measurement {
  readonly kb: number
  readonly pids: readonly number[]
}

export class MemoryOptimizer {
  readonly #options: MemoryOptimizerOptions
  #policy: MemoryOptimizePolicy | undefined
  #loading: Promise<MemoryOptimizePolicy> | undefined
  #saving: Promise<void> = Promise.resolve()
  #pending: Promise<MemoryOptimizeResult> | undefined
  #checking = false
  #timer: ReturnType<typeof setInterval> | undefined
  readonly #listeners = new Set<(result: MemoryOptimizeResult) => void>()

  constructor(options: MemoryOptimizerOptions) {
    this.#options = options
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date()
  }

  async #load(): Promise<MemoryOptimizePolicy> {
    if (this.#policy !== undefined) return this.#policy
    if (this.#loading !== undefined) return await this.#loading
    const loading = (async () => {
      try {
        const parsed: unknown = JSON.parse(await readFile(this.#options.filePath, 'utf8'))
        return normalizePolicy(parsed)
      } catch {
        return defaultPolicy()
      }
    })().then((policy) => {
      this.#policy = policy
      return policy
    }).finally(() => { this.#loading = undefined })
    this.#loading = loading
    return await loading
  }

  async getPolicy(): Promise<MemoryOptimizePolicy> {
    return { ...await this.#load() }
  }

  async setPolicy(patch: unknown): Promise<MemoryOptimizePolicy> {
    const valid = parsePatch(patch)
    const current = await this.#load()
    const next: MemoryOptimizePolicy = { ...current, ...valid, minIntervalMinutes: MEMORY_MIN_INTERVAL_MINUTES }
    this.#policy = next
    await this.#persist(next)
    return { ...next }
  }

  #persist(policy: MemoryOptimizePolicy): Promise<void> {
    const write = async () => {
      await mkdir(dirname(this.#options.filePath), { recursive: true })
      const temporary = `${this.#options.filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      await writeFile(temporary, `${JSON.stringify(policy, null, 2)}\n`, 'utf8')
      await rename(temporary, this.#options.filePath)
    }
    const next = this.#saving.then(write, write)
    this.#saving = next.then(() => undefined, () => undefined)
    return next
  }

  onResult(listener: (result: MemoryOptimizeResult) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #publish(result: MemoryOptimizeResult): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(result)
      } catch {
        /* 订阅方异常不阻断优化结果 */
      }
    }
  }

  async #measure(): Promise<Measurement> {
    try {
      const metrics = this.#options.appMetrics()
      const pids = metrics
        .map(metric => metric.pid)
        .filter((pid): pid is number => typeof pid === 'number' && Number.isInteger(pid) && pid > 0)
      const privateWorkingSets = this.#options.platform === 'win32' && this.#options.privateWorkingSets && pids.length > 0
        ? await this.#options.privateWorkingSets(pids)
        : undefined
      const sample: ProcessMemorySample = projectProcessMemory(metrics, this.#now().toISOString(), {
        platform: this.#options.platform,
        ...(privateWorkingSets === undefined ? {} : { privateWorkingSets }),
      })
      const kb = this.#options.platform === 'win32' && sample.totalPrivateWorkingSetKb !== undefined
        ? sample.totalPrivateWorkingSetKb
        : sample.totalWorkingSetKb
      return { kb, pids }
    } catch {
      return { kb: 0, pids: [] }
    }
  }

  optimize(): Promise<MemoryOptimizeResult> {
    return this.#enqueue('manual')
  }

  #enqueue(trigger: MemoryOptimizeTrigger, premeasured?: Measurement): Promise<MemoryOptimizeResult> {
    if (this.#pending !== undefined) return this.#pending
    const run = this.#run(trigger, premeasured).finally(() => {
      if (this.#pending === run) this.#pending = undefined
    })
    this.#pending = run
    return run
  }

  async #run(trigger: MemoryOptimizeTrigger, premeasured?: Measurement): Promise<MemoryOptimizeResult> {
    const startedAt = Date.now()
    const before = premeasured ?? await this.#measure()

    let rendererRelease = false
    try {
      await this.#options.releaseRenderers()
      rendererRelease = true
    } catch {
      rendererRelease = false
    }

    let mainGcOk = false
    try {
      this.#options.gcMain()
      mainGcOk = true
    } catch {
      mainGcOk = false
    }

    let rendererGc = false
    try {
      await this.#options.gcRenderers()
      rendererGc = true
    } catch {
      rendererGc = false
    }

    let workingSetTrim = false
    if (this.#options.platform === 'win32' && this.#options.trimWorkingSets && before.pids.length > 0) {
      try {
        const outcome = await this.#options.trimWorkingSets(before.pids)
        workingSetTrim = outcome.attempted > 0 && outcome.trimmed > 0
      } catch {
        workingSetTrim = false
      }
    }

    const settleDelayMs = this.#options.settleDelayMs ?? 120
    if (settleDelayMs > 0) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, settleDelayMs)
        timer.unref?.()
      })
    }

    const after = await this.#measure()
    const optimizedAt = this.#now().toISOString()
    const result: MemoryOptimizeResult = {
      optimizedAt,
      trigger,
      beforeKb: before.kb,
      afterKb: after.kb,
      freedKb: Math.max(0, before.kb - after.kb),
      durationMs: Math.max(0, Date.now() - startedAt),
      platform: this.#options.platform,
      steps: { rendererRelease, mainGc: mainGcOk, rendererGc, workingSetTrim },
    }

    const current = await this.#load()
    const next: MemoryOptimizePolicy = {
      ...current,
      lastOptimizedAt: optimizedAt,
      lastFreedKb: result.freedKb,
      lastTrigger: trigger,
    }
    this.#policy = next
    try {
      await this.#persist(next)
    } catch {
      /* 记录上次优化结果失败不影响本次结果 */
    }
    this.#publish(result)
    return result
  }

  /** 自动优化检查：超过阈值且距上次优化 ≥ 5 分钟时执行一次。 */
  async checkAuto(): Promise<MemoryOptimizeResult | undefined> {
    if (this.#checking || this.#pending !== undefined) return undefined
    this.#checking = true
    try {
      const policy = await this.#load()
      if (!policy.auto) return undefined
      const lastAt = policy.lastOptimizedAt === undefined ? 0 : Date.parse(policy.lastOptimizedAt)
      const cooldown = policy.minIntervalMinutes * 60_000
      if (Number.isFinite(lastAt) && lastAt > 0 && this.#now().getTime() - lastAt < cooldown) return undefined
      const current = await this.#measure()
      if (current.kb <= 0 || current.kb < policy.thresholdMb * 1024) return undefined
      return await this.#enqueue('auto', current)
    } catch (error) {
      // 自动优化失败不影响主流程，下次轮询再试。
      void errorMessage(error)
      return undefined
    } finally {
      this.#checking = false
    }
  }

  start(): void {
    if (this.#timer !== undefined) return
    void this.#load().catch(() => undefined)
    const interval = this.#options.checkIntervalMs ?? MEMORY_CHECK_INTERVAL_MS
    this.#timer = setInterval(() => {
      void this.checkAuto().catch(() => undefined)
    }, interval)
    this.#timer.unref?.()
  }

  dispose(): void {
    if (this.#timer !== undefined) {
      clearInterval(this.#timer)
      this.#timer = undefined
    }
    this.#listeners.clear()
  }
}