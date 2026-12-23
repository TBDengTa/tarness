import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { WindowTabStrip, dragOutNativeRect, type WindowTab } from "./Tabs";

// jsdom 没有 PointerEvent；补一个继承 MouseEvent 的最小实现，保留 clientX/button/pointerId。
if (typeof window.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    pointerId: number;
    pointerType: string;
    isPrimary: boolean;
    constructor(type: string, init: MouseEventInit & { pointerId?: number; pointerType?: string; isPrimary?: boolean } = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "mouse";
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}

afterEach(() => {
  cleanup();
  document.body.classList.remove("cw-tab-dragging");
  vi.restoreAllMocks();
});

function makeTabs() {
  const focusCanvas = vi.fn();
  const focusChat = vi.fn();
  const tabs: WindowTab[] = [
    { key: "canvas:window", tint: "orange", minimized: false, title: "无限画布", mark: null, extra: null, label: "无限画布", closeLabel: "关闭", closeTip: "关闭", focus: focusCanvas, close: vi.fn() },
    { key: "conversation:c-1", tint: "blue", minimized: false, title: "新对话", mark: null, extra: null, label: "新对话", closeLabel: "关闭", closeTip: "关闭", focus: focusChat, close: vi.fn() },
  ];
  return { tabs, focusCanvas, focusChat };
}

function strip(tabs: WindowTab[], onDragOut: (tab: WindowTab, point: { x: number; y: number }) => void) {
  return render(
    <I18nProvider forcedLanguage="zh">
      <WindowTabStrip
        tabs={tabs}
        activeKey="canvas:window"
        focusableKey="canvas:window"
        label="窗口标签"
        addSlot={() => {}}
        onDragOut={onDragOut}
      />
    </I18nProvider>,
  );
}

describe("WindowTabStrip drag-out to a native window", () => {
  it("does not drag out on a plain click or a small in-window move", () => {
    const onDragOut = vi.fn();
    const { tabs, focusCanvas } = makeTabs();
    strip(tabs, onDragOut);
    const label = screen.getByRole("tab", { name: /无限画布/ });

    fireEvent.pointerDown(label, { pointerId: 1, button: 0, buttons: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.click(label);
    expect(onDragOut).not.toHaveBeenCalled();
    expect(focusCanvas).toHaveBeenCalledTimes(1);

    // Moved past threshold but still inside the window client area: no drag-out.
    fireEvent.pointerDown(label, { pointerId: 2, button: 0, buttons: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 2, buttons: 1, clientX: 300, clientY: 120 });
    fireEvent.pointerUp(window, { pointerId: 2, button: 0, clientX: 300, clientY: 120 });
    expect(onDragOut).not.toHaveBeenCalled();
  });

  it("drags out when the pointer leaves the window client area, and swallows the trailing click", () => {
    const onDragOut = vi.fn();
    const { tabs, focusCanvas } = makeTabs();
    strip(tabs, onDragOut);
    const label = screen.getByRole("tab", { name: /无限画布/ });

    fireEvent.pointerDown(label, { pointerId: 3, button: 0, buttons: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 3, buttons: 1, clientX: window.innerWidth + 80, clientY: 140 });
    expect(document.body.classList.contains("cw-tab-dragging")).toBe(true);
    expect(label.getAttribute("data-drag-out")).toBe("1");
    fireEvent.pointerUp(window, { pointerId: 3, button: 0, clientX: window.innerWidth + 80, clientY: 140 });

    expect(onDragOut).toHaveBeenCalledTimes(1);
    expect(onDragOut.mock.calls[0]![0].key).toBe("canvas:window");
    expect(onDragOut.mock.calls[0]![1]).toMatchObject({ x: window.innerWidth + 80, y: 140 });
    expect(document.body.classList.contains("cw-tab-dragging")).toBe(false);

    // The synthetic click right after pointerup must not re-focus the tab.
    fireEvent.click(label);
    expect(focusCanvas).not.toHaveBeenCalled();
  });

  it("cancels the drag on Escape without dragging out", () => {
    const onDragOut = vi.fn();
    const { tabs } = makeTabs();
    strip(tabs, onDragOut);
    const label = screen.getByRole("tab", { name: /新对话/ });

    fireEvent.pointerDown(label, { pointerId: 4, button: 0, buttons: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 4, buttons: 1, clientX: window.innerWidth + 40, clientY: 100 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { pointerId: 4, button: 0, clientX: window.innerWidth + 40, clientY: 100 });
    expect(onDragOut).not.toHaveBeenCalled();
    expect(document.body.classList.contains("cw-tab-dragging")).toBe(false);
  });

  it("clamps the drop rect inside the available screen", () => {
    const availW = window.screen.availWidth || window.innerWidth;
    const availH = window.screen.availHeight || window.innerHeight;
    const rect = dragOutNativeRect({ x: 100_000, y: 100_000 }, { width: 840, height: 720 });
    expect(rect.x + rect.width).toBeLessThanOrEqual(availW);
    expect(rect.y + rect.height).toBeLessThanOrEqual(availH);
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
  });
});