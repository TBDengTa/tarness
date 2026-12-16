import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PromptDialog, type PromptRequest } from "./PromptDialog";

afterEach(cleanup);

const baseRequest = (overrides: Partial<PromptRequest> = {}): PromptRequest => ({
  title: "New branch",
  fields: [{ name: "name", label: "Branch name", initialValue: "feature/", required: true }],
  confirmLabel: "Create",
  cancelLabel: "Cancel",
  requiredMessage: "Required",
  ...overrides,
});

describe("PromptDialog", () => {
  it("opens as a labelled modal and collects trimmed field values", () => {
    const onSubmit = vi.fn();
    render(
      <PromptDialog
        request={baseRequest({
          description: "Names the branch to create.",
          fields: [
            { name: "name", label: "Branch name", initialValue: "feature/", required: true },
            { name: "note", label: "Note", multiline: true },
          ],
        })}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole("dialog", { name: "New branch" })).toBeTruthy();
    expect(screen.getByText("Names the branch to create.")).toBeTruthy();
    const name = screen.getByLabelText("Branch name") as HTMLInputElement;
    expect(name.value).toBe("feature/");
    fireEvent.change(name, { target: { value: "  feature/login  " } });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "  keep me  " } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(onSubmit).toHaveBeenCalledWith({ name: "feature/login", note: "keep me" });
  });

  it("blocks submission on empty required fields and custom validation, clearing the error on edit", () => {
    const onSubmit = vi.fn();
    render(
      <PromptDialog
        request={baseRequest({
          fields: [
            { name: "name", label: "Branch name", initialValue: "  ", required: true },
            { name: "pr", label: "PR number", validate: (value) => (/^\d+$/u.test(value) ? undefined : "Digits only") },
          ],
        })}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("PR number"), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Required")).toBeTruthy();
    expect(screen.getByText("Digits only")).toBeTruthy();
    expect(screen.getByLabelText("Branch name").getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(screen.getByLabelText("Branch name"), { target: { value: "feature/login" } });
    fireEvent.change(screen.getByLabelText("PR number"), { target: { value: "42" } });
    expect(screen.queryByText("Required")).toBeNull();
    expect(screen.queryByText("Digits only")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(onSubmit).toHaveBeenCalledWith({ name: "feature/login", pr: "42" });
  });

  it("cancels from the cancel button, Escape, and a backdrop click", () => {
    const onCancel = vi.fn();
    const { container } = render(
      <PromptDialog request={baseRequest()} onSubmit={vi.fn()} onCancel={onCancel} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(screen.getByLabelText("Branch name"), { key: "Escape" });
    const backdrop = container.ownerDocument.querySelector(".prompt-backdrop");
    expect(backdrop).not.toBeNull();
    if (backdrop !== null) fireEvent.mouseDown(backdrop);
    expect(onCancel).toHaveBeenCalledTimes(3);
  });

  it("marks destructive requests with the danger button variant", () => {
    render(
      <PromptDialog request={baseRequest({ danger: true, confirmLabel: "Delete" })} onSubmit={vi.fn()} onCancel={vi.fn()} />,
    );
    const button = screen.getByRole("button", { name: "Delete" });
    expect(button.className).toBe("btn danger solid");
  });
});
