import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { Dialog, EmptyState, Split, Table, Toast } from "./index";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Dialog", () => {
  it("renders in a portal, closes on backdrop/Escape, and exposes title/description/footer", () => {
    const onClose = vi.fn();
    render(<Dialog title="Remove worktree" description="This deletes the directory" footer={<button>Confirm</button>} onClose={onClose}><p>Body</p></Dialog>);
    const dialog = screen.getByRole("dialog", { name: "Remove worktree" });
    expect(dialog.textContent).toContain("This deletes the directory");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(document.querySelector(".modal-backdrop") as Element);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
  it("renders nothing when closed", () => {
    render(<Dialog open={false} title="Hidden" />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Toast", () => {
  it("renders message, variant class, sticky spinner and runs the action", () => {
    const onClick = vi.fn();
    const done = vi.fn();
    render(<Toast message="Saved" sticky variant="capsule" action={{ label: "Undo", onClick }} onAction={done} />);
    const text = screen.getByText("Saved");
    expect(text.parentElement?.className).toContain("is-capsule");
    expect(text.parentElement?.querySelector(".spinner")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
  });
});

describe("Table", () => {
  it("renders headers, aligned cells and rows, or the empty slot", () => {
    const columns = [
      { key: "name", header: "Name", render: (row: { name: string; n: number }) => row.name },
      { key: "n", header: "Runs", align: "end" as const, render: (row: { name: string; n: number }) => String(row.n) },
    ];
    const { rerender } = render(<Table ariaLabel="Bots" columns={columns} rows={[{ name: "triage", n: 2 }]} rowKey={(row) => row.name} />);
    expect(screen.getByRole("table", { name: "Bots" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Runs" }).getAttribute("data-align")).toBe("end");
    expect(screen.getByText("2").getAttribute("data-align")).toBe("end");
    rerender(<Table columns={columns} rows={[]} rowKey={(row) => row.name} empty={<EmptyState title="No bots" />} />);
    expect(screen.getByText("No bots")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("Split", () => {
  it("resizes from the keyboard and keeps the separator attributes", () => {
    function Harness() {
      const [count, setCount] = useState(0);
      return <Split first={<button onClick={() => setCount((v) => v + 1)}>First {count}</button>} second={<span>Second</span>} initial={50} min={20} max={80} />;
    }
    render(<Harness />);
    const sep = screen.getByRole("separator", { name: "Resize panes" });
    expect(sep.getAttribute("aria-valuenow")).toBe("50");
    fireEvent.keyDown(sep, { key: "ArrowRight" });
    expect(sep.getAttribute("aria-valuenow")).toBe("52");
    fireEvent.keyDown(sep, { key: "ArrowLeft", shiftKey: true });
    expect(sep.getAttribute("aria-valuenow")).toBe("42");
    fireEvent.click(screen.getByRole("button", { name: /First/ }));
    expect(screen.getByText("First 1")).toBeTruthy();
  });
});
