import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@tarness/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { SkillsharePane } from "./SkillsharePane";

afterEach(() => { cleanup(); localStorage.clear(); });

function renderPreview() {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { query: vi.fn(), command: vi.fn() } as unknown as StudioClient;
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <SkillsharePane client={client} available={false} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  return client;
}

it("demo install requires script review and never performs Host or registry mutations", async () => {
  const client = renderPreview();
  fireEvent.change(screen.getByLabelText("安装包（空格分隔，留空恢复 manifest / lock）"), { target: { value: "@studio/service-review" } });
  fireEvent.click(screen.getByRole("button", { name: "检查安装请求" }));
  await screen.findByLabelText("Skillshare 确认单");
  expect(screen.getByRole("button", { name: "确认执行此请求" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByLabelText("已检查并接受这些包含脚本的文件"));
  fireEvent.click(screen.getByRole("button", { name: "确认执行此请求" }));
  await screen.findByText("演示操作已完成；没有写入本机或注册表。");
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});

it("switches between built-in picks and ClawHub without mixing results or showing emoji", async () => {
  renderPreview();
  await screen.findByText("Pdf Toolkit");
  expect(screen.getAllByText("内置精选").length).toBeGreaterThan(0);
  expect(screen.getByRole("tab", { name: /内置精选/ })).toBeTruthy();
  expect(screen.getAllByText("内置技能").length).toBeGreaterThan(0);
  expect(screen.getByText("办公套件")).toBeTruthy();
  expect(document.body.textContent ?? "").not.toMatch(/\p{Extended_Pictographic}/u);

  fireEvent.click(screen.getByRole("tab", { name: /ClawHub/ }));
  await screen.findByText("Service Review");
  expect(screen.queryByText("Pdf Toolkit")).toBeNull();
  expect(screen.getByText("184 次下载")).toBeTruthy();
  expect(screen.queryByText("内置技能")).toBeNull();
  expect(localStorage.getItem("tarness.skillshare.source")).toBe("clawhub");
  expect(document.body.textContent ?? "").not.toMatch(/\p{Extended_Pictographic}/u);

  fireEvent.click(screen.getByRole("button", { name: "查看 / 安装" }));
  expect((await screen.findAllByText(/ClawHub 社区技能/)).length).toBeGreaterThan(0);
  expect(screen.getByText("scripts/check.sh")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "安装到当前用户" }));
  const review = await screen.findByLabelText("Skillshare 确认单");
  expect(review.textContent).toContain("ClawHub");
  expect(review.textContent).toContain("@studio/service-review");
});

it("shows DSH package details with bundled provenance and SKILL.md preview", async () => {
  renderPreview();
  await screen.findByText("Pdf Toolkit");
  fireEvent.click(screen.getAllByRole("button", { name: "查看 / 安装" })[0]!);
  await screen.findAllByText("SKILL.md");
  expect(screen.getByText(/DSH 内置精选技能/)).toBeTruthy();
  expect(screen.getByText(/先确认输入文件数量/)).toBeTruthy();
  expect(screen.getByText("bundled:dsh")).toBeTruthy();
});

function skillHit(index: number) {
  return {
    package: `owner/skill-${String(index).padStart(2, "0")}`,
    description: `Skill description ${index}`,
    version: "1.0.0",
    downloads: index,
    updatedAt: 1000 + index,
    source: "clawhub" as const,
  };
}

function renderLive(handler: (kind: string, input: Record<string, unknown>) => unknown) {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const receipts = new Map<string, unknown>();
  let sequence = 0;
  const command = vi.fn(async (kind: string, input: Record<string, unknown>) => {
    sequence += 1;
    const requestId = `req-${sequence}`;
    receipts.set(requestId, { result: handler(kind, input) });
    return { commandName: kind, requestId, status: "accepted", acceptedAt: "2026-08-19T00:00:00.000Z" };
  });
  const subscribe = vi.fn((filter: { requestId?: string }, callback: (event: { kind: string; receipt: Record<string, unknown> }) => void) => {
    const requestId = filter.requestId ?? "";
    queueMicrotask(() => callback({
      kind: "command.receipt",
      receipt: {
        requestId,
        commandName: "skillshare",
        status: "completed",
        result: receipts.get(requestId),
        observedAt: "2026-08-19T00:00:00.000Z",
      },
    }));
    return () => undefined;
  });
  const client = { query: vi.fn(), command, bootstrap: vi.fn(), subscribe, close: vi.fn() } as unknown as StudioClient;
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <SkillsharePane client={client} sessionId="s1" available visible />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  return { client, command };
}

const liveStatus = { registry: "https://clawhub.ai", accountAuthenticated: false, publishAuthenticated: false, privateTokenChannel: false, actions: [] };

it("pages ClawHub skills with cursors and shows loaded counts instead of a fake total", async () => {
  localStorage.setItem("tarness.skillshare.source", "clawhub");
  const firstHits = Array.from({ length: 48 }, (_, index) => skillHit(index));
  const secondHits = Array.from({ length: 20 }, (_, index) => skillHit(48 + index));
  const calls: Array<Record<string, unknown>> = [];
  renderLive((kind, input) => {
    if (kind === "skillshare.status") return liveStatus;
    if (kind === "skillshare.installed") return { skills: [], total: 0 };
    if (kind === "skillshare.search") {
      calls.push(input);
      if (input.cursor === "cursor-2") return { hits: secondHits, totalKind: "unknown", page: 1, perPage: 48, hasMore: false };
      return { hits: firstHits, totalKind: "unknown", page: 1, perPage: 48, hasMore: true, nextCursor: "cursor-2" };
    }
    return {};
  });

  expect(await screen.findByText(/已加载 48 个技能 · 还有更多/)).toBeTruthy();
  expect(screen.queryByText(/共 25 个技能/)).toBeNull();
  expect(calls[0]).toMatchObject({ source: "clawhub", query: "", sort: "relevance" });

  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  expect(await screen.findByText(/已加载 68 个技能/)).toBeTruthy();
  expect(calls[1]).toMatchObject({ source: "clawhub", query: "", cursor: "cursor-2" });
  expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(await screen.findByText("Skill 24")).toBeTruthy();
});

it("marks ClawHub skill searches as capped at 100 results", async () => {
  localStorage.setItem("tarness.skillshare.source", "clawhub");
  const hits = [skillHit(0)];
  const calls: Array<Record<string, unknown>> = [];
  renderLive((kind, input) => {
    if (kind === "skillshare.status") return liveStatus;
    if (kind === "skillshare.installed") return { skills: [], total: 0 };
    if (kind === "skillshare.search") {
      calls.push(input);
      if (typeof input.query === "string" && input.query.length > 0) {
        return { hits, totalKind: "capped", searchCapped: true, page: 1, perPage: 100, hasMore: false };
      }
      return { hits, totalKind: "unknown", page: 1, perPage: 48, hasMore: false };
    }
    return {};
  });

  expect(await screen.findByText(/已加载 1 个技能/)).toBeTruthy();
  const input = screen.getByLabelText("搜索 ClawHub 技能");
  fireEvent.change(input, { target: { value: "pdf" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(calls.some(call => call.query === "pdf")).toBe(true));
  expect(await screen.findByText(/显示前 1 条匹配结果/)).toBeTruthy();
  expect(screen.getByText(/ClawHub 搜索最多返回 100 条/)).toBeTruthy();
});
