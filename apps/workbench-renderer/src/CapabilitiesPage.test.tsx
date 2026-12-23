import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  CommandReceipt,
  CommandRequestId,
  McpServerRecord,
  SkillRecord,
  StudioClient,
} from "@tarness/client-contract";
import type { StudioSlashCommand } from "./composer/commands";
import { CapabilitiesPage } from "./CapabilitiesPage";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  window.localStorage.removeItem("tarness.plugin-market.source");
  vi.restoreAllMocks();
});

const T0 = "2026-08-19T00:00:00.000Z";

function skill(name: string, scope: SkillRecord["scope"] = "workspace"): SkillRecord {
  return {
    name,
    desc: `${name} desc`,
    scope,
    sourceKind: "native",
    sourceLabel: "Tarness",
    enabled: true,
    hide: false,
  };
}

function mcpServer(overrides: Partial<McpServerRecord> = {}): McpServerRecord {
  return {
    name: "filesystem",
    transport: "stdio",
    enabled: true,
    status: "enabled",
    sourceLabel: "用户",
    scope: "user",
    ...overrides,
  };
}

function fakeClient(options?: {
  readonly skills?: SkillRecord[];
  readonly servers?: McpServerRecord[];
  readonly logLines?: readonly string[];
  readonly holdTest?: Promise<void>;
  readonly identities?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly source: string;
    readonly conflict: boolean;
    readonly path?: string;
  }>;
}): StudioClient & {
  readonly query: ReturnType<typeof vi.fn>;
  readonly command: ReturnType<typeof vi.fn>;
} {
  const query = vi.fn(async (name: string, input: { readonly name?: string }) => {
    if (name === "skills.get") {
      return { skills: options?.skills ?? [], plugins: [], warnings: [], generatedAt: T0 };
    }
    if (name === "mcp.get") {
      return { servers: options?.servers ?? [], warnings: [], generatedAt: T0 };
    }
    if (name === "mcp.logs.get") {
      const lines = options?.logLines ?? [];
      return {
        name: input.name ?? "filesystem",
        lines,
        generatedAt: T0,
        ...(lines.length === 0 ? { emptyReason: "尚无日志，请先测试连接" } : {}),
      };
    }
    if (name === "plugins.market.list") {
      const marketInput = input as {
        readonly source?: string;
        readonly page?: number;
        readonly cursor?: string;
        readonly query?: string;
        readonly category?: string;
      };
      const source = marketInput.source === "clawhub" ? "clawhub" : "dsh";
      const page = marketInput.page ?? 1;
      const base = {
        sourceUrl: "https://example.test/plugins",
        warnings: [],
        generatedAt: T0,
        page,
        pageSize: 12,
      };
      const clawPlugin = {
        name: "@openclaw/discord",
        title: "Discord",
        description: "Discord integration",
        author: "openclaw",
        version: "2026.9.2",
        category: "communication",
        family: "code-plugin" as const,
        labels: ["official"],
        sourceKind: "npm" as const,
        source: "clawhub" as const,
        installed: false,
        official: true,
        downloads: 1200,
      };
      if (source === "clawhub") {
        if (marketInput.query) {
          return {
            ...base,
            source: "ClawHub 插件市场",
            sourceId: "clawhub",
            plugins: [clawPlugin],
            totalKind: "capped",
            searchCapped: true,
          };
        }
        if (marketInput.category) {
          return {
            ...base,
            source: "ClawHub 插件市场",
            sourceId: "clawhub",
            plugins: [clawPlugin],
            totalKind: "unknown",
            nextCursor: "cursor-cat",
          };
        }
        return {
          ...base,
          source: "ClawHub 插件市场",
          sourceId: "clawhub",
          plugins: page === 2
            ? [{ ...clawPlugin, name: "@openclaw/second", title: "Second Plugin", official: false }]
            : [clawPlugin],
          total: 3284,
          totalKind: "exact",
          ...(page < 2 ? { nextCursor: "cursor-2" } : {}),
        };
      }
      return {
        ...base,
        source: "测试插件市场",
        sourceId: "dsh",
        plugins: [
          {
            name: "dsh-pet",
            title: "桌面宠物",
            description: "可爱的桌面宠物插件",
            author: "someone",
            version: "0.4.14",
            category: "appearance",
            labels: ["install-verified"],
            sourceKind: "npm",
            source: "dsh",
            installed: false,
            dshCompatible: true,
            installable: true,
          },
          {
            name: "dsh-unsafe",
            title: "受限插件",
            description: "缺少固定提交的 Git 插件",
            author: "someone",
            version: "1.0.0",
            category: "dev",
            labels: [],
            sourceKind: "git",
            source: "dsh",
            installed: false,
            dshCompatible: false,
            installable: false,
            installUnavailableReason: "Git 插件缺少 40 位固定提交",
          },
        ],
        total: 2,
        totalKind: "exact",
        categories: [
          { id: "appearance", count: 1 },
          { id: "dev", count: 1 },
        ],
      };
    }
    throw new Error(`unexpected query ${name}`);
  });
  const command = vi.fn(async (commandName: string) => ({
    commandName,
    requestId: `req-${commandName}` as CommandRequestId,
    status: "accepted" as const,
    acceptedAt: T0,
  }));
  const subscribe = vi.fn((filter: { readonly requestId?: string }, cb: (event: { kind: string; receipt: CommandReceipt }) => void) => {
    const requestId = (filter.requestId ?? "req") as CommandRequestId;
    const isTest = String(requestId).includes("mcp.test");
    const isSkillList = String(requestId).includes("session.skills.list");
    const fire = () => {
      cb({
        kind: "command.receipt",
        receipt: {
          requestId,
          commandName: isSkillList ? "session.skills.list" : "skills.reveal",
          status: "completed",
          result: isTest
            ? { ok: true, latencyMs: 12, detail: "已连接（2 个工具）", toolCount: 2 }
            : isSkillList
              ? { result: { skills: options?.identities ?? [] } }
              : { applied: true, runtimeEffect: "new-session", message: "已打开目录" },
          observedAt: T0,
        } as CommandReceipt,
      });
    };
    if (isTest && options?.holdTest) void options.holdTest.then(fire);
    else queueMicrotask(fire);
    return () => undefined;
  });
  return { query, command, bootstrap: vi.fn(), subscribe, close: vi.fn() } as unknown as StudioClient & {
    readonly query: ReturnType<typeof vi.fn>;
    readonly command: ReturnType<typeof vi.fn>;
  };
}

