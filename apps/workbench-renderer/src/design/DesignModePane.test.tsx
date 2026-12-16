import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesignModePane, boundsOf } from "./DesignModePane";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

describe("DesignModePane", () => {
  it("converts element rectangles to bounds", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue(rect(12.4, 20.6, 300.2, 180.8));
    expect(boundsOf(el)).toEqual({ x: 12, y: 21, width: 300, height: 181 });
    el.remove();
  });

  it("opens an embedded page, picks an element and inserts the prompt", async () => {
    const api = {
      open: vi.fn().mockResolvedValue({ sessionId: "s1" }),
      setBounds: vi.fn().mockResolvedValue(undefined),
      pick: vi.fn().mockResolvedValue({
        cancelled: false,
        prompt: "Design element — Card\nSelector: div#card\nScreenshot: design-a.png (480 × 240)",
        screenshot: { name: "design-a.png", width: 480, height: 240, dataUrl: "data:image/png;base64,AA==" },
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal("ompStudioDesignMode", api);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect(10, 80, 640, 360));
    const onInsert = vi.fn();
    const { unmount } = render(<DesignModePane zh onInsert={onInsert} />);
    fireEvent.change(screen.getByLabelText("设计模式网址"), { target: { value: "http://localhost:8000/demo" } });
    fireEvent.click(screen.getByText("打开页面"));
    await waitFor(() => expect(api.open).toHaveBeenCalledWith({ url: "http://localhost:8000/demo", bounds: { x: 10, y: 80, width: 640, height: 360 } }));
    expect(await screen.findByLabelText("内嵌页面")).toBeTruthy();
    fireEvent.click(screen.getByText("拾取元素"));
    await waitFor(() => expect(onInsert).toHaveBeenCalledWith(expect.stringContaining("Selector: div#card")));
    expect(api.pick).toHaveBeenCalledWith("s1");
    expect((await screen.findByRole("img", { name: "design-a.png" })).getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(screen.getByText(/已将 HTML \/ CSS \/ 截图引用送入输入框/)).toBeTruthy();
    unmount();
    expect(api.close).toHaveBeenCalledWith("s1");
  });

  it("reports pick errors and says when the desktop API is missing", async () => {
    const api = {
      open: vi.fn().mockResolvedValue({ sessionId: "s1" }),
      setBounds: vi.fn().mockResolvedValue(undefined),
      pick: vi.fn().mockRejectedValue(new Error("capture failed")),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal("ompStudioDesignMode", api);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect(0, 0, 500, 300));
    render(<DesignModePane zh onInsert={vi.fn()} />);
    fireEvent.click(screen.getByText("打开页面"));
    await waitFor(() => expect(api.open).toHaveBeenCalled());
    fireEvent.click(screen.getByText("拾取元素"));
    expect((await screen.findByRole("alert")).textContent).toContain("capture failed");
    cleanup();
    vi.stubGlobal("ompStudioDesignMode", undefined);
    render(<DesignModePane zh onInsert={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toContain("Electron");
  });
});
