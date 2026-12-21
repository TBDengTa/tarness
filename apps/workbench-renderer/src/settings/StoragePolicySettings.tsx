/**
 * 设置 → 本地存储：四类目录位置与迁移、容量统计、缓存清理与内存优化。
 *
 * 位置迁移仍走主进程校验/迁移/回滚；统计、清理和内存优化都通过 preload
 * 暴露的固定通道调用，渲染层不接触文件路径白名单之外的参数。
 */

import { useCallback, useEffect, useId, useMemo, useState } from 'react'

import {
  MEMORY_THRESHOLD_CHOICES_MB,
  STORAGE_CACHE_ID_VALUES,
  type MemoryOptimizePolicy,
  type MemoryOptimizePolicyPatch,
  type MemoryOptimizeResult,
  type StorageCacheId,
  type StorageCategory,
  type StorageCategoryState,
  type StoragePolicySnapshot,
  type StorageUsageSnapshot,
} from '../../../workbench/src/storage-ipc-shared'
import { Icon } from '../icons'
import { PLATFORM } from '../platform'
import { formatWorkingSet, useProcessMemory } from '../ProcessMemoryPanel'
import { rowMemory } from '../processMemory'
import { SettingSection, Switch } from './SettingRow'
import '../canvas/canvas.css'
import './storage-settings.css'

const CATEGORY_COPY: Record<StorageCategory, { label: string; desc: string }> = {
  defaultWorkspace: {
    label: '默认对话工作区',
    desc: '未选择项目时，对话会使用这个文件夹。',
  },
  chatHistory: {
    label: '聊天记录',
    desc: '保存对话与归档。迁移后通过目录链接访问新位置，恢复默认时会同步最新记录。',
  },
  downloads: {
    label: '下载文件',
    desc: '内嵌浏览器下载文件与文件保存对话框的默认位置。',
  },
  canvasProjects: {
    label: '无限画布项目',
    desc: '画布工程与素材的保存位置。切换前会先复制到新目录，画布服务随即切换；失败会自动切回原目录。',
  },
}

const CACHE_COPY: Record<StorageCacheId, { label: string; desc: string }> = {
  networkCache: {
    label: '网络缓存',
    desc: '网页与内嵌浏览器的 HTTP 缓存，清理后再次访问会按需重新下载。',
  },
  codeCache: {
    label: '代码缓存',
    desc: 'V8 为页面脚本生成的编译缓存，清理后首次打开会重新编译。',
  },
  gpuCache: {
    label: 'GPU 与着色器缓存',
    desc: '图形驱动生成的渲染与着色器缓存；正在使用的文件会在重启后可再次清理。',
  },
  logs: {
    label: '旧诊断日志',
    desc: '清理历史 Host 诊断日志，保留当天日志。',
  },
  tempFiles: {
    label: '应用临时文件',
    desc: 'Tarness 自有临时目录中的文件，不触碰系统其他临时文件。',
  },
}

