import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioClient } from "@tarness/client-contract";
import { DiffReviewPatch } from "./DiffReviewPatch";

afterEach(cleanup);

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

type Handler = (name: string, input: unknown) => { result?: unknown; error?: { code: string; message: string } };

function mockClient(handler: Handler) {
  const commands: Record<string, unknown> = {};
  const command = vi.fn(async (name: string, input: unknown) => {
    const requestId = `r-${command.mock.calls.length}`;
    const outcome = handler(name, input);
    commands[requestId] = outcome.error === undefined
      ? { status: "completed", result: outcome.result }
      : { status: "failed", error: outcome.error };
    return { requestId, commandName: name, status: "accepted" };
  });
  return {
    client: { command, getState: () => ({ commands }) } as unknown as StudioClient,
    command,
  };
}

const ANNOTATE_RESULT = {
  annotation: { id: "review-1", path: "src/app.ts", side: "new", line: 2, body: "explain 3", createdAt: "2026-12-16T00:00:00.000Z" },
  source: { id: "diff:abc", kind: "diff", label: "src/app.ts", text: PATCH, version: `sha256:${"a".repeat(64)}`, path: "src/app.ts" },
  note: { id: "review-1", sourceId: "diff:abc", note: "explain 3", selection: { start: PATCH.indexOf("+const b = 3"), end: PATCH.indexOf("+const b = 3") + "+const b = 3".length } },
};

describe("DiffReviewPatch", () => {
  it("annotates a line through review.annotate and prepares the prompt through annotations.prepare", async () => {
    const { client, command } = mockClient((name) => {
      if (name === "review.annotate") return { result: ANNOTATE_RESULT };
      if (name === "annotations.prepare") return { result: { snapshot: {}, result: { prompt: "Review this diff:\n+const b = 3", staleSources: [] } } };
      return { error: { code: "UNKNOWN", message: `unexpected ${name}` } };
    });
    const insert = vi.fn();
    const notice = vi.fn();
    render(<DiffReviewPatch client={client} patch={PATCH} path="src/app.ts" zh={false} onInsert={insert} onNotice={notice} />);

    fireEvent.click(screen.getByRole("button", { name: "Annotate src/app.ts new line 2" }));
    expect(screen.getByRole("dialog", { name: "Annotate src/app.ts line 2" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "  explain 3  " } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));

    await vi.waitFor(() => expect(screen.getByText("new:2")).toBeTruthy());
    expect(command).toHaveBeenCalledWith("review.annotate", {
      patch: PATCH,
      path: "src/app.ts",
      side: "new",
      line: 2,
      body: "explain 3",
    });
    expect(screen.getByText("explain 3")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Prepare review prompt" }));
    await vi.waitFor(() => expect(insert).toHaveBeenCalledWith("Review this diff:\n+const b = 3"));
    expect(command).toHaveBeenLastCalledWith("annotations.prepare", {
      sources: [ANNOTATE_RESULT.source],
      notes: [ANNOTATE_RESULT.note],
      action: "review",
    });
  });

  it("shows a stale-line error from the host instead of pinning the note anywhere", async () => {
    const { client } = mockClient(() => ({
      error: { code: "INVALID_ARGUMENT", message: "src/app.ts:new:2 is not in this diff" },
    }));
    const notice = vi.fn();
    render(<DiffReviewPatch client={client} patch={PATCH} path="src/app.ts" zh={false} onNotice={notice} />);

    fireEvent.click(screen.getByRole("button", { name: "Annotate src/app.ts new line 2" }));
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "stale" } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));

    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("src/app.ts:new:2 is not in this diff"));
    expect(screen.queryByText("new:2")).toBeNull();
    expect(notice).toHaveBeenCalledWith("src/app.ts:new:2 is not in this diff");
  });

  it("warns when annotations.prepare reports stale sources", async () => {
    const { client } = mockClient((name) => {
      if (name === "review.annotate") return { result: ANNOTATE_RESULT };
      return { result: { snapshot: {}, result: { prompt: "p", staleSources: ["diff:abc"] } } };
    });
    const insert = vi.fn();
    render(<DiffReviewPatch client={client} patch={PATCH} path="src/app.ts" zh={false} onInsert={insert} />);
    fireEvent.click(screen.getByRole("button", { name: "Annotate src/app.ts new line 2" }));
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "explain 3" } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Prepare review prompt" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Prepare review prompt" }));
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toContain("stale"));
    expect(insert).toHaveBeenCalledWith("p");
  });
});
