/**
 * 画布内嵌视图的窗口绑定与纯逻辑工具（不 import electron，可单测）。
 *
 * 一个画布 WebContentsView 可在主窗口与独立系统窗口之间迁移：这里只负责
 * 把视图挂到某个窗口、按该窗口内容区夹取 bounds、处理显隐和退订。
 * 窗口关闭/解绑只 detach，不关闭视图；视图生命周期由 CanvasDesktopService 管。
 */

import type { CanvasBounds } from './canvas-service-shared.js'

export interface CanvasEmbedView {
  setBounds(bounds: CanvasBounds): void
  setVisible(visible: boolean): void
  setBackgroundColor(color: string): void
  loadURL(url: string): Promise<void>
  reload(): void
  close(): void
  send(channel: string, ...args: unknown[]): void
  executeJavaScript?(code: string): Promise<unknown>
  isDestroyed(): boolean
}

export interface CanvasEmbedWindow {
  getContentSize(): { readonly width: number; readonly height: number }
  attachView(view: CanvasEmbedView): void
  detachView(view: CanvasEmbedView): void
  subscribeResize(listener: () => void): () => void
  subscribeClosed(listener: () => void): () => void
  focus(): void
  isDestroyed(): boolean
}

export function clampCanvasBounds(
  bounds: CanvasBounds,
  content: { readonly width: number; readonly height: number },
): CanvasBounds {
  const maxWidth = Math.max(1, Math.floor(content.width))
  const maxHeight = Math.max(1, Math.floor(content.height))
  const x = Math.min(Math.max(0, Math.floor(bounds.x)), Math.max(0, maxWidth - 1))
  const y = Math.min(Math.max(0, Math.floor(bounds.y)), Math.max(0, maxHeight - 1))
  const width = Math.min(Math.max(1, Math.floor(bounds.width)), maxWidth - x)
  const height = Math.min(Math.max(1, Math.floor(bounds.height)), maxHeight - y)
  return { x, y, width, height }
}

/** 单个窗口上的视图绑定；detach 只解绑，不销毁视图。 */
export class CanvasWindowBinding {
  readonly #window: CanvasEmbedWindow
  readonly #view: CanvasEmbedView
  readonly #onClosed: (() => void) | undefined
  readonly #unsubscribeResize: () => void
  readonly #unsubscribeClosed: () => void
  #requestedBounds: CanvasBounds | undefined
  #appliedBounds: CanvasBounds | undefined
  #visible = false
  #detached = false

  constructor(window: CanvasEmbedWindow, view: CanvasEmbedView, options: { readonly onClosed?: () => void } = {}) {
    this.#window = window
    this.#view = view
    this.#onClosed = options.onClosed
    window.attachView(view)
    view.setVisible(false)
    this.#unsubscribeResize = window.subscribeResize(() => {
      if (this.#detached) return
      this.#applyBounds()
    })
    this.#unsubscribeClosed = window.subscribeClosed(() => this.#handleWindowClosed())
  }

  get appliedBounds(): CanvasBounds | undefined {
    return this.#appliedBounds
  }

  get visible(): boolean {
    return !this.#detached && this.#visible
  }

  get detached(): boolean {
    return this.#detached
  }

  #applyBounds(): void {
    if (this.#detached || this.#requestedBounds === undefined) return
    if (this.#window.isDestroyed() || this.#view.isDestroyed()) return
    const applied = clampCanvasBounds(this.#requestedBounds, this.#window.getContentSize())
    this.#appliedBounds = applied
    this.#view.setBounds(applied)
  }

  setBounds(bounds: CanvasBounds): void {
    if (this.#detached) return
    this.#requestedBounds = bounds
    this.#applyBounds()
  }

  setVisible(visible: boolean): void {
    if (this.#detached) return
    this.#visible = visible && !this.#window.isDestroyed() && !this.#view.isDestroyed()
    this.#view.setVisible(this.#visible)
  }

  show(bounds?: CanvasBounds): void {
    if (this.#detached) return
    if (bounds !== undefined) this.setBounds(bounds)
    this.setVisible(true)
  }

  hide(): void {
    this.setVisible(false)
  }

  setBackgroundColor(color: string): void {
    if (this.#detached) return
    this.#view.setBackgroundColor(color)
  }

  async loadURL(url: string): Promise<void> {
    if (this.#detached) return
    await this.#view.loadURL(url)
  }

  reload(): void {
    if (this.#detached) return
    this.#view.reload()
  }

  send(channel: string, ...args: unknown[]): void {
    if (this.#detached || this.#view.isDestroyed()) return
    this.#view.send(channel, ...args)
  }

  focusWindow(): void {
    if (this.#detached || this.#window.isDestroyed()) return
    this.#window.focus()
  }

  /** 解绑窗口与视图：移除子视图并退订，不关闭视图。 */
  detach(): void {
    if (this.#detached) return
    this.#detached = true
    this.#visible = false
    this.#unsubscribeResize()
    this.#unsubscribeClosed()
    try {
      if (!this.#view.isDestroyed()) this.#view.setVisible(false)
    } catch { /* window/view may already be gone */ }
    try {
      this.#window.detachView(this.#view)
    } catch { /* window may already be closed */ }
  }

  /** 解绑并关闭视图；仅在服务销毁/重建视图时调用。 */
  closeView(): void {
    this.detach()
    try {
      if (!this.#view.isDestroyed()) this.#view.close()
    } catch { /* view may already be destroyed */ }
  }

  #handleWindowClosed(): void {
    if (this.#detached) return
    this.#detached = true
    this.#visible = false
    this.#unsubscribeResize()
    this.#unsubscribeClosed()
    try {
      this.#window.detachView(this.#view)
    } catch { /* window contentView may already be disposed */ }
    this.#onClosed?.()
  }
}
