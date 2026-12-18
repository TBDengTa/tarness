/**
 * 渲染层内存释放注册表：主进程在内存优化时广播 releaseMemory，模块注册的
 * 纯缓存清理函数会同步执行。这里只清可重建缓存，不触碰会话、草稿或 UI 状态。
 */

type ReleaseCallback = () => void

const callbacks = new Set<ReleaseCallback>()

export function registerMemoryRelease(callback: ReleaseCallback): () => void {
  callbacks.add(callback)
  return () => { callbacks.delete(callback) }
}

export function releaseMemoryCaches(): number {
  let released = 0
  for (const callback of [...callbacks]) {
    try {
      callback()
      released += 1
    } catch {
      /* 单个缓存清理失败不影响其他模块 */
    }
  }
  return released
}

export function startMemoryReleaseBridge(): () => void {
  const api = globalThis.ompStudioStorage
  if (!api || typeof api.onMemoryRelease !== 'function') return () => undefined
  return api.onMemoryRelease(() => { releaseMemoryCaches() })
}