const CATEGORY_ORDER: readonly StorageCategory[] = ['defaultWorkspace', 'chatHistory', 'downloads', 'canvasProjects']

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[unit]}`
}

function formatFileCount(files: number): string {
  return `${Math.max(0, Math.round(files)).toLocaleString('zh-CN')} 个文件`
}

function formatClock(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatDateTime(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function thresholdLabel(mb: number): string {
  return mb >= 1024 && mb % 1024 === 0 ? `${mb / 1024} GB` : `${mb} MB`
}

export interface StoragePolicySettingsProps {
  onChanged?: (category: StorageCategory) => void
}

export function StoragePolicySettings({ onChanged }: StoragePolicySettingsProps) {
  const api = globalThis.ompStudioStorage
  const thresholdId = useId()
  const [snapshot, setSnapshot] = useState<StoragePolicySnapshot | undefined>(undefined)
  const [busy, setBusy] = useState<StorageCategory | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  const [usage, setUsage] = useState<StorageUsageSnapshot | undefined>(undefined)
  const [usageLoading, setUsageLoading] = useState(false)
  const [usageError, setUsageError] = useState<string | undefined>(undefined)
  const [selectedCaches, setSelectedCaches] = useState<StorageCacheId[]>([...STORAGE_CACHE_ID_VALUES])
  const [cleanupBusy, setCleanupBusy] = useState(false)
  const [cleanupError, setCleanupError] = useState<string | undefined>(undefined)
  const [cleanupNotice, setCleanupNotice] = useState<string | undefined>(undefined)

  const [memoryPolicy, setMemoryPolicy] = useState<MemoryOptimizePolicy | undefined>(undefined)
  const [memoryResult, setMemoryResult] = useState<MemoryOptimizeResult | undefined>(undefined)
  const [memoryBusy, setMemoryBusy] = useState(false)
  const [policyBusy, setPolicyBusy] = useState(false)
  const [memoryError, setMemoryError] = useState<string | undefined>(undefined)
  const { sample, unsupported, failed, refresh: refreshMemorySample } = useProcessMemory(true)

  const refresh = useCallback(async () => {
    if (!api) return
    try {
      const next = await api.snapshot()
      if (next) setSnapshot(next)
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [api])

  const refreshUsage = useCallback(async () => {
    if (!api || typeof api.usage !== 'function') return
    setUsageLoading(true)
    setUsageError(undefined)
    try {
      const next = await api.usage()
      if (next) setUsage(next)
    } catch (cause) {
      setUsageError(describeError(cause))
    } finally {
      setUsageLoading(false)
    }
  }, [api])

  const refreshMemoryPolicy = useCallback(async () => {
    if (!api || typeof api.getMemoryPolicy !== 'function') return
    try {
      const next = await api.getMemoryPolicy()
      if (next) setMemoryPolicy(next)
    } catch (cause) {
      setMemoryError(describeError(cause))
    }
  }, [api])

  useEffect(() => {
    void refresh()
    void refreshUsage()
    void refreshMemoryPolicy()
  }, [refresh, refreshUsage, refreshMemoryPolicy])

  useEffect(() => {
    if (!api || typeof api.onMemoryOptimized !== 'function') return
    return api.onMemoryOptimized((result) => {
      setMemoryResult(result)
      void refreshMemorySample()
    })
  }, [api, refreshMemorySample])

  const apply = useCallback(async (id: StorageCategory, action: () => Promise<StoragePolicySnapshot>) => {
    setBusy(id)
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await action()
      if (next) setSnapshot(next)
      const copy = CATEGORY_COPY[id]
      setNotice(id === 'defaultWorkspace'
        ? '默认对话工作区已更新，现在可以直接在对话中让 AI 创建 SKILL 和插件。'
        : id === 'canvasProjects'
        ? `${copy.label}已切换，画布会重新载入新位置。`
        : id === 'chatHistory'
          ? '聊天记录目录已切换，迁移前的内容保留在备份目录。'
          : '下载目录已更新，新的下载会保存到新位置。')
      onChanged?.(id)
      window.dispatchEvent(new CustomEvent('tarness-storage-changed', { detail: { category: id } }))
      void refreshUsage()
    } catch (cause) {
      setError(describeError(cause))
      await refresh()
    } finally {
      setBusy(undefined)
    }
  }, [onChanged, refresh, refreshUsage])

  const change = useCallback(async (id: StorageCategory) => {
    if (!api) return
    setError(undefined)
    setNotice(undefined)
    try {
      const picked = await api.chooseDirectory(id)
      if (!picked) return
      await apply(id, () => api.setDirectory(id, picked))
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [api, apply])

  const reset = useCallback(async (id: StorageCategory) => {
    if (!api) return
    await apply(id, () => api.restoreDefault(id))
  }, [api, apply])

  const stateById = (id: StorageCategory): StorageCategoryState | undefined =>
    snapshot?.categories.find(category => category.id === id)
  const categoryUsageById = (id: StorageCategory) =>
    usage?.categories.find(category => category.id === id)
  const cacheUsageById = (id: StorageCacheId) =>
    usage?.caches.find(cache => cache.id === id)

  const selectedItems = useMemo(
    () => STORAGE_CACHE_ID_VALUES.filter(id => selectedCaches.includes(id)),
    [selectedCaches],
  )
  const selectedBytes = useMemo(
    () => usage?.caches.filter(cache => selectedCaches.includes(cache.id)).reduce((sum, cache) => sum + cache.bytes, 0) ?? 0,
    [selectedCaches, usage],
  )
  const allSelected = selectedItems.length === STORAGE_CACHE_ID_VALUES.length
  const toggleCache = (id: StorageCacheId) => {
    setSelectedCaches(previous => previous.includes(id)
      ? previous.filter(item => item !== id)
      : [...previous, id])
  }
  const toggleAllCaches = () => {
    setSelectedCaches(allSelected ? [] : [...STORAGE_CACHE_ID_VALUES])
  }

  const clearSelectedCaches = useCallback(async () => {
    if (!api || typeof api.clearCache !== 'function' || selectedItems.length === 0) return
    setCleanupBusy(true)
    setCleanupError(undefined)
    setCleanupNotice(undefined)
    try {
      const result = await api.clearCache(selectedItems)
      if (result.usage) setUsage(result.usage)
      const failures = result.results.filter(item => item.failed)
      const warnings = result.results.filter(item => !item.failed && item.message)
      if (failures.length > 0) {
        setCleanupError(failures.map(item => `${CACHE_COPY[item.id].label}：${item.failed}`).join('；'))
      }
      const base = `已清理 ${result.clearedIds.length - failures.length} 项缓存，释放 ${formatStorageBytes(result.freedBytes)}`
      setCleanupNotice(warnings.length > 0 ? `${base}（${warnings.map(item => item.message).join('；')}）` : base)
    } catch (cause) {
      setCleanupError(describeError(cause))
    } finally {
      setCleanupBusy(false)
    }
  }, [api, selectedItems])

  const optimizeMemoryNow = useCallback(async () => {
    if (!api || typeof api.optimizeMemory !== 'function') return
    setMemoryBusy(true)
    setMemoryError(undefined)
    try {
      const result = await api.optimizeMemory()
      setMemoryResult(result)
      await refreshMemorySample()
      await refreshMemoryPolicy()
    } catch (cause) {
      setMemoryError(describeError(cause))
    } finally {
      setMemoryBusy(false)
    }
  }, [api, refreshMemoryPolicy, refreshMemorySample])

  const updateMemoryPolicy = useCallback(async (patch: MemoryOptimizePolicyPatch) => {
    if (!api || typeof api.setMemoryPolicy !== 'function') return
    setPolicyBusy(true)
    setMemoryError(undefined)
    try {
      const next = await api.setMemoryPolicy(patch)
      if (next) setMemoryPolicy(next)
    } catch (cause) {
      setMemoryError(describeError(cause))
    } finally {
      setPolicyBusy(false)
    }
  }, [api])

  const handleAutoChange = useCallback((next: boolean) => {
    void updateMemoryPolicy({ auto: next })
  }, [updateMemoryPolicy])

  const memoryMetric = PLATFORM === 'win32' && sample?.totalPrivateWorkingSetKb !== undefined
    ? 'privateWorkingSet'
    : 'workingSet'
  const memoryTotalKb = sample
    ? (memoryMetric === 'privateWorkingSet'
        ? sample.totalPrivateWorkingSetKb ?? sample.totalWorkingSetKb
        : sample.totalWorkingSetKb)
    : undefined
  const memoryParts = useMemo(() => {
    if (!sample) return []
    const parts = { main: 0, renderer: 0, gpu: 0, other: 0 }
    for (const row of sample.rows) {
      const value = rowMemory(row, memoryMetric) ?? 0
      if (row.kind === 'Browser') parts.main += value
      else if (row.kind === 'Tab') parts.renderer += value
      else if (row.kind === 'GPU') parts.gpu += value
      else parts.other += value
    }
    return [
      { key: 'main', label: '主进程', kb: parts.main },
      { key: 'renderer', label: '渲染进程', kb: parts.renderer },
      { key: 'gpu', label: 'GPU', kb: parts.gpu },
      { key: 'other', label: '其他', kb: parts.other },
    ]
  }, [sample, memoryMetric])

  const thresholdChoices = useMemo(() => {
    const current = memoryPolicy?.thresholdMb
    if (current === undefined || MEMORY_THRESHOLD_CHOICES_MB.includes(current as (typeof MEMORY_THRESHOLD_CHOICES_MB)[number])) {
      return [...MEMORY_THRESHOLD_CHOICES_MB]
    }
    return [...MEMORY_THRESHOLD_CHOICES_MB, current].sort((a, b) => a - b)
  }, [memoryPolicy])

  if (!api) {
    return (
      <SettingSection title="本地存储" desc="桌面端专属能力；当前环境没有本地存储接口。">
        <div className="canvas-agent-note">请在 Tarness 桌面应用中使用本地存储设置。</div>
      </SettingSection>
    )
  }

  const hasMemoryApi = typeof api.optimizeMemory === 'function'
  const canOptimize = hasMemoryApi && !memoryBusy && !unsupported
  const lastResult = memoryResult ?? (memoryPolicy?.lastOptimizedAt
    ? {
        optimizedAt: memoryPolicy.lastOptimizedAt,
        trigger: memoryPolicy.lastTrigger ?? 'manual',
        freedKb: memoryPolicy.lastFreedKb ?? 0,
        beforeKb: undefined,
        afterKb: undefined,
      }
    : undefined)
  const usagePartial = usage
    ? usage.categories.some(category => category.partial) || usage.caches.some(cache => cache.partial)
    : false

  return (
    <>
      <SettingSection title="本地存储与工作区" desc="查看磁盘占用，更改文件保存位置。迁移前请等待正在写入的任务结束。">
        {error ? <div className="storage-policy-alert is-error" role="alert"><Icon name="alert" extra="sm" />{error}</div> : null}
        {notice ? <div className="storage-policy-alert" role="status"><Icon name="check" extra="sm" />{notice}</div> : null}
        <div className="storage-overview" aria-label="存储容量总览">
          <div className="storage-overview-card">
            <span>目录数据总占用</span>
            <strong>{usage ? formatStorageBytes(usage.totalCategoryBytes) : usageLoading ? '统计中…' : '—'}</strong>
            <small>{usage ? `${formatFileCount(usage.totalCategoryFiles)}${usagePartial ? ' · 部分目录未完整统计' : ''}` : '包含四类存储目录'}</small>
          </div>
          <div className="storage-overview-card">
            <span>可清理缓存</span>
            <strong>{usage ? formatStorageBytes(usage.reclaimableBytes) : usageLoading ? '统计中…' : '—'}</strong>
            <small>{usage ? `${usage.caches.length} 个缓存分组` : '网络、代码、GPU、日志与临时文件'}</small>
          </div>
          <div className="storage-overview-card">
            <span>最近扫描</span>
            <strong>{usage ? formatClock(usage.scannedAt) : usageLoading ? '统计中…' : '—'}</strong>
            <small>{usage ? '容量按当前磁盘文件统计' : '点击刷新重新扫描'}</small>
          </div>
        </div>
        <div className="storage-overview-actions">
          <button type="button" className="btn small outline" disabled={usageLoading} onClick={() => { void refreshUsage() }}>
            {usageLoading ? '扫描中…' : '刷新容量'}
          </button>
          {usageError ? <span className="storage-policy-default" role="alert">容量统计失败：{usageError}</span> : null}
        </div>
        <h3 className="storage-location-heading">保存位置</h3>
        <div className="storage-policy-list">
          {CATEGORY_ORDER.map((id) => {
            const copy = CATEGORY_COPY[id]
            const state = stateById(id)
            const categoryUsage = categoryUsageById(id)
            const working = busy === id
            return (
              <div className="storage-policy-row" key={id} data-storage-category={id}>
                <div className="storage-policy-info">
                  <div className="storage-policy-title">
                    <strong>{copy.label}</strong>
                    {state?.custom ? <span className="storage-policy-badge">自定义</span> : <span className="storage-policy-badge is-default">默认</span>}
                    {id === 'chatHistory' && state?.linked ? <span className="storage-policy-badge is-linked">目录链接</span> : null}
                    {state && !state.exists ? <span className="storage-policy-badge is-missing">目录尚未创建</span> : null}
                    {categoryUsage?.partial ? <span className="storage-policy-badge is-missing">统计不完整</span> : null}
                    <span className="storage-policy-size">
                      {categoryUsage
                        ? formatStorageBytes(categoryUsage.bytes)
                        : usageLoading
                          ? '统计中…'
                          : '—'}
                    </span>
                  </div>
                  {usage && categoryUsage && usage.totalCategoryBytes > 0 ? (
                    <div className="storage-category-meter" aria-hidden="true"><i style={{ width: Math.min(100, 100 * categoryUsage.bytes / usage.totalCategoryBytes) + '%' }} /></div>
                  ) : null}
                  <p>{copy.desc}</p>
                  <code className="storage-policy-path" title={state?.path ?? ''}>{state?.path ?? '读取中…'}</code>
                  {categoryUsage && categoryUsage.exists ? <span className="storage-policy-meta">{formatFileCount(categoryUsage.files)}</span> : null}
                  {state?.custom ? <span className="storage-policy-default">默认：{state.defaultPath}</span> : null}
                  {(id === 'chatHistory' || id === 'canvasProjects') && snapshot?.backups[id] ? (
                    <span className="storage-policy-default">备份目录：{snapshot.backups[id]}</span>
                  ) : null}
                </div>
                <div className="storage-policy-actions">
                  <button type="button" className="btn small primary" disabled={busy !== undefined} onClick={() => void change(id)}>
                    {working ? '处理中…' : '更改位置…'}
                  </button>
                  <button type="button" className="btn small outline" disabled={busy !== undefined || !state?.custom} onClick={() => void reset(id)}>
                    恢复默认
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </SettingSection>

      <SettingSection title="缓存清理" desc="只清理可重新生成的缓存与临时文件，不会删除聊天记录、下载文件、画布工程、模型/MCP 配置或登录状态；正在使用的文件会跳过并提示。">
        <div className="storage-cache-list">
          <label className="storage-cache-all">
            <input type="checkbox" checked={allSelected} onChange={toggleAllCaches} />
            <span>全选可清理项</span>
            <span className="storage-cache-all-size">合计 {usage ? formatStorageBytes(usage.totalCacheBytes) : '—'}</span>
          </label>
          {STORAGE_CACHE_ID_VALUES.map((id) => {
            const copy = CACHE_COPY[id]
            const cacheUsage = cacheUsageById(id)
            return (
              <label className="storage-cache-row" key={id}>
                <input
                  type="checkbox"
                  checked={selectedCaches.includes(id)}
                  onChange={() => toggleCache(id)}
                />
                <span className="storage-cache-info">
                  <strong>{copy.label}</strong>
                  <span>{copy.desc}</span>
                </span>
                <span className="storage-cache-size">
                  {cacheUsage ? formatStorageBytes(cacheUsage.bytes) : usageLoading ? '统计中…' : '—'}
                </span>
              </label>
            )
          })}
        </div>
        <div className="storage-cleanup-foot">
          <span>已选 {selectedItems.length} 项 · 预计释放 {formatStorageBytes(selectedBytes)}</span>
          <button
            type="button"
            className="btn small primary"
            disabled={cleanupBusy || selectedItems.length === 0 || typeof api.clearCache !== 'function'}
            onClick={() => void clearSelectedCaches()}
          >
            {cleanupBusy ? '清理中…' : '清理所选'}
          </button>
        </div>
        {cleanupError ? <div className="storage-policy-alert is-error" role="alert"><Icon name="alert" extra="sm" />{cleanupError}</div> : null}
        {cleanupNotice ? <div className="storage-policy-alert" role="status"><Icon name="check" extra="sm" />{cleanupNotice}</div> : null}
      </SettingSection>

      <SettingSection title="内存优化" desc="释放可重建缓存并请求系统回收空闲内存。运行中的对话和终端会保留。">
        <div className="storage-memory-card">
          <div className="storage-memory-head">
            <div className="storage-memory-current">
              <span>{PLATFORM === 'win32' ? '当前 Electron 进程专用工作集' : '当前 Electron 进程工作集'}</span>
              <strong>{sample ? formatWorkingSet(memoryTotalKb ?? 0) : unsupported ? '当前环境不可用' : '采样中…'}</strong>
              {failed ? <small>采样失败，稍后自动重试</small> : null}
              {unsupported ? <small>桌面端支持读取进程内存</small> : null}
            </div>
            <button
              type="button"
              className="btn small primary"
              disabled={!canOptimize}
              onClick={() => void optimizeMemoryNow()}
            >
              {memoryBusy ? '优化中…' : '立即优化'}
            </button>
          </div>
          {memoryParts.length > 0 ? (
            <div className="storage-memory-breakdown" aria-label="按进程类型的内存占用">
              {memoryParts.map(part => (
                <div className="storage-memory-part" key={part.key}>
                  <span>{part.label}</span>
                  <strong>{formatWorkingSet(part.kb)}</strong>
                </div>
              ))}
            </div>
          ) : null}
          {lastResult ? (
            <div className="storage-memory-result" role="status">
              <strong>
                {lastResult.freedKb > 0
                  ? `已释放 ${formatWorkingSet(lastResult.freedKb)}`
                  : '优化完成，内存未明显下降'}
              </strong>
              <span>
                {lastResult.beforeKb !== undefined && lastResult.afterKb !== undefined
                  ? `${formatWorkingSet(lastResult.beforeKb)} → ${formatWorkingSet(lastResult.afterKb)} · `
                  : ''}
                {lastResult.trigger === 'auto' ? '自动优化' : '手动优化'} · {formatDateTime(lastResult.optimizedAt)}
              </span>
              {PLATFORM === 'win32' && memoryResult && !memoryResult.steps.workingSetTrim ? (
                <span>已完成垃圾回收，但工作集收缩未生效。</span>
              ) : null}
            </div>
          ) : null}
          <div className="storage-memory-auto">
            <div>
              <strong>自动内存优化</strong>
              <span>当 Electron 进程内存超过阈值时自动执行，两次优化至少间隔 5 分钟。</span>
            </div>
            <Switch
              checked={memoryPolicy?.auto ?? false}
              disabled={policyBusy || !memoryPolicy || typeof api.setMemoryPolicy !== 'function'}
              label="自动内存优化"
              onChange={handleAutoChange}
            />
          </div>
          <div className="storage-memory-threshold">
            <label htmlFor={thresholdId}>自动优化触发阈值</label>
            <select
              id={thresholdId}
              className="storage-memory-select"
              value={String(memoryPolicy?.thresholdMb ?? 2048)}
              disabled={policyBusy || !memoryPolicy || typeof api.setMemoryPolicy !== 'function'}
              onChange={(event) => { void updateMemoryPolicy({ thresholdMb: Number(event.target.value) }) }}
            >
              {thresholdChoices.map(choice => (
                <option key={choice} value={String(choice)}>{thresholdLabel(choice)}</option>
              ))}
            </select>
          </div>
          <span className="storage-policy-default">
            优化时可能短暂占用更多 CPU 或造成轻微卡顿；被移出的内存页会在再次访问时按需载入。手动优化已完成时也会记录在上方。
          </span>
        </div>
        {memoryError ? <div className="storage-policy-alert is-error" role="alert"><Icon name="alert" extra="sm" />{memoryError}</div> : null}
      </SettingSection>
    </>
  )
}