import { useSyncExternalStore } from "react";
import type { ManagedBrowserPage } from "@tarness/studio-protocol";
import type { Copy } from "./BrowserToolbar";

type PendingDesignPick = { pageId: string; requestId: number };

const pending = new Map<string, PendingDesignPick>();
const listeners = new Set<() => void>();
let sequence = 0;

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeBrowserDesignRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Request design picking on an existing page; the visible pane consumes it when ready. */
export function requestBrowserDesignPick(sessionId: string, pageId: string): void {
  pending.set(sessionId, { pageId, requestId: ++sequence });
  emit();
}

export function takePendingBrowserDesignPick(sessionId: string, pageId: string): number | undefined {
  const current = pending.get(sessionId);
  if (!current || current.pageId !== pageId) return undefined;
  pending.delete(sessionId);
  emit();
  return current.requestId;
}

export function clearPendingBrowserDesignPick(sessionId: string, pageId?: string): void {
  const current = pending.get(sessionId);
  if (!current || (pageId !== undefined && current.pageId !== pageId)) return;
  pending.delete(sessionId);
  emit();
}

export function usePendingBrowserDesignPick(sessionId: string | undefined, pageId: string | undefined): number {
  return useSyncExternalStore(
    subscribeBrowserDesignRequests,
    () => {
      if (!sessionId || !pageId) return 0;
      const current = pending.get(sessionId);
      return current && current.pageId === pageId ? current.requestId : 0;
    },
    () => 0,
  );
}

export function browserDesignAvailability(
  page: ManagedBrowserPage | undefined,
  copy: Copy,
  options: { preview: boolean; foreign: boolean; hasDesignApi: boolean; closing?: boolean },
): { available: boolean; reason?: string } {
  if (options.preview) return { available: false, reason: copy("预览模式不支持设计模式。", "Design mode is unavailable in preview mode.") };
  if (!options.hasDesignApi) return { available: false, reason: copy("设计模式仅支持 Tarness 桌面端。", "Design mode needs the Tarness desktop app.") };
  if (!page) return { available: false, reason: copy("网页不可用。", "The page is unavailable.") };
  if (options.foreign) return { available: false, reason: copy("这个网页属于另一个对话，不能在这里进入设计模式。", "This page belongs to another chat and cannot enter design mode here.") };
  const descriptor = page.descriptor;
  if (descriptor && descriptor.transport !== "embedded") {
    return { available: false, reason: descriptor.capabilities.reasons.pick ?? copy("设计模式仅支持 Tarness 内置浏览器页面。", "Design mode only supports Tarness embedded browser pages.") };
  }
  const canPick = descriptor ? descriptor.capabilities.pick : true;
  if (!canPick) return { available: false, reason: descriptor?.capabilities.reasons.pick ?? copy("当前页面不支持元素拾取。", "This page does not support element picking.") };
  if (page.devtools) return { available: false, reason: copy("请先关闭开发者工具，再进入设计模式。", "Close DevTools before starting design mode.") };
  if (options.closing) return { available: false, reason: copy("网页正在关闭。", "The page is closing.") };
  if (page.status === "released") return { available: false, reason: copy("网页已释放，请重新加载后再进入设计模式。", "The page is released; reload it before using design mode.") };
  if (page.status === "loading") return { available: false, reason: copy("页面加载完成后再进入设计模式。", "Wait for the page to finish loading before using design mode.") };
  if (page.status === "error" || page.status === "crashed") return { available: false, reason: copy("网页加载失败，无法进入设计模式。", "The page failed to load; design mode is unavailable.") };
  if (!page.url || page.url === "about:blank") return { available: false, reason: copy("先打开一个网页再进入设计模式。", "Open a web page before using design mode.") };
  return { available: true };
}
