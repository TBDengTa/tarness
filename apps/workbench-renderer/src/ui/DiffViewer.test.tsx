import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { annotate, parseUnifiedDiff, type Annotation } from "@tarness/review";
import { DiffViewer, addressOf } from "./DiffViewer";

const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,3 @@",
  " const a = 1",
  "-const b = 2",
  "+const b = 3",
  " const c = 4",
  "",
].join("\n");

function report() {
  return parseUnifiedDiff(PATCH);
}

function note(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: "a1",
    path: "src/app.ts",
    side: "new",
    line: 2,
    body: "why 3?",
    createdAt: "2026-12-14T00:00:00.000Z",
    ...overrides,
  };
}

describe("addressOf", () => {
  it("sends a deletion to the pre-image side", () => {
    const line = report().files[0]!.hunks[0]!.lines[1]!;
    expect(line.kind).toBe("del");
    expect(addressOf("src/app.ts", line)).toEqual({ path: "src/app.ts", side: "old", line: 2 });
  });

  it("sends an addition and a context line to the post-image side", () => {
    const lines = report().files[0]!.hunks[0]!.lines;
    expect(addressOf("src/app.ts", lines[2]!)!.side).toBe("new");
    expect(addressOf("src/app.ts", lines[3]!)).toEqual({ path: "src/app.ts", side: "new", line: 3 });
  });

  it("never produces a context address the model would refuse", () => {
    const lines = report().files[0]!.hunks[0]!.lines;
    const context = lines[0]!;
    const address = addressOf("src/app.ts", context);
    expect(address).not.toBeNull();
    expect(() => annotate(report(), [], {
      ...address!,
      body: "x",
      createdAt: "2026-12-14T00:00:00.000Z",
    })).not.toThrow();
  });
});

describe("DiffViewer", () => {
  it("names each file region by its path and states the size of the change", () => {
    render(<DiffViewer report={report()} />);
    const region = screen.getByRole("region", { name: "src/app.ts" });
    expect(within(region).getByText("+1 −1")).toBeTruthy();
    expect(within(region).getByText("modified")).toBeTruthy();
  });

  it("draws the hunk header verbatim and the bodies without their markers", () => {
    const { container } = render(<DiffViewer report={report()} />);
    expect(container.textContent).toContain("@@ -1,3 +1,3 @@");
    const texts = [...container.querySelectorAll(".tarness-diff-text")].map(node => node.textContent);
    expect(texts).toEqual(["const a = 1", "const b = 2", "const b = 3", "const c = 4"]);
  });

  it("keeps the two gutters and the kind on every row", () => {
    const { container } = render(<DiffViewer report={report()} />);
    const rows = [...container.querySelectorAll(".tarness-diff-line")];
    expect(rows.map(row => row.getAttribute("data-kind"))).toEqual(["context", "del", "add", "context"]);
    const gutters = [...rows[1]!.querySelectorAll(".tarness-diff-gutter")].map(node => node.textContent);
    expect(gutters).toEqual(["2", ""]);
  });

  it("offers no annotate affordance when the caller cannot take one", () => {
    const { container } = render(<DiffViewer report={report()} />);
    expect(container.querySelectorAll(".tarness-diff-annotate").length).toBe(0);
    expect(screen.queryAllByRole("button").length).toBe(0);
  });

  it("points each annotate affordance at the address the row actually has", () => {
    const onAnnotate = vi.fn();
    render(<DiffViewer report={report()} onAnnotate={onAnnotate} />);
    fireEvent.click(screen.getByRole("button", { name: "Annotate src/app.ts old line 2" }));
    expect(onAnnotate).toHaveBeenCalledWith({ path: "src/app.ts", side: "old", line: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Annotate src/app.ts new line 3" }));
    expect(onAnnotate).toHaveBeenLastCalledWith({ path: "src/app.ts", side: "new", line: 3 });
    expect(screen.queryByRole("button", { name: /old line 3/u })).toBeNull();
  });

  it("draws a note under its own line, not at the end of the file", () => {
    const { container } = render(<DiffViewer report={report()} annotations={[note()]} />);
    const rows = [...container.querySelectorAll(".tarness-diff-row")];
    const carrier = rows.find(row => row.querySelector(".tarness-diff-annotation") !== null);
    expect(carrier).toBe(rows[2]);
    expect(carrier!.querySelector(".tarness-diff-line")!.getAttribute("data-kind")).toBe("add");
    expect(within(carrier as HTMLElement).getByText("new:2")).toBeTruthy();
    expect(container.querySelectorAll(".tarness-diff-orphans").length).toBe(0);
  });

  it("counts a note whose line left the patch instead of moving it", () => {
    const { container } = render(
      <DiffViewer report={report()} annotations={[note({ id: "a9", line: 99 })]} />,
    );
    expect(container.querySelectorAll(".tarness-diff-annotation").length).toBe(0);
    expect(container.querySelector(".tarness-diff-orphans")?.textContent).toContain("1 note no longer");
  });

  it("falls back to the empty state only when the patch has no files", () => {
    const { container } = render(<DiffViewer report={parseUnifiedDiff("")} />);
    expect(container.querySelector(".tarness-diff")).toBeNull();
    expect(screen.getByText("No changes")).toBeTruthy();
  });

});