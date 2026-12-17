/**
 * 本次会话里的「无限画布窗口」开关。
 *
 * 画布本体是单独的原生 WebContentsView，不进入对话文档持久化；这里只记录
 * 画布窗口是否已打开，让工作台窗口标签栏与画布顶部栏共享同一份标签状态。
 * 不写入 localStorage：重新启动后只有再次打开画布才会出现标签。
 */
type Listener = () => void

let open = false
const listeners = new Set<Listener>()

function emit(): void {
  for (const listener of listeners) listener()
}

export const canvasWindowState = {
  getSnapshot: (): boolean => open,
  subscribe: (listener: Listener): (() => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  open(): void {
    if (open) return
    open = true
    emit()
  },
  close(): void {
    if (!open) return
    open = false
    emit()
  },
  reset(): void {
    if (!open) return
    open = false
    emit()
  },
}