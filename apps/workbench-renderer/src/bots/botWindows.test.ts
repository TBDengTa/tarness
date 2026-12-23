import { afterEach, describe, expect, it } from "vitest";
import { DockStore } from "../dock/store";
import { normalizeLayout } from "../dock/model";
import { botPanelId, type DockScope } from "../dock/types";
import {
  botPanelBotId,
  botWindowEntries,
  botWindowGroup,
  botWindowPanels,
  closeBotWindow,
  openBotWindow,
  setBotWindowTopmost,
  toggleBotWindow,
} from "./botWindows";

const scope: DockScope = { target: "local", project: "one", session: "a" };

afterEach(() => window.dispatchEvent(new Event("pagehide")));

function setup() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => data.clear(),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  } satisfies Storage;
  const store = new DockStore(storage);
  store.switchScope(scope, false);
  return { store, storage };
}

describe("bot windows as OMP dock pins", () => {
  it("opens one window per bot as a dock instance panel pinned to a native window", () => {
    const { store } = setup();
    const panel = openBotWindow(store, "triage");
    expect(panel).toBe(botPanelId("triage"));
    expect(botPanelBotId(panel)).toBe("triage");
    const group = botWindowGroup(store.getSnapshot(), "triage");
    expect(group?.panels).toEqual(["bot:triage"]);
    expect(group?.pin?.mode).toBe("window");
    expect(botWindowPanels(store.getSnapshot())).toEqual(["bot:triage"]);
    expect(store.getSnapshot().layout.cards["bot:triage"]).toEqual({ collapsed: false, height: null });

    // Opening again focuses the existing window instead of adding a second one.
    toggleBotWindow(store, "triage");
    expect(botWindowEntries(store.getSnapshot()).map(entry => entry.botId)).toEqual(["triage"]);
    expect(store.getSnapshot().layout.floats.filter(item => item.panels.includes("bot:triage"))).toHaveLength(1);
    store.dispose();
  });

  it("switches pin mode between window and topmost", () => {
    const { store } = setup();
    openBotWindow(store, "triage");
    setBotWindowTopmost(store, "triage", true);
    expect(botWindowGroup(store.getSnapshot(), "triage")?.pin?.mode).toBe("topmost");
    setBotWindowTopmost(store, "triage", false);
    expect(botWindowGroup(store.getSnapshot(), "triage")?.pin?.mode).toBe("window");
    store.dispose();
  });

  it("closes the panel and its pin without leaving a hidden return address", () => {
    const { store } = setup();
    openBotWindow(store, "triage");
    openBotWindow(store, "reviewer");
    closeBotWindow(store, "triage");
    expect(botWindowPanels(store.getSnapshot())).toEqual(["bot:reviewer"]);
    expect(store.getSnapshot().layout.hidden["bot:triage"]).toBeUndefined();
    expect(store.getSnapshot().layout.floats.some(group => group.panels.includes("bot:triage"))).toBe(false);
    closeBotWindow(store, "reviewer");
    expect(botWindowPanels(store.getSnapshot())).toEqual([]);
    store.dispose();
  });

  it("persists bot windows through the omp.dock.v1 pins payload and restores them", () => {
    const { store, storage } = setup();
    openBotWindow(store, "triage");
    setBotWindowTopmost(store, "triage", true);
    store.flush();
    const saved = storage.getItem("omp.dock.v1");
    expect(saved).toContain("bot:triage");

    const restored = new DockStore(storage);
    restored.switchScope(scope, false);
    expect(botWindowPanels(restored.getSnapshot())).toEqual(["bot:triage"]);
    expect(botWindowGroup(restored.getSnapshot(), "triage")?.pin?.mode).toBe("topmost");
    restored.dispose();
    store.dispose();
  });

  it("keeps bot instance panels when a layout is normalized", () => {
    const layout = normalizeLayout({
      version: 1,
      floats: [{ id: "float-bot:triage", panels: ["bot:triage"], active: "bot:triage", rect: { x: 40, y: 30, width: 480, height: 640 } }],
    });
    expect(layout.floats[0]?.panels).toEqual(["bot:triage"]);
    expect(layout.cards["bot:triage"]).toEqual({ collapsed: false, height: null });
    // Opening a bot never seeds a hidden return address for it.
    expect(layout.hidden["bot:triage"]).toBeUndefined();
  });
});