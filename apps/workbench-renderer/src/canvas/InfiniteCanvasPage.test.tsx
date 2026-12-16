import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CanvasAttachPayload, CanvasWindowStatus } from "../../../workbench/src/canvas-service-shared";
import { setCanvasIntent, takeCanvasIntent } from "../pageIntents";
import InfiniteCanvasPage from "./InfiniteCanvasPage";

const runningStatus: CanvasWindowStatus = {
  state: "running",
  ready: true,
  attached: true,
  visible: true,
  modelSync: {
    state: "synced",
    providerCount: 2,
    modelCount: 5,
    skipped: ["Disabled：渠道已停用"],
    syncedAt: 123,
  },
};

function rect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function createApi(overrides: Partial<CanvasWindowStatus> = {}) {
  const status: CanvasWindowStatus = { ...runningStatus, ...overrides };
  return {
    status: vi.fn(async () => status),
    attach: vi.fn(async (_payload: CanvasAttachPayload) => status),
    setBounds: vi.fn(async (_bounds: CanvasAttachPayload["bounds"]) => undefined),
    setVisible: vi.fn(async () => undefined),
    navigate: vi.fn(async () => status),
    reload: vi.fn(async () => status),
    refreshModels: vi.fn(async () => status),
    setTheme: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  takeCanvasIntent();
  document.documentElement.setAttribute("data-theme", "light");
  document.documentElement.style.setProperty("--bg", "#fbfbfc");
  document.documentElement.style.setProperty("--surface", "#ffffff");
  document.documentElement.style.setProperty("--accent", "#6e56cf");
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
    return setTimeout(() => callback(performance.now()), 0);
  }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn((id: ReturnType<typeof setTimeout>) => {
    clearTimeout(id);
  }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("canvas-host-stage")) return rect(0, 46, 800, 600);
    if (this.getAttribute("role") === "menu") return rect(0, 50, 240, 180);
    return rect(0, 0, 0, 0);
  });
});

afterEach(() => {
  cleanup();
  delete (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas;
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("InfiniteCanvasPage", () => {
  it("attaches the embedded canvas with stage bounds and pushes theme tokens", async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api;
    const openModels = vi.fn();
    render(<InfiniteCanvasPage onOpenModelConfig={openModels} />);

    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1));
    const payload = api.attach.mock.calls[0]![0];
    expect(payload.bounds).toEqual({ x: 0, y: 46, width: 800, height: 600 });
    expect(payload.mode).toBeUndefined();
    expect(payload.theme?.theme).toBe("light");
    expect(payload.theme?.tokens.bg).toBe("#fbfbfc");
    expect(payload.theme?.tokens.accent).toBe("#6e56cf");

    expect(await screen.findByText("无限画布")).toBeTruthy();
    expect(screen.getByText("Tarness")).toBeTruthy();
    expect(await screen.findByText("模型已同步 · 2 渠道 / 5 模型")).toBeTruthy();
    expect(screen.getByRole("button", { name: /模型已同步/ }).getAttribute("title")).toContain("Disabled：渠道已停用");

    fireEvent.click(screen.getByRole("button", { name: /新建画布/ }));
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith("new"));
    fireEvent.click(screen.getByRole("button", { name: "选择已有" }));
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith("choose"));
    fireEvent.click(screen.getByRole("button", { name: "最近编辑" }));
    await waitFor(() => expect(api.navigate).toHaveBeenLastCalledWith("recent"));
    fireEvent.click(screen.getByRole("button", { name: "重新载入画布" }));
    await waitFor(() => expect(api.reload).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /模型已同步/ }));
    await waitFor(() => expect(api.refreshModels).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /模型配置/ }));
    expect(openModels).toHaveBeenCalledTimes(1);

    act(() => {
      document.documentElement.setAttribute("data-theme", "dark");
      document.documentElement.style.setProperty("--bg", "#121519");
    });
    await waitFor(() => expect(api.setTheme).toHaveBeenLastCalledWith(expect.objectContaining({
      theme: "dark",
      tokens: expect.objectContaining({ bg: "#121519" }),
    })));
  });

  it("honors the new-project intent and menu commands while already mounted", async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api;
    setCanvasIntent({ newProject: true });
    render(<InfiniteCanvasPage />);
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1));
    expect(api.attach.mock.calls[0]![0]).toMatchObject({ mode: "new" });
    await waitFor(() => expect(api.setVisible).toHaveBeenLastCalledWith(true));

    act(() => setCanvasIntent({ newProject: true }));
    await waitFor(() => expect(api.navigate).toHaveBeenCalledWith("new"));
  });

  it("hides the embedded view while menus overlap the stage and restores it afterwards", async () => {
    const api = createApi();
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api;
    render(<InfiniteCanvasPage />);
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.setVisible).toHaveBeenLastCalledWith(true));

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.style.opacity = "0";
    menu.style.animationName = "omp-pop-in";
    document.body.appendChild(menu);
    await waitFor(() => expect(api.setVisible).toHaveBeenLastCalledWith(false));

    menu.remove();
    await waitFor(() => expect(api.setVisible).toHaveBeenLastCalledWith(true));
  });

  it("hides the view on unmount and shows start failures", async () => {
    const api = createApi({ state: "failed", ready: false, error: "端口被占用" });
    (globalThis as { ompStudioCanvas?: unknown }).ompStudioCanvas = api;
    const { unmount } = render(<InfiniteCanvasPage />);
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(1));
    expect((await screen.findByRole("alert")).textContent).toContain("端口被占用");
    unmount();
    expect(api.setVisible).toHaveBeenLastCalledWith(false);
  });

  it("explains when running outside the Tarness desktop shell", () => {
    render(<InfiniteCanvasPage />);
    expect(screen.getByText("无限画布需要 Tarness 桌面端")).toBeTruthy();
    expect((screen.getByRole("button", { name: /新建画布/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});