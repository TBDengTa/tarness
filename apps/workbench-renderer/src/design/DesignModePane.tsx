import { useMemo } from "react";
import type { ManagedBrowserPage } from "@tarness/studio-protocol";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { useChatBrowser } from "../browser/ManagedBrowserPane";
import { browserDesignAvailability, requestBrowserDesignPick } from "../browser/browserDesignMode";
import "../design/designMode.css";

export interface DesignModePaneProps {
  zh?: boolean;
  sessionId?: string | undefined;
  /** Show/focus the page's browser panel in the owning conversation window (floating window included). */
  onRevealBrowserPage?: ((sessionId: string, pageId: string) => void) | undefined;
  onOpenBrowser?: (() => void) | undefined;
}

function pageLabel(page: ManagedBrowserPage): string {
  if (page.title && page.title !== page.url) return page.title;
  return page.url || "about:blank";
}

function pageEngine(page: ManagedBrowserPage): string {
  const descriptor = page.descriptor;
  if (!descriptor) return "embedded";
  return descriptor.engine + " · " + descriptor.transport;
}

/** Capability-center launcher: lists this chat's open browser pages and starts design mode on the chosen page. */
export function DesignModePane({ zh = false, sessionId, onRevealBrowserPage, onOpenBrowser }: DesignModePaneProps) {
  const { preview } = usePreviewMode();
  const { session, snap } = useChatBrowser(sessionId);
  const copy = (cn: string, en: string) => zh ? cn : en;
  const hasDesignApi = typeof globalThis.ompStudioDesignMode?.pick === "function";
  const pages = snap.state?.pages ?? [];
  const rows = useMemo(() => pages.map(page => ({
    page,
    title: pageLabel(page),
    engine: pageEngine(page),
    availability: browserDesignAvailability(page, copy, {
      preview,
      foreign: page.sessionId !== sessionId,
      hasDesignApi,
      closing: snap.closing.includes(page.id),
    }),
  })), [pages, copy, preview, sessionId, hasDesignApi, snap.closing]);

  const start = (page: ManagedBrowserPage) => {
    if (!sessionId) return;
    onRevealBrowserPage?.(sessionId, page.id);
    requestBrowserDesignPick(sessionId, page.id);
  };

  return (
    <section className="design-mode-pane design-mode-launcher" aria-label={zh ? "设计模式" : "Design mode"}>
      <header className="design-mode-intro">
        <div>
          <strong>{zh ? "在对话浏览器中进入设计模式" : "Design mode on a chat browser page"}</strong>
          <p>
            {zh
              ? "选择当前对话已打开的一个网页，页面会直接进入元素拾取；生成的 Prompt 与截图会送入所属对话的输入框，不会自动发送。"
              : "Choose a page already open in this chat. Picking happens on that same page; the prompt and screenshot go to its chat composer and are never sent automatically."}
          </p>
        </div>
        {onOpenBrowser ? (
          <button type="button" className="btn small outline" onClick={onOpenBrowser}>
            <Icon name="globe" extra="sm" />{zh ? "打开浏览器" : "Open browser"}
          </button>
        ) : null}
      </header>

      {!hasDesignApi || preview ? (
        <p className="design-mode-empty" role="status">
          {zh
            ? "设计模式仅支持 Tarness 桌面端真实网页；预览或 Web 环境不可用。"
            : "Design mode is available only on real pages in the Tarness desktop app; preview and Web are unsupported."}
        </p>
      ) : null}

      {!sessionId ? (
        <p className="design-mode-empty" role="status">
          {zh ? "先选择或新建一个对话，再在对话中打开网页。" : "Select or start a chat, then open a web page in it."}
        </p>
      ) : rows.length === 0 ? (
        <div className="design-mode-empty-state">
          <p className="design-mode-empty">
            {zh ? "当前对话还没有打开的网页。请先在对话浏览器中打开一个页面。" : "This chat has no open web pages yet. Open one in the chat browser first."}
          </p>
          {onOpenBrowser ? (
            <button type="button" className="btn small primary" onClick={onOpenBrowser}>
              <Icon name="globe" extra="sm" />{zh ? "打开对话浏览器" : "Open chat browser"}
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="design-mode-pages" aria-label={zh ? "当前对话的网页" : "Pages in this chat"}>
          {rows.map(({ page, title, engine, availability }) => (
            <li className="design-mode-page" key={page.id}>
              <span className="design-mode-favicon" aria-hidden="true">
                {page.favicon ? <img src={page.favicon} alt="" draggable={false} /> : <Icon name="globe" extra="sm" />}
              </span>
              <span className="design-mode-page-main">
                <strong title={title}>{title}</strong>
                <span className="design-mode-page-url" title={page.url}>{page.url}</span>
                <span className="design-mode-page-meta">
                  <span className={"chip xs " + (availability.available ? "green" : "gray")}>{engine}</span>
                  {!availability.available ? <span className="design-mode-page-reason">{availability.reason}</span> : null}
                </span>
              </span>
              <button
                type="button"
                className="btn small primary design-mode-page-action"
                disabled={!availability.available}
                title={availability.available ? undefined : availability.reason}
                onClick={() => start(page)}
              >
                <Icon name="wand" extra="sm" />{zh ? "设计模式" : "Design mode"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
