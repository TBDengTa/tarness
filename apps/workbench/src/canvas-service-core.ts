/**
 * 画布内嵌视图的纯逻辑控制器（不 import electron，可单测）。
 *
 * 负责把渲染层给的矩形夹在主窗口内容区内、处理窗口 resize、显隐与销毁。
 */

import type { CanvasBounds } from "./canvas-service-shared.js";

export interface CanvasEmbedView {
  setBounds(bounds: CanvasBounds): void;
  setVisible(visible: boolean): void;
  setBackgroundColor(color: string): void;
  loadURL(url: string): Promise<void>;
  reload(): void;
  close(): void;
  send(channel: string, ...args: unknown[]): void;
  executeJavaScript?(code: string): Promise<unknown>;
  isDestroyed(): boolean;
}

export interface CanvasEmbedWindow {
  getContentSize(): { readonly width: number; readonly height: number };
  attachView(view: CanvasEmbedView): void;
  detachView(view: CanvasEmbedView): void;
  subscribeResize(listener: () => void): () => void;
  subscribeClosed(listener: () => void): () => void;
  focus(): void;
  isDestroyed(): boolean;
}

export function clampCanvasBounds(
  bounds: CanvasBounds,
  content: { readonly width: number; readonly height: number },
): CanvasBounds {
  const maxWidth = Math.max(1, Math.floor(content.width));
  const maxHeight = Math.max(1, Math.floor(content.height));
  const x = Math.min(Math.max(0, Math.floor(bounds.x)), Math.max(0, maxWidth - 1));
  const y = Math.min(Math.max(0, Math.floor(bounds.y)), Math.max(0, maxHeight - 1));
  const width = Math.min(Math.max(1, Math.floor(bounds.width)), maxWidth - x);
  const height = Math.min(Math.max(1, Math.floor(bounds.height)), maxHeight - y);
  return { x, y, width, height };
}

export class CanvasEmbedController {
  readonly #window: CanvasEmbedWindow;
  readonly #view: CanvasEmbedView;
  readonly #unsubscribeResize: () => void;
  readonly #unsubscribeClosed: () => void;
  #requestedBounds: CanvasBounds | undefined;
  #appliedBounds: CanvasBounds | undefined;
  #visible = false;
  #destroyed = false;

  constructor(window: CanvasEmbedWindow, view: CanvasEmbedView) {
    this.#window = window;
    this.#view = view;
    window.attachView(view);
    view.setVisible(false);
    this.#unsubscribeResize = window.subscribeResize(() => {
      if (this.#destroyed || this.#requestedBounds === undefined) return;
      this.#applyBounds();
    });
    this.#unsubscribeClosed = window.subscribeClosed(() => {
      this.destroy();
    });
  }

  get appliedBounds(): CanvasBounds | undefined {
    return this.#appliedBounds;
  }

  get visible(): boolean {
    return this.#visible;
  }

  get destroyed(): boolean {
    return this.#destroyed;
  }

  #applyBounds(): void {
    if (this.#destroyed || this.#requestedBounds === undefined) return;
    const applied = clampCanvasBounds(this.#requestedBounds, this.#window.getContentSize());
    this.#appliedBounds = applied;
    this.#view.setBounds(applied);
  }

  setBounds(bounds: CanvasBounds): void {
    if (this.#destroyed) return;
    this.#requestedBounds = bounds;
    this.#applyBounds();
  }

  setVisible(visible: boolean): void {
    if (this.#destroyed) return;
    this.#visible = visible && !this.#window.isDestroyed() && !this.#view.isDestroyed();
    this.#view.setVisible(this.#visible);
  }

  show(bounds?: CanvasBounds): void {
    if (bounds !== undefined) this.setBounds(bounds);
    this.setVisible(true);
  }

  hide(): void {
    this.setVisible(false);
  }

  setBackgroundColor(color: string): void {
    if (this.#destroyed) return;
    this.#view.setBackgroundColor(color);
  }

  async loadURL(url: string): Promise<void> {
    if (this.#destroyed) return;
    await this.#view.loadURL(url);
  }

  reload(): void {
    if (this.#destroyed) return;
    this.#view.reload();
  }

  send(channel: string, ...args: unknown[]): void {
    if (this.#destroyed || this.#view.isDestroyed()) return;
    this.#view.send(channel, ...args);
  }

  focusWindow(): void {
    if (this.#destroyed || this.#window.isDestroyed()) return;
    this.#window.focus();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#visible = false;
    this.#unsubscribeResize();
    this.#unsubscribeClosed();
    try {
      this.#window.detachView(this.#view);
    } catch {
      /* window may already be closed */
    }
    try {
      this.#view.close();
    } catch {
      /* view may already be destroyed */
    }
  }
}