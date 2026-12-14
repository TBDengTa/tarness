import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Button, EmptyState, PanelFrame } from "./index";

afterEach(cleanup);

const source = (file: string): string => readFileSync(resolve(import.meta.dirname, file), "utf8");

describe("PanelFrame", () => {
  it("names its region after the title, so it cannot drift from what is drawn", () => {
    render(<PanelFrame title="Linear"><div>rows</div></PanelFrame>);
    const region = screen.getByRole("region", { name: "Linear" });
    expect(within(region).getByText("rows")).toBeTruthy();
    const heading = within(region).getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe("Linear");
    expect(heading.id).toBe(region.getAttribute("aria-labelledby"));
  });

  it("renders the slots it is given and nothing for the ones it is not", () => {
    const { rerender } = render(<PanelFrame title="Bots"><div>rows</div></PanelFrame>);
    expect(document.querySelector(".tarness-panel-subtitle")).toBeNull();
    expect(document.querySelector(".tarness-panel-actions")).toBeNull();
    expect(document.querySelector(".tarness-panel-toolbar")).toBeNull();

    rerender(
      <PanelFrame
        title="Bots"
        subtitle="3 enabled"
        actions={<Button size="small">New bot</Button>}
        toolbar={<input aria-label="Filter bots" />}
      >
        <div>rows</div>
      </PanelFrame>,
    );
    expect(screen.getByText("3 enabled")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New bot" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Filter bots" })).toBeTruthy();
  });

  it("replaces the body with the empty state instead of stacking both", () => {
    const { rerender } = render(
      <PanelFrame title="Review" empty={<EmptyState title="No review yet" />}>
        <div>rows</div>
      </PanelFrame>,
    );
    expect(screen.getByText("No review yet")).toBeTruthy();
    expect(screen.queryByText("rows")).toBeNull();

    rerender(<PanelFrame title="Review"><div>rows</div></PanelFrame>);
    expect(screen.getByText("rows")).toBeTruthy();
    expect(screen.queryByText("No review yet")).toBeNull();
  });

  it("keeps the header when the empty state is shown", () => {
    render(<PanelFrame title="Design" subtitle="element picker" empty={<EmptyState title="Nothing picked" />} />);
    const region = screen.getByRole("region", { name: "Design" });
    expect(within(region).getByText("element picker")).toBeTruthy();
    expect(within(region).getByText("Nothing picked")).toBeTruthy();
  });

  it("gives two frames on one page different heading ids", () => {
    render(
      <>
        <PanelFrame title="One"><div /></PanelFrame>
        <PanelFrame title="Two"><div /></PanelFrame>
      </>,
    );
    const ids = screen.getAllByRole("heading", { level: 2 }).map(heading => heading.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("the panel frame stays inside the token layer", () => {
  it("uses only tokens the palette declares", () => {
    const tokens = source("../styles/tokens.css");
    const css = source("../styles/components.css");
    const block = css.slice(css.indexOf(".tarness-panel {"));
    const used = [...new Set([...block.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/gu)].map(match => match[1]!))];
    expect(used.length).toBeGreaterThan(6);
    expect(used.filter(token => !new RegExp(`${token}\\s*:`, "u").test(tokens))).toEqual([]);
  });

  it("states no colour literal", () => {
    const css = source("../styles/components.css");
    const block = css.slice(css.indexOf(".tarness-panel {"));
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
    expect(block).not.toMatch(/\brgba?\(/u);
  });
});