function renderPage(options: {
  preview?: boolean;
  client?: StudioClient;
  onRunSlash?: (command: StudioSlashCommand, args: string) => Promise<boolean>;
  sessionId?: string;
} = {}) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, options.preview === false ? "0" : "1");
  const client = options.client ?? fakeClient();
  render(
    <PreviewModeProvider switchEnabled>
      <CapabilitiesPage
        client={client}
        {...(options.sessionId === undefined ? {} : { sessionId: options.sessionId })}
        {...(options.onRunSlash === undefined ? {} : { onRunSlash: options.onRunSlash as never })}
      />
    </PreviewModeProvider>,
  );
  return client;
}

describe("CapabilitiesPage", () => {
  it("updates MCP instructions through the owning scope and disables old Host records", async () => {
    const client=fakeClient({servers:[mcpServer({instructions:true,instructionsWritable:true}),mcpServer({name:"legacy"})]});
    renderPage({preview:false,client});await waitFor(()=>expect(client.query).toHaveBeenCalledWith("mcp.get",{}));
    fireEvent.click(screen.getByRole("tab",{name:/^MCP/}));
    fireEvent.click(screen.getByRole("switch",{name:"启用 MCP 服务器指令：filesystem"}));
    await waitFor(()=>expect(client.command).toHaveBeenCalledWith("mcp.setInstructions",{name:"filesystem",scope:"user",enabled:false}));
    expect((screen.getByRole("switch",{name:"启用 MCP 服务器指令：legacy"}) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps preview MCP instructions local", async () => {
    const client=renderPage({preview:true});fireEvent.click(screen.getByRole("tab",{name:/^MCP/}));
    const toggle=screen.getAllByRole("switch",{name:/^启用 MCP 服务器指令：/})[0]!;fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");expect(client.command).not.toHaveBeenCalled();expect(client.query).not.toHaveBeenCalled();
  });
  it("opens a skill directory in preview without calling Host", async () => {
    const client = renderPage({ preview: true });
    fireEvent.click(screen.getByRole("button", { name: "打开来源目录：mermaid-verify" }));
    expect(await screen.findByText("演示：已打开目录")).toBeTruthy();
    expect(client.command).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });
  it("shows session load status and the host enabled state for runtime skill rows", async () => {
    renderPage({
      preview: false,
      sessionId: "s1",
      client: fakeClient({
        skills: [skill("research-writer"), { ...skill("gov-doc-writing"), enabled: false }],
        identities: [
          { id: "1", name: "research-writer", description: "研究报告", source: "user", conflict: false, path: "/home/x/research-writer/SKILL.md" },
          { id: "2", name: "gov-doc-writing", description: "公文写作", source: "user", conflict: false, path: "/home/x/gov-doc-writing/SKILL.md" },
        ],
      }),
    });

    await screen.findByText("research-writer");
    // Session rows know their runtime state — no "unknown" segments
    expect(screen.queryByText("加载状态未知")).toBeNull();
    expect(screen.queryByText("会话可用性未知")).toBeNull();
    expect(screen.getAllByText("已加载")).toHaveLength(2);
    expect(screen.getAllByText("会话可用")).toHaveLength(2);
    // The switch mirrors the persisted host state, not a hard-coded on
    const offRow = document.querySelector('[data-name="gov-doc-writing"]') as HTMLElement;
    expect(within(offRow).queryByRole("switch", { checked: false })).toBeTruthy();
    const onRow = document.querySelector('[data-name="research-writer"]') as HTMLElement;
    expect(within(onRow).queryByRole("switch", { checked: true })).toBeTruthy();
  });

  it("lists builtin slash commands in real mode and runs ones that need no args", async () => {
    const onRunSlash = vi.fn(async (_command: StudioSlashCommand, _args: string) => true);
    const client = fakeClient({
      skills: [skill("shared")],
      servers: [mcpServer()],
    });
    renderPage({ preview: false, client, onRunSlash });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("skills.get", {}));
    expect(screen.queryByRole("tab", { name: /设计模式|Design mode/i })).toBeNull()
    fireEvent.click(screen.getByRole("tab", { name: /指令与提示词|Commands & prompts/ }));
    fireEvent.click(screen.getByRole("tab", { name: /^(指令|Commands)$/ }));
    expect(screen.getByText("/compact")).toBeTruthy();
    expect(screen.getByText("/pause")).toBeTruthy();

    const compactRow = document.querySelector('[data-name="/compact"]');
    expect(compactRow).toBeInstanceOf(HTMLElement);
    const compactRun = within(compactRow as HTMLElement).getByRole<HTMLButtonElement>("button", { name: "执行" });
    expect(compactRun.disabled).toBe(false);
    fireEvent.click(compactRun);
    await waitFor(() => expect(onRunSlash).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: "compact" }), ""));

    const pauseRow = document.querySelector('[data-name="/pause"]');
    expect(pauseRow).toBeInstanceOf(HTMLElement);
    fireEvent.click(within(pauseRow as HTMLElement).getByRole("button", { name: "执行" }));
    await waitFor(() => expect(onRunSlash).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: "pause" }), ""));
    expect(client.command).not.toHaveBeenCalled();
  });

  it("reveals a skill directory and probes MCP in real mode", async () => {
    const client = fakeClient({
      skills: [skill("shared"), skill("oss-audit", "builtin")],
      servers: [mcpServer(), mcpServer({ name: "shadowed", status: "shadowed", enabled: false, scope: "user" })],
    });
    renderPage({ preview: false, client });
    await waitFor(() => expect(screen.getByText("shared")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "打开来源目录：shared" }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("skills.reveal", { name: "shared" }));
    expect(await screen.findByText("已打开目录")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^打开来源目录$/ }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("skills.revealRoot", { scope: "user" }));

    fireEvent.click(screen.getByRole("tab", { name: /^MCP/ }));
    fireEvent.click(screen.getByRole("button", { name: "测试连接：filesystem" }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("mcp.test", { name: "filesystem", scope: "user" }));
    expect(await screen.findByText("已连接（2 个工具）")).toBeTruthy();

    expect((screen.getByRole("button", { name: "测试连接：shadowed" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "日志：filesystem" }));
    expect(await screen.findByRole("dialog", { name: "filesystem 日志" })).toBeTruthy();
    expect(screen.getByText("尚无日志，请先测试连接")).toBeTruthy();
  });

  it("keeps a bottom toast while an MCP test is in flight", async () => {
    let release!: () => void;
    const holdTest = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = fakeClient({
      servers: [mcpServer()],
      holdTest,
    });
    renderPage({ preview: false, client });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("mcp.get", {}));
    fireEvent.click(screen.getByRole("tab", { name: /^MCP/ }));
    fireEvent.click(screen.getByRole("button", { name: "测试连接：filesystem" }));
    expect(await screen.findByText("正在测试 filesystem…")).toBeTruthy();
    expect(screen.queryByText("已连接（2 个工具）")).toBeNull();
    release();
    expect(await screen.findByText("已连接（2 个工具）")).toBeTruthy();
    expect(screen.queryByText("正在测试 filesystem…")).toBeNull();
  });

  it("shows translated skill and plugin market labels instead of raw i18n keys", async () => {
    const client = fakeClient({ skills: [skill("shared")] });
    renderPage({ preview: false, client });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("skills.get", {}));
    fireEvent.click(document.getElementById("capTab-skills") as HTMLElement);
    expect(screen.queryByText("skills.market")).toBeNull();
    expect(screen.getByRole("tab", { name: "技能市场" })).toBeTruthy();
    fireEvent.click(document.getElementById("capTab-plugins") as HTMLElement);
    expect(screen.queryByText("skills.market")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "插件市场" }));
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "dsh", page: 1 })));
    expect(await screen.findByText("桌面宠物")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^DSH 市场/ })).toBeTruthy();
  });

  it("switches the plugin market to ClawHub and installs with the selected source", async () => {
    const client = fakeClient({ skills: [skill("shared")] });
    renderPage({ preview: false, client });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("skills.get", {}));
    fireEvent.click(document.getElementById("capTab-plugins") as HTMLElement);
    fireEvent.click(screen.getByRole("tab", { name: "插件市场" }));
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "dsh", page: 1 })));

    fireEvent.click(screen.getByRole("tab", { name: /^ClawHub/ }));
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "clawhub", page: 1 })));
    expect(await screen.findByText("Discord")).toBeTruthy();
    expect(window.localStorage.getItem("tarness.plugin-market.source")).toBe("clawhub");

    fireEvent.click(screen.getByRole("button", { name: "安装" }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("plugins.install", {
      name: "@openclaw/discord",
      version: "2026.9.2",
      source: "clawhub",
    }));
  });

  it("does not send MCP or slash Host commands from preview actions", async () => {
    const onRunSlash = vi.fn(async () => true);
    const client = renderPage({ preview: true, onRunSlash });
    fireEvent.click(screen.getByRole("tab", { name: /^MCP/ }));
    fireEvent.click(screen.getByRole("button", { name: "测试连接：filesystem" }));
    expect(await screen.findByText("演示：已连接（12 个工具）")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "日志：filesystem" }));
    expect(await screen.findByRole("dialog", { name: "filesystem 日志" })).toBeTruthy();

    fireEvent.click(within(screen.getByRole("dialog", { name: "filesystem 日志" })).getByText("关闭"));
    fireEvent.click(screen.getByRole("tab", { name: /指令与提示词|Commands & prompts/ }));
    fireEvent.click(screen.getByRole("tab", { name: /^(指令|Commands)$/ }));
    const compactRow = document.querySelector('[data-name="/compact"]');
    fireEvent.click(within(compactRow as HTMLElement).getByRole("button", { name: "执行" }));
    expect(await screen.findByText("演示：已执行 /compact")).toBeTruthy();
    expect(client.command).not.toHaveBeenCalled();
    expect(onRunSlash).not.toHaveBeenCalled();
  });

  it("shows exact DSH totals, category facets, and disables un-installable plugins", async () => {
    const client = fakeClient({ skills: [skill("shared")] });
    renderPage({ preview: false, client });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("skills.get", {}));
    fireEvent.click(document.getElementById("capTab-plugins") as HTMLElement);
    fireEvent.click(screen.getByRole("tab", { name: "插件市场" }));
    expect(await screen.findByText("桌面宠物")).toBeTruthy();
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "dsh", page: 1 })));
    expect(screen.getByText(/共 2 个插件/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "appearance (1)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "dev (1)" })).toBeTruthy();
    expect(await screen.findByText("受限插件")).toBeTruthy();
    expect(screen.getByText("未声明 dsh 兼容")).toBeTruthy();
    const unavailable = screen.getByRole("button", { name: "不可安装" }) as HTMLButtonElement;
    expect(unavailable.disabled).toBe(true);
    expect(screen.getByText("Git 插件缺少 40 位固定提交")).toBeTruthy();
  });

  it("shows the ClawHub official total and pages with cursors", async () => {
    const client = fakeClient({ skills: [skill("shared")] });
    renderPage({ preview: false, client });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("skills.get", {}));
    fireEvent.click(document.getElementById("capTab-plugins") as HTMLElement);
    fireEvent.click(screen.getByRole("tab", { name: "插件市场" }));
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "dsh", page: 1 })));
    fireEvent.click(screen.getByRole("tab", { name: /^ClawHub/ }));
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "clawhub", page: 1 })));
    expect(await screen.findByText("Discord")).toBeTruthy();
    expect(await screen.findByText(/共 3284 个插件 · 第 1 页/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "clawhub", page: 2, cursor: "cursor-2" })));
    expect(await screen.findByText("Second Plugin")).toBeTruthy();
    expect(screen.getByText(/共 3284 个插件/)).toBeTruthy();
  });

  it("shows unknown and capped ClawHub plugin counts without faking totals", async () => {
    const client = fakeClient({ skills: [skill("shared")] });
    renderPage({ preview: false, client });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("skills.get", {}));
    fireEvent.click(document.getElementById("capTab-plugins") as HTMLElement);
    fireEvent.click(screen.getByRole("tab", { name: "插件市场" }));
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "dsh", page: 1 })));
    fireEvent.click(screen.getByRole("tab", { name: /^ClawHub/ }));
    expect(await screen.findByText("Discord")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "communication" }));
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "clawhub", category: "communication" })));
    expect(await screen.findByText(/已加载 1 个插件/)).toBeTruthy();
    expect(screen.getByText(/还有更多/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    const search = screen.getByLabelText("搜索插件名称或简介…");
    fireEvent.change(search, { target: { value: "discord" } });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("plugins.market.list", expect.objectContaining({ source: "clawhub", query: "discord" })), { timeout: 2000 });
    expect(await screen.findByText(/显示前 1 条匹配结果/)).toBeTruthy();
    expect(screen.getByText(/搜索最多 100 条/)).toBeTruthy();
  });
});
