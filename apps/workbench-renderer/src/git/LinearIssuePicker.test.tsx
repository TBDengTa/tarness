import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LinearIssueView, StudioClient } from "@tarness/client-contract";
import { LinearIssuePicker, issueBranchName } from "./LinearIssuePicker";

afterEach(cleanup);

const ISSUE: LinearIssueView = {
  id: "issue-1",
  identifier: "ENG-123",
  title: "Add SSH worktrees",
  url: "https://linear.app/acme/issue/ENG-123",
  teamKey: "ENG",
  stateName: "In Progress",
  stateType: "started",
  priority: 2,
  updatedAt: "2026-12-16T00:00:00.000Z",
  labels: ["workbench"],
};

describe("LinearIssuePicker", () => {
  it("derives a branch name from the issue identifier", () => {
    expect(issueBranchName("ENG-123")).toBe("eng-123");
    expect(issueBranchName(" eng-42 ")).toBe("eng-42");
    expect(issueBranchName(" / ")).toBe("");
  });

  it("lists issues, creates a remote worktree on the issue branch and inserts the prompt", async () => {
    const query = vi.fn(async (name: string) => {
      if (name === "linear.issues.list") return { issues: [ISSUE] };
      if (name === "linear.issue.prompt") return { issue: ISSUE, prompt: "Linear ENG-123 — Add SSH worktrees" };
      return {};
    });
    const client = { query } as unknown as StudioClient;
    const create = vi.fn(async () => true);
    const prompt = vi.fn();
    const notice = vi.fn();
    render(<LinearIssuePicker client={client} zh onCreateWorktree={create} onPrompt={prompt} onNotice={notice} />);

    fireEvent.click(screen.getByRole("button", { name: "Linear Issue" }));
    const select = await screen.findByRole("combobox", { name: "Linear Issue" });
    expect(query).toHaveBeenCalledWith("linear.issues.list", { limit: 25 });
    fireEvent.change(select, { target: { value: "ENG-123" } });
    fireEvent.click(screen.getByRole("button", { name: "从 Issue 创建远端 Worktree" }));

    await waitFor(() => expect(create).toHaveBeenCalledWith("eng-123"));
    expect(query).toHaveBeenCalledWith("linear.issue.prompt", { identifier: "ENG-123" });
    expect(prompt).toHaveBeenCalledWith("Linear ENG-123 — Add SSH worktrees");
    expect(notice).toHaveBeenCalledWith("已从 ENG-123 创建远端 Worktree（eng-123）");
  });

  it("does not insert the prompt when the worktree command fails", async () => {
    const query = vi.fn(async (name: string) => {
      if (name === "linear.issues.list") return { issues: [ISSUE] };
      return { issue: ISSUE, prompt: "Linear ENG-123 — Add SSH worktrees" };
    });
    const client = { query } as unknown as StudioClient;
    const prompt = vi.fn();
    render(<LinearIssuePicker client={client} zh onCreateWorktree={async () => false} onPrompt={prompt} />);
    fireEvent.click(screen.getByRole("button", { name: "Linear Issue" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Linear Issue" }), { target: { value: "ENG-123" } });
    fireEvent.click(screen.getByRole("button", { name: "从 Issue 创建远端 Worktree" }));
    await vi.waitFor(() => expect(query).toHaveBeenCalledWith("linear.issue.prompt", { identifier: "ENG-123" }));
    expect(prompt).not.toHaveBeenCalled();
  });

  it("shows a readable error when Linear is not configured", async () => {
    const client = {
      query: vi.fn(async () => { throw new Error("Linear API key is missing; set LINEAR_API_KEY before starting the workbench"); }),
    } as unknown as StudioClient;
    render(<LinearIssuePicker client={client} zh onCreateWorktree={async () => true} />);
    fireEvent.click(screen.getByRole("button", { name: "Linear Issue" }));
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toContain("LINEAR_API_KEY"));
  });
});
