import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@tarness/client-contract";
import { I18nProvider } from "../i18n";
import { BotsPanel } from "./BotsPanel";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const RESULT = {
  bots: [{
    id: "triage", name: "Triage", purpose: "Sort incoming issues", triggers: ["github.issue", "webhook"], labels: ["bug"],
    agent: "main", baseBranch: "main", worktreeRoot: "bots/triage",
  }],
  runs: [{
    id: "run-1", botId: "triage", eventKind: "github.issue", eventId: "repo#1", branch: "bot/triage/repo-1",
    worktreePath: "bots/triage/repo-1", status: "started", at: "2026-12-16T00:00:00.000Z",
  }],
  diagnostics: ["ignored notes.txt"],
};

it("loads bot definitions and runs from bot.list inside PanelFrame", async () => {
  const query = vi.fn().mockResolvedValue(RESULT);
  const client = { query } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><BotsPanel client={client} /></I18nProvider>);
  expect(screen.getByRole("region", { name: "Bots" })).toBeTruthy();
  await waitFor(() => expect(screen.getByText("Triage")).toBeTruthy());
  expect(query).toHaveBeenCalledWith("bot.list", {});
  expect(screen.getByText("Sort incoming issues")).toBeTruthy();
  expect(screen.getByText("bot/triage/repo-1")).toBeTruthy();
  expect(screen.getByText("ignored notes.txt")).toBeTruthy();
  expect(screen.getByRole("table", { name: "Bot list" })).toBeTruthy();
});

it("shows an empty state when no bots exist", async () => {
  const client = { query: vi.fn().mockResolvedValue({ bots: [], runs: [], diagnostics: [] }) } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><BotsPanel client={client} /></I18nProvider>);
  await waitFor(() => expect(screen.getByText("No bots yet")).toBeTruthy());
});
