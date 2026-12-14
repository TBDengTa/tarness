import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Badge, Button, EmptyState, Field } from "./index";

afterEach(cleanup);

const source = (file: string): string => readFileSync(resolve(import.meta.dirname, file), "utf8");

describe("Button", () => {
  it("is a plain button by default, so a form cannot submit by accident", () => {
    render(<Button>Save</Button>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button.getAttribute("type")).toBe("button");
    expect(button.className).toBe("btn");
  });

  it.each([
    ["default", "btn"],
    ["primary", "btn primary"],
    ["outline", "btn outline"],
    ["danger", "btn danger"],
    ["danger-solid", "btn danger solid"],
  ] as const)("maps the %s variant onto the classes that already exist", (variant, expected) => {
    render(<Button variant={variant}>Go</Button>);
    expect(screen.getByRole("button", { name: "Go" }).className).toBe(expected);
  });

  it.each([
    ["small", "btn small"],
    ["medium", "btn"],
    ["large", "btn lg"],
  ] as const)("maps the %s size onto the existing height class", (size, expected) => {
    render(<Button size={size}>Go</Button>);
    expect(screen.getByRole("button", { name: "Go" }).className).toBe(expected);
  });

  it("keeps a caller's own classes and props", () => {
    const onClick = vi.fn();
    render(<Button className="mine" data-testid="b" onClick={onClick}>Go</Button>);
    const button = screen.getByTestId("b");
    expect(button.className).toBe("btn mine");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("cannot be pressed twice while loading, and says why", () => {
    const onClick = vi.fn();
    render(<Button loading onClick={onClick}>Saving</Button>);
    const button = screen.getByRole("button", { name: "Saving" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not claim to be busy when it is not", () => {
    render(<Button>Go</Button>);
    const button = screen.getByRole("button", { name: "Go" });
    expect(button.getAttribute("aria-busy")).toBeNull();
    expect(button.hasAttribute("disabled")).toBe(false);
  });
});

describe("Field", () => {
  it("points the label at the control it wraps", () => {
    render(
      <Field label="Branch name">
        {(control) => <input className="input" {...control} />}
      </Field>,
    );
    const label = screen.getByText("Branch name");
    const input = screen.getByRole("textbox");
    expect(label.getAttribute("for")).toBe(input.id);
    expect(input.id).not.toBe("");
  });

  it("names the hint, then the error, and only while they are on screen", () => {
    const { rerender } = render(
      <Field label="Name" hint="Lowercase only">
        {(control) => <input {...control} />}
      </Field>,
    );
    const hinted = screen.getByRole("textbox");
    expect(hinted.getAttribute("aria-invalid")).toBeNull();
    expect(document.getElementById(hinted.getAttribute("aria-describedby")!)?.textContent).toBe("Lowercase only");

    rerender(
      <Field label="Name" hint="Lowercase only" error="Already taken">
        {(control) => <input {...control} />}
      </Field>,
    );
    const failed = screen.getByRole("textbox");
    expect(failed.getAttribute("aria-invalid")).toBe("true");
    const described = failed.getAttribute("aria-describedby")!.split(" ");
    expect(described.map(id => document.getElementById(id)?.textContent)).toEqual(["Lowercase only", "Already taken"]);
    expect(screen.getByRole("alert").textContent).toBe("Already taken");
  });

  it("keeps two fields apart without being told an id", () => {
    render(
      <div>
        <Field label="First">{(control) => <input {...control} />}</Field>
        <Field label="Second">{(control) => <input {...control} />}</Field>
      </div>,
    );
    const [first, second] = screen.getAllByRole("textbox");
    expect(first!.id).not.toBe(second!.id);
    expect(screen.getByText("First").getAttribute("for")).toBe(first!.id);
    expect(screen.getByText("Second").getAttribute("for")).toBe(second!.id);
  });

  it("uses the id it is given, so a caller can keep one across renders", () => {
    render(
      <Field label="Token" id="provider-token">
        {(control) => <input {...control} />}
      </Field>,
    );
    expect(screen.getByRole("textbox").id).toBe("provider-token");
    expect(screen.getByText("Token").getAttribute("for")).toBe("provider-token");
  });

  it("passes no description attributes when there is nothing to describe", () => {
    render(
      <Field label="Name">
        {(control) => <input {...control} />}
      </Field>,
    );
    const input = screen.getByRole("textbox");
    expect(input.getAttribute("aria-describedby")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });
});

describe("Badge", () => {
  it("is neutral unless told otherwise", () => {
    render(<Badge>draft</Badge>);
    const badge = screen.getByText("draft");
    expect(badge.className).toBe("tarness-badge");
    expect(badge.getAttribute("data-tone")).toBe("neutral");
    expect(badge.hasAttribute("title")).toBe(false);
  });

  it("carries the tone and an optional full text", () => {
    render(<Badge tone="danger" title="Merge conflict">conflict</Badge>);
    const badge = screen.getByText("conflict");
    expect(badge.getAttribute("data-tone")).toBe("danger");
    expect(badge.getAttribute("title")).toBe("Merge conflict");
  });
});

describe("EmptyState", () => {
  it("shows the title, the way out, and the action", () => {
    render(<EmptyState title="No worktrees yet" hint="Create one from a branch" action={<Button>Create</Button>} />);
    expect(screen.getByText("No worktrees yet")).toBeTruthy();
    expect(screen.getByText("Create one from a branch")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
    expect(document.querySelector(".empty")).toBeTruthy();
  });

  it("hides a decorative icon from assistive tech and omits absent parts", () => {
    render(<EmptyState title="Nothing here" icon={<span>◍</span>} />);
    // The wrapper hides the glyph; the node handed in keeps whatever it already had.
    expect(screen.getByText("◍").closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the atom layer stays inside the token layer", () => {
  it("states no colour literal of its own", () => {
    const css = source("../styles/components.css");
    const block = css.slice(css.indexOf(".tarness-badge"));
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
    expect(block).not.toMatch(/\brgba?\(/u);
  });

  it("only names tokens the palette declares", () => {
    const tokens = source("../styles/tokens.css");
    const css = source("../styles/components.css");
    const block = css.slice(css.indexOf(".tarness-badge"));
    const used = [...new Set([...block.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/gu)].map(match => match[1]!))];
    expect(used.length).toBeGreaterThan(4);
    expect(used.filter(token => !new RegExp(`${token}\\s*:`, "u").test(tokens))).toEqual([]);
  });
});