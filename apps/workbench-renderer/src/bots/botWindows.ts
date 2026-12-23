/**
 * 独立 Bot 窗口 —— 按《OMP 窗口系统规范》接入 DockStore：
 *
 * - 每个 Bot 是一个实例面板 `bot:<botId>`（§4 面板身份体系：实例型）。
 * - 打开 = DockAction `bot-open` 建浮窗组 + `setPin(group, "window")` 变为原生窗口（§3.3 / §10-B）。
 *   置顶、几何、最小化与持久化全部存在 DockStore 的 `omp.dock.v1` pins 里，不再自建第二套窗口状态。
 * - 渲染由 DockFloatingLayer → NativeFloat / FloatWindow（同一个 WindowFrame）完成；
 *   焦点走 `omp:dock-open` + WorkbenchWindows.activate（§8），Bots 页面只调用这里的 store 动作。
 */
import { useOptionalDock } from "../dock/DockContext";
import type { DockStore } from "../dock/store";
import { botPanelId, isBotPanelId, type BotPanelId, type DockFloat, type DockRect, type DockSnapshot } from "../dock/types";

export const BOT_WINDOW_MIN = { width: 360, height: 420 } as const;

/** 首次弹出时的浮窗几何；实际位置由 DockStore 按工作区范围 clamp。 */
export const DEFAULT_BOT_WINDOW: DockRect = { x: 120, y: 80, width: 520, height: 660 };

export interface BotWindowEntry {
  readonly botId: string;
  readonly panel: BotPanelId;
  readonly group: DockFloat;
}

/** `bot:<botId>` → `<botId>`（契约里的 Bot id 只含小写字母、数字与连字符）。 */
export function botPanelBotId(panel: BotPanelId): string {
  return panel.slice("bot:".length);
}

/** 某个 Bot 的窗口分组（浮窗或 pin）；未打开时为 undefined。 */
export function botWindowGroup(snapshot: DockSnapshot, botId: string): DockFloat | undefined {
  const panel = botPanelId(botId);
  return snapshot.layout.floats.find(group => group.panels.includes(panel));
}

/** 快照里所有打开着的 Bot 窗口（native、float 都算）。 */
export function botWindowEntries(snapshot: DockSnapshot): BotWindowEntry[] {
  const entries: BotWindowEntry[] = [];
  for (const group of snapshot.layout.floats) {
    for (const panel of group.panels) {
      if (isBotPanelId(panel)) entries.push({ botId: botPanelBotId(panel), panel, group });
    }
  }
  return entries;
}

/** 需要在 DockProvider 里挂 `<DockPanel>` 的 Bot 面板（去重）。 */
export function botWindowPanels(snapshot: DockSnapshot): BotPanelId[] {
  return [...new Set(botWindowEntries(snapshot).map(entry => entry.panel))];
}

/**
 * 打开（或唤起）一个 Bot 的独立窗口。
 * 新窗口先 `bot-open` 落成浮窗组，再 `setPin(…, "window")` 交给主进程的原生窗口；
 * 已有窗口则发 `open`（DockStore 会 activate 对应窗口并广播 `omp:dock-open` 聚焦）。
 */
export function openBotWindow(store: DockStore, botId: string, rect?: DockRect): BotPanelId {
  const panel = botPanelId(botId);
  const existing = botWindowGroup(store.getSnapshot(), botId);
  if (existing) {
    store.dispatch({ type: "open", panel });
    return panel;
  }
  store.dispatch({ type: "bot-open", panel, ...(rect === undefined ? {} : { rect }) });
  const group = botWindowGroup(store.getSnapshot(), botId);
  if (group && group.pin === undefined) store.setPin(group.id, "window");
  return panel;
}

/** 顶栏窗口按钮：没开就打开，已开就聚焦（同一 Bot 只会有一个窗口）。 */
export function toggleBotWindow(store: DockStore, botId: string): void {
  const existing = botWindowGroup(store.getSnapshot(), botId);
  if (!existing) {
    openBotWindow(store, botId, DEFAULT_BOT_WINDOW);
    return;
  }
  store.dispatch({ type: "open", panel: botPanelId(botId) });
}

/** 置顶开关：走 pin mode `topmost` / `window`（由 DockPinButton 也在做同一件事）。 */
export function setBotWindowTopmost(store: DockStore, botId: string, topmost: boolean): void {
  const group = botWindowGroup(store.getSnapshot(), botId);
  if (!group) return;
  store.setPin(group.id, topmost ? "topmost" : "window");
}

/** 关闭窗口：`bot-close` 会把面板从所有布局与 pin 中移除（Bot 窗口没有「隐藏的返回地址」）。 */
export function closeBotWindow(store: DockStore, botId: string): void {
  const panel = botPanelId(botId);
  const snapshot = store.getSnapshot();
  if (!snapshot.layout.floats.some(group => group.panels.includes(panel)) && snapshot.layout.hidden[panel] === undefined) return;
  store.dispatch({ type: "bot-close", panels: [panel] });
}

/** 当前文档的 DockEngine + 快照；在 DockProvider 之外渲染（测试、嵌入）时为 null。 */
export function useBotDock() {
  return useOptionalDock();
}