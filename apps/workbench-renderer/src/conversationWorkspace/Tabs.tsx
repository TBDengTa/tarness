import { useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { CanvasProjectMenu } from "../canvas/CanvasProjectMenu";
import { canvasWindowState } from "../workbench/canvasWindowState";
import { SessionTitleMark } from "../history/SessionTitleMark";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { MenuItem } from "../menus";
import { formatShortcut, SHORTCUTS } from "../keyboard/shortcuts";
import { useDock } from "../dock/DockContext";
import { DockToolsButton } from "../dock/DockMenus";
import { PanelGlyph, closePanels, definitionFor } from "../dock/panelChrome";
import { floatTitle } from "../dock/workbenchGeometry";
import { conversationWindowTint, panelWindowTint, type WindowTint } from "../dock/windowTint";
import { isConversationPanelId, type PanelId } from "../dock/types";
import type { ToolTabInfo } from "./hosts";
import type { ConversationWorkspaceLayout } from "./model";
import type { ConversationWorkspaceStore } from "./store";

/** A tool picked from the tab bar's + opens at the dock's usual floating size. */
const TOOL_WINDOW = { width: 560, height: 400 };

/** 拖拽松手点换算成独立系统窗口矩形：以指针为中心、夹取到屏幕可用区内。 */
export function dragOutNativeRect(point: { x: number; y: number }, size: { width: number; height: number } = { width: 840, height: 720 }): { x: number; y: number; width: number; height: number } {
  const availWidth = globalThis.screen?.availWidth ?? globalThis.innerWidth;
  const availHeight = globalThis.screen?.availHeight ?? globalThis.innerHeight;
  const maxX = Math.max(0, availWidth - size.width);
  const maxY = Math.max(0, availHeight - size.height);
  return {
    x: Math.min(Math.max(0, Math.round(point.x - size.width / 2)), maxX),
    y: Math.min(Math.max(0, Math.round(point.y - 24)), maxY),
    width: size.width,
    height: size.height,
  };
}

function escapeAttrValue(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

function useText() {
  const { resolvedLanguage } = useI18n();
  return (zh: string, en: string) => resolvedLanguage === "zh" ? zh : en;
}

export type WindowTab = { key: string; tint: WindowTint; minimized: boolean; native?: boolean; title: string; label: string; mark: ReactNode; extra: ReactNode; closeLabel: string; closeTip: string; focus: () => void; close: () => void };

const noSubscribe = () => () => {};
const EMPTY_LAYOUT = {} as ConversationWorkspaceLayout;

/** 工作台里的对话/工具窗口列表，按打开顺序排列。画布顶部栏和工作台窗口标签栏共用。 */
export function useWindowTabs(store: ConversationWorkspaceStore | undefined): WindowTab[] {
  const state = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? (() => EMPTY_LAYOUT));
  useSyncExternalStore(store?.hosts.subscribeTabs ?? noSubscribe, () => store?.hosts.tabsRevision ?? 0);
  const text = useText();
  if (!store) return [];
  return store.manager.getSnapshot().records.flatMap((record): WindowTab[] => {
    const native = record.placement === "native";
    const where = record.minimized ? text("已最小化", "Minimized") : native ? text("独立窗口", "Desktop window") : undefined;
    if (record.content.kind === "conversation") {
      const info = store.hosts.tab(record.content.documentId);
      const title = info?.title || state.documents.find(doc => doc.id === record.content.documentId)?.title || text("新对话", "New conversation");
      const marked = info?.titleRow?.state === "available" && !!info.titleRow.card && info.titleRow.title === title;
      return [{
        key: `conversation:${record.id}`, tint: conversationWindowTint(record.content.documentId, store), minimized: record.minimized, native, title, label: [title, info?.status?.label, where].filter(Boolean).join(" · "),
        mark: <>{native ? <Icon name="external" extra="sm" /> : marked ? null : <Icon name="message" extra="sm" />}{marked ? <SessionTitleMark row={info!.titleRow} title={title} /> : null}</>,
        extra: info?.status ? <span className={`cw-window-status ${info.status.tone}`} aria-hidden="true"><span className="dot" /></span> : null,
        closeLabel: text(`关闭 ${title}`, `Close ${title}`), closeTip: text("关闭对话视图", "Close conversation view"),
        focus: () => store.focus(record.id), close: () => store.close(record.id),
      }];
    }
    if (record.content.kind === "canvas") {
      if (!record.content.shown) return [];
      const { id, title, minimized } = record;
      return [{
        key: id, title, minimized, tint: "orange", label: [title, where].filter(Boolean).join(" · "),
        mark: <Icon name="canvas" extra="sm" />, extra: null,
        closeLabel: text(`关闭 ${title}`, `Close ${title}`), closeTip: text("关闭画布窗口", "Close canvas window"),
        focus: () => store.manager.activate(id),
        close: () => id === "canvas:main" ? canvasWindowState.close() : canvasWindowState.closeWindow(id),
      }];
    }
    const info = store.hosts.toolTab(record.id);
    if (!info) return [];
    const tools = info.count > 1 ? text(`${info.count} 个工具`, `${info.count} tools`) : undefined;
    return [{
      key: record.id, tint: panelWindowTint(info.mark.id, store), minimized: record.minimized, native, title: info.title, label: [info.title, tools, where].filter(Boolean).join(" · "),
      mark: <PanelGlyph definition={info.mark} />, extra: info.count > 1 ? <span className="dock-count" aria-hidden="true">{info.count}</span> : null,
      closeLabel: text(`关闭 ${info.title}`, `Close ${info.title}`), closeTip: info.closeTip,
      // The dock's callbacks change without a visible change; always run the latest ones.
      focus: () => store.hosts.toolTab(record.id)?.focus(), close: () => store.hosts.toolTab(record.id)?.close(),
    }];
  });
}

/** 窗口标签条的共用呈现与键盘交互：工作台窗口模式、画布顶部栏使用同一套行为。 */
export function WindowTabStrip({ tabs, activeKey, focusableKey, label, addSlot, className, onDragOut }: {
  tabs: WindowTab[];
  activeKey: string | undefined;
  focusableKey: string | undefined;
  label: string;
  addSlot: ((node: HTMLElement | null) => void) | undefined;
  className?: string | undefined;
  /** 把标签拖出主窗口客户区时回调（用于转成独立系统窗口）；窗口内拖拽不改变布局。 */
  onDragOut?: (tab: WindowTab, point: { x: number; y: number }) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const suppressClickRef = useRef(false);
  /** 标签拖拽手势：超过阈值进入拖拽，指针离开窗口客户区后松手即 drag-out。 */
  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, tab: WindowTab) => {
    if (!onDragOut || event.button !== 0) return;
    const button = event.currentTarget;
    const start = { x: event.clientX, y: event.clientY };
    const state = { moved: false, out: false };
    try { button.setPointerCapture(event.pointerId); } catch { /* capture is best-effort */ }
    const move = (e: PointerEvent) => {
      if (!state.moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) {
        state.moved = true;
        document.body.classList.add("cw-tab-dragging");
      }
      if (state.moved) {
        state.out = e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight;
        button.setAttribute("data-drag-out", state.out ? "1" : "0");
      }
    };
    const finish = (e: PointerEvent, commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      document.body.classList.remove("cw-tab-dragging");
      button.removeAttribute("data-drag-out");
      try { button.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      if (state.moved) {
        suppressClickRef.current = true;
        setTimeout(() => { suppressClickRef.current = false; }, 0);
      }
      if (commit && state.moved && state.out) onDragOut(tab, { x: e.clientX, y: e.clientY });
    };
    const up = (e: PointerEvent) => finish(e, true);
    const cancel = (e: PointerEvent) => finish(e, false);
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") finish(e as unknown as PointerEvent, false); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  };
  useLayoutEffect(() => {
    if (activeKey) list.current?.querySelector<HTMLElement>(`[data-window-tab="${escapeAttrValue(activeKey)}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeKey]);
  const focusTab = (key: string | undefined) => {
    if (!key) return;
    list.current?.querySelector<HTMLButtonElement>(`[data-window-tab="${escapeAttrValue(key)}"] [role="tab"]`)?.focus();
  };
  const close = (index: number) => {
    const neighbour = tabs[index + 1] ?? tabs[index - 1];
    const hadFocus = !!list.current?.contains(document.activeElement);
    tabs[index]!.close();
    if (hadFocus) requestAnimationFrame(() => focusTab(neighbour?.key));
  };
  // Arrows only move focus: activating a window moves focus into it, which would end keyboard travel along the strip.
  const keys = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    const count = tabs.length;
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      focusTab(tabs[event.key === "Home" ? 0 : event.key === "End" ? count - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + count) % count]?.key);
    } else if (event.key === "Delete") {
      event.preventDefault();
      close(index);
    }
  };
  return <div className={`cw-tab-strip${className ? ` ${className}` : ""}`}>
    <div className="cw-tabs" ref={list} role="tablist" aria-label={label}>
      {tabs.map((tab, index) => {
        const active = tab.key === activeKey, focusable = tab.key === focusableKey ? 0 : -1;
        return <div key={tab.key} role="presentation" data-window-tab={tab.key} data-window-tint={tab.tint} className={`cw-tab${active ? " is-active" : ""}${tab.minimized ? " is-minimized" : ""}`}>
          <button type="button" role="tab" className="cw-tab-label" aria-selected={active} tabIndex={focusable} aria-label={tab.label} data-tip={tab.label}
            onPointerDown={event => startDrag(event, tab)}
            onClick={event => { if (suppressClickRef.current) { event.preventDefault(); event.stopPropagation(); return; } tab.focus(); }}
            onKeyDown={event => keys(event, index)}>
            {tab.mark}<span className="cw-tab-title">{tab.title}</span>{tab.extra}
          </button>
          <button type="button" className="cw-tab-close" tabIndex={focusable} aria-label={tab.closeLabel} data-tip={tab.closeTip}
            onClick={() => close(index)}><Icon name="x" extra="sm" /></button>
        </div>;
      })}
    </div>
    <span className="cw-tab-add-slot" ref={addSlot} />
  </div>;
}

/** Window mode: one tab per window, conversations and tools alike (minimized and desktop windows included), in the order they opened.
    A tab focuses its window where it is; × closes it like the window's own ×. The active conversation's dock fills the + slot. */
export function WindowTabs({ store, addSlot, onDragOut }: { store: ConversationWorkspaceStore; addSlot: (node: HTMLElement | null) => void; onDragOut?: (tab: WindowTab, point: { x: number; y: number }) => void }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const focused = useSyncExternalStore(store.windows.subscribe, () => store.windows.getSnapshot().activeId);
  const binding = useSyncExternalStore(store.shellBridge.subscribe, store.shellBridge.getSnapshot);
  const text = useText();
  const tabs = useWindowTabs(store);
  // 无限画布是工作台里的另一个窗口：窗口模式下与对话/工具标签并排，点击可切回画布。
  if (binding && binding.route !== "canvas" && binding.canvasWindow.open && !store.manager.get("canvas:main")) {
    const { title, onOpen, onClose } = binding.canvasWindow;
    tabs.push({
      key: "canvas:window", tint: "orange", minimized: false, title,
      label: [title, text("画布窗口", "Canvas window")].join(" · "),
      mark: <Icon name="canvas" extra="sm" />, extra: null,
      closeLabel: text(`关闭 ${title}`, `Close ${title}`),
      closeTip: text("关闭画布窗口", "Close canvas window"),
      focus: onOpen, close: onClose,
    });
  }
  // A focused window wins; with every window minimized, the conversation holding the shared chrome stays selected.
  const owner = state.views.find(view => view.documentId === state.activeDocumentId);
  const focusedKey = focused ?? undefined;
  const activeKey = focusedKey !== undefined && tabs.some(tab => tab.key === focusedKey) ? focusedKey : owner ? `conversation:${owner.id}` : undefined;
  const focusableKey = (activeKey !== undefined && tabs.some(tab => tab.key === activeKey) ? activeKey : tabs[0]?.key) ?? undefined;
  return <WindowTabStrip tabs={tabs} activeKey={activeKey} focusableKey={focusableKey} label={text("窗口标签", "Window tabs")} addSlot={addSlot} onDragOut={onDragOut} />;
}

/** Inside a conversation's dock: publishes its tool windows to the window tab bar. */
export function ToolWindowTabs({ workspace, documentId }: { workspace: ConversationWorkspaceStore; documentId: string }) {
  const { layout, definitions, store, conversationTitle } = useDock();
  const text = useText();
  const tabs = layout.floats.filter(group => !isConversationPanelId(group.id)).map((group): ToolTabInfo => {
    const definition = definitionFor(definitions, group.active);
    const several = group.panels.length > 1, pages = group.panels.some(panel => definitionFor(definitions, panel).close);
    return {
      windowId: store.windowId(group.id), title: floatTitle(definition.title, conversationTitle), count: group.panels.length,
      mark: { id: definition.id, title: definition.title, icon: definition.icon, ...(definition.agentId ? { agentId: definition.agentId } : {}), ...(definition.glyph ? { glyph: definition.glyph } : {}), ...(definition.status ? { status: definition.status } : {}), ...(definition.stale ? { stale: true } : {}) },
      closeTip: pages ? several ? text("关闭网页并隐藏其余工具", "Close pages and hide other tools") : text("关闭网页", "Close page") : several ? text("隐藏整组", "Hide group") : text("隐藏工具", "Hide tool"),
      focus: () => store.dispatch({ type: "open", panel: group.active }),
      close: () => closePanels(store, definitions, group.panels),
    };
  });
  useLayoutEffect(() => { workspace.hosts.setToolTabs(documentId, tabs); });
  useLayoutEffect(() => () => workspace.hosts.setToolTabs(documentId, []), [workspace, documentId]);
  return null;
}

/** The window tab bar's +, lent by the active conversation's dock: the sidebar's 「新建标签」 menu with 新建对话 on top.
    A picked tool moves into a window of its own, which is its new tab. */
export function WindowTabAdd({ workspace }: { workspace: ConversationWorkspaceStore }) {
  const { layout, store, preferences } = useDock();
  const text = useText();
  const windowed = layout.floats.filter(group => !isConversationPanelId(group.id)).flatMap(group => group.panels);
  const pick = (panel: PanelId) => {
    // A locked layout keeps every tool where it is, so the tool opens there instead.
    if (!preferences.locked) store.dispatch({ type: "move", panels: [panel], target: { region: "float", rect: workspace.nextWindowRect(TOOL_WINDOW) } });
    store.dispatch({ type: "open", panel });
  };
  return <DockToolsButton className="cw-tab-add" label={text("新建标签", "New tab")} exclude={windowed} onPick={pick}
    leading={close => <><MenuItem icon="message" kbd={formatShortcut(SHORTCUTS.newChat)} onClick={() => { close(); workspace.openNewWindow(); }}>{text("新建对话", "New conversation")}</MenuItem>
      <MenuItem icon="canvas" onClick={() => { close(); canvasWindowState.openWorkspaceCanvas(); }}>{text("新建画布", "New canvas")}</MenuItem>
      <CanvasProjectMenu onPick={mode => { close(); canvasWindowState.openWorkspaceCanvas(mode) }} />
      <div className="menu-sep" /></>} />;
}
