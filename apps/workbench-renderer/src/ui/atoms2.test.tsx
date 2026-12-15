import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IconButton } from "./IconButton";
import { Tabs } from "./Tabs";
import { Toggle } from "./Toggle";

afterEach(cleanup);

describe("IconButton", () => {
  it("names itself from the label and repeats it as the tooltip", () => {
    render(<IconButton label="Refresh changes" icon="plus" />);
    const button = screen.getByRole("button", { name: "Refresh changes" });
    expect(button.getAttribute("title")).toBe("Refresh changes");
    expect(button.getAttribute("type")).toBe("button");
  });

  it("does not fire when it is disabled", () => {
    const onClick = vi.fn();
    render(<IconButton label="Refresh" icon="plus" disabled onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("carries its variant and size as classes", () => {
    render(<IconButton label="Delete" icon="x" variant="danger" size="small" />);
    const button = screen.getByRole("button", { name: "Delete" });
    expect(button.className).toContain("tarness-icon-btn");
    expect(button.className).toContain("danger");
    expect(button.className).toContain("small");
  });
});

describe("Toggle", () => {
  function Harness({ start = false }: { start?: boolean }) {
    const [on, setOn] = useState(start);
    return <Toggle checked={on} onCheckedChange={setOn} label="Remote worktree" />;
  }

  it("is a switch whose state is the checked prop", () => {
    render(<Harness />);
    const toggle = screen.getByRole("switch", { name: "Remote worktree" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("toggles from the label as well, not just from the track", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Remote worktree"));
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  });

  it("stays put when disabled", () => {
    const onCheckedChange = vi.fn();
    render(<Toggle checked={false} onCheckedChange={onCheckedChange} label="Off" disabled />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});

describe("Tabs", () => {
  const tabs = [
    { id: "changes", label: "Changes", badge: 3 },
    { id: "history", label: "History" },
    { id: "review", label: "Review" },
  ];

  function Harness() {
    const [value, setValue] = useState("changes");
    return <Tabs tabs={tabs} value={value} onChange={setValue} label="Repository views" />;
  }

  it("marks exactly one tab selected and keeps the rest out of the tab order", () => {
    render(<Harness />);
    const selected = screen.getAllByRole("tab").filter(tab => tab.getAttribute("aria-selected") === "true");
    expect(selected.map(tab => tab.textContent)).toEqual(["Changes3"]);
    expect(screen.getByRole("tab", { name: /Changes/u }).getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("tab", { name: "History" }).getAttribute("tabindex")).toBe("-1");
  });

  it("moves the selection and the focus with the arrow keys, wrapping at both ends", () => {
    render(<Harness />);
    const strip = screen.getByRole("tablist", { name: "Repository views" });
    fireEvent.keyDown(strip, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "History" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "History" }));
    fireEvent.keyDown(strip, { key: "ArrowRight" });
    fireEvent.keyDown(strip, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: /Changes/u }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(strip, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Review" }).getAttribute("aria-selected")).toBe("true");
  });

  it("jumps to the ends with Home and End", () => {
    render(<Harness />);
    const strip = screen.getByRole("tablist");
    fireEvent.keyDown(strip, { key: "End" });
    expect(screen.getByRole("tab", { name: "Review" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(strip, { key: "Home" });
    expect(screen.getByRole("tab", { name: /Changes/u }).getAttribute("aria-selected")).toBe("true");
  });

  it("skips disabled tabs when moving", () => {
    function Disabled() {
      const [value, setValue] = useState("a");
      return (
        <Tabs
          tabs={[{ id: "a", label: "A" }, { id: "b", label: "B", disabled: true }, { id: "c", label: "C" }]}
          value={value}
          onChange={setValue}
          label="Views"
        />
      );
    }
    render(<Disabled />);
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "C" }).getAttribute("aria-selected")).toBe("true");
  });
});
