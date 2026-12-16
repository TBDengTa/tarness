import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@tarness/client-contract";
import { SessionWorktreesPane, WorktreeLaunchGate } from "./SessionWorktreesPane";
import { I18nProvider } from "../i18n";
import { waitReceipt } from "../hostError";

vi.mock("../preview/PreviewContext", () => ({ usePreviewMode: () => ({ preview: false }) }));
vi.mock("../hostError", async original => ({ ...await original<typeof import("../hostError")>(), waitReceipt: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function setup() {
  const command = vi.fn(async (kind: string, _input?: unknown) => ({ requestId: kind }));
  const client = { command } as unknown as StudioClient;
  const context = { available: true, sessionId: "session-1", capabilities: { capabilities: [{ id: "worktrees.session.startPolicy", grade: "supported" }] } } as never;
  const onGateChange = vi.fn();
  vi.mocked(waitReceipt).mockResolvedValue({ result: { eligible: true, policy: "ask" } });
  return { command, client, context, onGateChange, visible: true };
}

it("allows closing and reopening a failed choice without pretending the Runtime accepted it", async () => {
  const props = setup();
  render(<WorktreeLaunchGate {...props} />);
  await screen.findByRole("dialog");
  props.command.mockRejectedValueOnce(Error("runtime lost (OUTCOME_UNKNOWN)"));
  fireEvent.click(screen.getByRole("button", { name: "创建并进入" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "关闭工作区选择" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(props.onGateChange).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "显示工作区选择" }));
  expect(screen.getByRole("alert").textContent).toContain("OUTCOME_UNKNOWN");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("can dismiss a pending continue command and retry after its failure", async () => {
  const props = setup();
  render(<WorktreeLaunchGate {...props} />);
  await screen.findByRole("dialog");
  let fail!: (error: Error) => void;
  vi.mocked(waitReceipt).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  fireEvent.click(screen.getByRole("button", { name: "留在当前工作区" }));
  await waitFor(() => expect(fail).toBeDefined());
  expect(screen.getByRole("status").textContent).toContain("正在确认");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => fail(Error("Runtime disconnected")));
  fireEvent.click(screen.getByRole("button", { name: "显示工作区选择" }));
  fireEvent.click(screen.getByRole("button", { name: "留在当前工作区" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(props.onGateChange).toHaveBeenLastCalledWith(false);
});

it("reopens an already created worktree when switching to it fails", async () => {
  const props = setup();
  const onOpenWorkspace = vi.fn()
    .mockRejectedValueOnce(new Error("Workspace could not be opened"))
    .mockResolvedValueOnce(undefined);
  render(<WorktreeLaunchGate {...props} onOpenWorkspace={onOpenWorkspace} />);
  await screen.findByRole("dialog");
  vi.mocked(waitReceipt).mockResolvedValueOnce({ result: { workspaceId: "workspace-created" } });
  fireEvent.click(screen.getByRole("button", { name: "创建并进入" }));
  await screen.findByText("Workspace could not be opened");
  fireEvent.click(screen.getByRole("button", { name: "重试打开已创建的 Worktree" }));
  await waitFor(() => expect(props.onGateChange).toHaveBeenLastCalledWith(false));
  expect(props.command.mock.calls.filter(([kind]) => kind === "worktrees.session.create")).toHaveLength(1);
  expect(onOpenWorkspace).toHaveBeenCalledTimes(2);
  expect(onOpenWorkspace).toHaveBeenLastCalledWith("workspace-created");
});

it("offers the created worktree again after the Runtime disconnects during the switch", async () => {
  const props = setup();
  let failOpen!: (error: Error) => void;
  const onOpenWorkspace = vi.fn(() => new Promise<void>((_resolve, reject) => { failOpen = reject; }));
  const view = render(<WorktreeLaunchGate {...props} onOpenWorkspace={onOpenWorkspace} />);
  await screen.findByRole("dialog");
  vi.mocked(waitReceipt).mockResolvedValueOnce({ result: { workspaceId: "workspace-created" } });
  fireEvent.click(screen.getByRole("button", { name: "创建并进入" }));
  await waitFor(() => expect(onOpenWorkspace).toHaveBeenCalledWith("workspace-created"));
  view.rerender(<WorktreeLaunchGate {...props} onOpenWorkspace={onOpenWorkspace} context={{ ...props.context as object, available: false } as never} />);
  await act(async () => failOpen(new Error("Runtime disconnected")));
  vi.mocked(waitReceipt).mockResolvedValueOnce({ result: { eligible: false, policy: "create" } });
  view.rerender(<WorktreeLaunchGate {...props} onOpenWorkspace={onOpenWorkspace} />);
  await screen.findByRole("button", { name: "重试打开已创建的 Worktree" });
  onOpenWorkspace.mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByRole("button", { name: "重试打开已创建的 Worktree" }));
  await waitFor(() => expect(props.onGateChange).toHaveBeenLastCalledWith(false));
  expect(props.command.mock.calls.filter(([kind]) => kind === "worktrees.session.create")).toHaveLength(1);
  expect(onOpenWorkspace).toHaveBeenCalledTimes(2);
});

it("removes the modal when the Runtime becomes unavailable", async () => {
  const props = setup();
  const view = render(<WorktreeLaunchGate {...props} />);
  await screen.findByRole("dialog");
  view.rerender(<WorktreeLaunchGate {...props} context={{ ...props.context as object, available: false } as never} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(props.onGateChange).toHaveBeenLastCalledWith(false);
});

it("uses the current Runtime session when the rendered context is one step behind", async () => {
  const props = setup();
  const liveClient = {
    ...props.client,
    getState: () => ({ entities: { snapshot: { sessionId: "session-2" } } }),
  } as StudioClient;
  render(<WorktreeLaunchGate {...props} client={liveClient} />);
  await screen.findByRole("dialog");
  expect(props.command.mock.calls.find(([kind]) => kind === "worktrees.session.startPolicy")?.[1]).toEqual({ sessionId: "session-2" });

  fireEvent.click(screen.getByRole("button", { name: "留在当前工作区" }));
  await waitFor(() => expect(props.onGateChange).toHaveBeenLastCalledWith(false));
  expect(props.command.mock.calls.find(([kind]) => kind === "worktrees.session.continueHere")?.[1]).toEqual({ sessionId: "session-2" });
});

it("rechecks the policy once when the Runtime changes during the first probe", async () => {
  const props = setup();
  vi.mocked(waitReceipt).mockRejectedValueOnce(new Error("Worktree session changed"));
  render(<WorktreeLaunchGate {...props} />);
  await screen.findByRole("dialog");
  expect(props.command.mock.calls.filter(([kind]) => kind === "worktrees.session.startPolicy")).toHaveLength(2);
});

it("routes list/create/remove through the ssh transport when 在远端 is on", async () => {
  const row = { id: "ssh:build@host:/srv/app-wt/feat-x", branch: "feat/ssh", directory: "/srv/app-wt/feat-x", sessionId: "session-1", current: false, dirty: false, hasCommits: true, detached: false, missing: false, transport: "ssh", target: "build@host" };
  const command = vi.fn(async (kind: string, _input?: unknown) => ({ requestId: kind }));
  const client = { command } as unknown as StudioClient;
  const context = { available: true, sessionId: "session-1", capabilities: { capabilities: [{ id: "worktrees.session.list", grade: "supported" }] } } as never;
  vi.mocked(waitReceipt).mockImplementation(async (_client, requestId) => {
    if (requestId === "worktrees.session.list") return { result: { worktrees: [row], truncated: false } };
    if (requestId === "worktrees.session.create") return { result: { worktree: row } };
    if (requestId === "worktrees.session.remove.prepare") return { result: { token: "tok", expiresAt: Date.now() + 300000, worktree: row, keepBranch: true } };
    if (requestId === "worktrees.session.remove.apply") return { result: { removed: true, messages: ["Removed"] } };
    return { result: {} };
  });

  render(<I18nProvider forcedLanguage="zh"><SessionWorktreesPane client={client} context={context} visible /></I18nProvider>);
  await waitFor(() => expect(command).toHaveBeenCalledWith("worktrees.session.list", { sessionId: "session-1" }));

  fireEvent.click(screen.getByRole("checkbox", { name: "在远端" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("worktrees.session.list", { sessionId: "session-1", transport: "ssh" }));
  await screen.findAllByText("feat/ssh");
  expect(screen.getAllByText("SSH · build@host").length).toBeGreaterThan(0);

  fireEvent.change(screen.getByLabelText("新 Worktree 分支"), { target: { value: "feat/ssh" } });
  fireEvent.click(screen.getByRole("button", { name: "创建 Worktree" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("worktrees.session.create", { sessionId: "session-1", branch: "feat/ssh", keepChanges: false, transport: "ssh" }));

  expect((screen.getByRole("button", { name: "打开并新建会话" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "检查移除" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("worktrees.session.remove.prepare", { sessionId: "session-1", id: row.id, transport: "ssh" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认移除" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("worktrees.session.remove.apply", { sessionId: "session-1", token: "tok", transport: "ssh" }));
  await screen.findByText("Removed");
  expect(screen.queryByText("feat/ssh")).toBeNull();
});
