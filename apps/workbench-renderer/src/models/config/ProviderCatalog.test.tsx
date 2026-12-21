import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CommandReceipt,
  CommandRequestId,
  OfmAccountAddResult,
  OfmAppModel,
  OfmAppsSnapshot,
  OfmClaimAllResult,
  OfmCreditsBalanceResult,
  OfmSyncModelsResult,
  StudioClient,
} from "@tarness/client-contract";
import { getModelPresets } from "../../preview/modelConfigFixtures";
import { ProviderCatalog } from "./ProviderCatalog";
import { OfmAppsPanel, OFM_APP_METAS } from "./OfmAppsPanel";
import { OfmChannelCard, type OfmAppMeta } from "./OfmChannelCard";

afterEach(cleanup);

function fakeClient(handlers: Record<string, (input: unknown) => unknown | Promise<unknown>>) {
  const commands: Record<string, CommandReceipt> = {};
  let seq = 0;
  const client = {
    command: vi.fn(async (name: string, input: unknown) => {
      const requestId = `req-${++seq}` as CommandRequestId;
      const result = await (handlers[name] ?? (() => { throw new Error(`unexpected command ${name}`); }))(input);
      commands[requestId] = { requestId, commandName: name, status: "completed", result, observedAt: new Date().toISOString() } as unknown as CommandReceipt;
      return { requestId };
    }),
    getState: () => ({ commands }),
    subscribe: vi.fn(() => () => {}),
  };
  return { client: client as unknown as StudioClient, command: client.command };
}

function emptyProvider(id: OfmAppMeta["id"]): OfmAppsSnapshot["providers"][number] {
  return {
    status: { id, accounts: { total: 0, enabled: 0 }, models: { total: 5, disabled: 0 }, closed: false },
    accounts: [],
  };
}

const lobsterMeta = OFM_APP_METAS.find((meta) => meta.id === "lobsterai")!;
const traeMeta = OFM_APP_METAS.find((meta) => meta.id === "trae")!;

describe("ProviderCatalog", () => {
  it("renders the five fixed groups in order and every template has a non-empty icon", () => {
    const presets = getModelPresets(true);
    render(
      <ProviderCatalog
        presets={presets}
        selectedPresetId={null}
        zh
        query=""
        onQueryChange={() => {}}
        onSelectPreset={() => {}}
      />,
    );
    const groups = Array.from(document.querySelectorAll<HTMLElement>("[data-group]")).map((node) => node.dataset.group);
    expect(groups).toEqual(["国外 API", "国外订阅", "国内 Plan", "国内 API", "本地"]);
    expect(presets.map((group) => group.items.length)).toEqual([9, 6, 10, 6, 3]);
    expect(screen.getByText("34 个模板 · 5 个分类")).toBeTruthy();
    const cards = Array.from(document.querySelectorAll<HTMLElement>(".pc-card"));
    expect(cards.length).toBe(presets.reduce((sum, group) => sum + group.items.length, 0));
    for (const card of cards) {
      const icon = card.querySelector(".brand");
      expect(icon, card.textContent ?? "card").toBeTruthy();
      const mark = `${icon?.textContent ?? ""}${icon?.getAttribute("src") ?? ""}${icon?.innerHTML ?? ""}`;
      expect(mark.length, card.textContent ?? "card").toBeGreaterThan(0);
    }
    const deepseekCard = cards.find((card) => card.textContent?.includes("DeepSeek"));
    expect(deepseekCard?.closest<HTMLElement>("[data-group]")?.dataset.group).toBe("国内 API");
    expect(document.querySelector(".ofm-category")).toBeNull();
    expect(screen.queryByText("免密免费通道")).toBeNull();
  });

  it("filters preset templates with the shared search box", () => {
    const props = {
      presets: getModelPresets(true),
      selectedPresetId: null,
      zh: true,
      onQueryChange: () => {},
      onSelectPreset: () => {},
    };
    const { rerender } = render(<ProviderCatalog {...props} query="trae" />);
    expect(document.querySelectorAll("[data-group]").length).toBe(0);
    expect(screen.queryByText("国内应用")).toBeNull();
    rerender(<ProviderCatalog {...props} query="anthropic" />);
    expect(screen.getByText("Anthropic")).toBeTruthy();
    expect(document.querySelector('[data-group="国外订阅"]')).toBeNull();
    expect(screen.queryByText("免密免费通道")).toBeNull();
  });
});

describe("OfmChannelCard", () => {
  it("distinguishes a zero balance from a failed balance query and wires the action buttons", () => {
    const onAdd = vi.fn();
    const onBalance = vi.fn();
    const onClaim = vi.fn();
    const onManageAccounts = vi.fn();
    const onManageModels = vi.fn();
    const provider = {
      status: { id: "lobsterai" as const, accounts: { total: 2, enabled: 2 }, models: { total: 19, disabled: 0 }, closed: false },
      accounts: [
        { id: "a", provider: "lobsterai", nickname: "Alice", enabled: true },
        { id: "b", provider: "lobsterai", nickname: "Bob", enabled: true },
      ],
    };
    const balance: OfmCreditsBalanceResult = {
      ok: true,
      provider: "lobsterai",
      accounts: [
        { accountId: "a", nickname: "Alice", balance: { total: 0, expiredTotal: 0, packages: [] } },
        { accountId: "b", nickname: "Bob", balance: null, error: "token expired" },
      ],
    };
    render(
      <OfmChannelCard
        meta={lobsterMeta}
        provider={provider}
        available
        preview={false}
        zh
        balance={balance}
        notice={undefined}
        busyAction={undefined}
        onAdd={onAdd}
        onBalance={onBalance}
        onClaim={onClaim}
        onManageAccounts={onManageAccounts}
        onManageModels={onManageModels}
      />,
    );
    expect(screen.getByText("0 积分")).toBeTruthy();
    expect(screen.getByText("查询失败：token expired")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /增加账号/ }));
    fireEvent.click(screen.getByRole("button", { name: /刷新余额/ }));
    fireEvent.click(screen.getByRole("button", { name: /一键领取/ }));
    fireEvent.click(screen.getByRole("button", { name: /管理账号/ }));
    fireEvent.click(screen.getByRole("button", { name: /管理模型/ }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onBalance).toHaveBeenCalledTimes(1);
    expect(onClaim).toHaveBeenCalledTimes(1);
    expect(onManageAccounts).toHaveBeenCalledTimes(1);
    expect(onManageModels).toHaveBeenCalledTimes(1);
  });

  it("disables balance and claim buttons with an explanation when no account is connected", () => {
    const provider = emptyProvider("trae");
    render(
      <OfmChannelCard
        meta={traeMeta}
        provider={provider}
        available
        preview={false}
        zh
        balance={undefined}
        notice={undefined}
        busyAction={undefined}
        onAdd={() => {}}
        onBalance={() => {}}
        onClaim={() => {}}
        onManageAccounts={() => {}}
        onManageModels={() => {}}
      />,
    );
    const balance = screen.getByRole("button", { name: /刷新余额/ }) as HTMLButtonElement;
    const claim = screen.getByRole("button", { name: /一键领取/ }) as HTMLButtonElement;
    const add = screen.getByRole("button", { name: /增加账号/ }) as HTMLButtonElement;
    expect(balance.disabled).toBe(true);
    expect(claim.disabled).toBe(true);
    expect(add.disabled).toBe(false);
    expect(balance.title).toContain("请先增加账号");
    expect(screen.getByText(/请先增加账号/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /管理账号/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: /管理模型/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables account and model management entries in preview mode", () => {
    render(
      <OfmChannelCard
        meta={traeMeta}
        provider={emptyProvider("trae")}
        available
        preview
        zh
        balance={undefined}
        notice={undefined}
        busyAction={undefined}
        onAdd={() => {}}
        onBalance={() => {}}
        onClaim={() => {}}
        onManageAccounts={() => {}}
        onManageModels={() => {}}
      />,
    );
    expect((screen.getByRole("button", { name: /管理账号/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /管理模型/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("OfmAppsPanel", () => {
  it("loads status, refreshes balances and summarizes claimed token and credit units separately", async () => {
    const accounts = [{ id: "acc-1", provider: "lobsterai", nickname: "Alice", enabled: true }];
    const snapshot: OfmAppsSnapshot = {
      ok: true,
      available: true,
      version: "3.1.3",
      freeModels: 7,
      totalModels: 7,
      syncedModels: 0,
      synced: false,
      providers: OFM_APP_METAS.map((meta) => meta.id === "lobsterai"
        ? { status: { id: meta.id, accounts: { total: 1, enabled: 1 }, models: { total: 19, disabled: 0 }, closed: false }, accounts }
        : emptyProvider(meta.id)),
    };
    const balance: OfmCreditsBalanceResult = {
      ok: true,
      provider: "lobsterai",
      accounts: [{ accountId: "acc-1", nickname: "Alice", balance: { total: 100, expiredTotal: 0, packages: [] } }],
    };
    const claim: OfmClaimAllResult = {
      ok: true,
      provider: "lobsterai",
      results: [{ accountId: "acc-1", nickname: "Alice", kind: "claimed", credit: 100, unit: "credit" }],
      summary: { claimed: 1, totalCredit: 100, alreadyClaimed: 0, inactive: 0, failed: 0, coversToday: 1, totalByUnit: { token: 1_500_000, credit: 100 } },
    };
    const sync: OfmSyncModelsResult = { ok: true, models: 7, freeModels: 7, message: "已同步 7 个模型" };
    const { client, command } = fakeClient({
      "models.apps.status": () => snapshot,
      "models.apps.balance": (input) => ({ ...balance, force: (input as { force?: boolean }).force }),
      "models.apps.claimAll": () => claim,
      "models.apps.sync": () => sync,
      "models.apps.account.add": (): OfmAccountAddResult => ({ ok: true, provider: "trae", accountId: "new", loginUrl: "https://example.test/login", loginMode: "url" }),
    });
    const onSynced = vi.fn();
    render(<OfmAppsPanel client={client} zh query="" preview={false} onSynced={onSynced} />);

    const card = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-provider="lobsterai"]');
      expect(element).toBeTruthy();
      return element!;
    });
    expect(await screen.findByText("运行中")).toBeTruthy();
    expect(within(card).getByText("Alice")).toBeTruthy();
    expect(within(card).getByText("余额未刷新")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: /刷新余额/ }));
    expect(await within(card).findByText("100 积分")).toBeTruthy();
    expect(command).toHaveBeenCalledWith("models.apps.balance", { provider: "lobsterai", force: true });

    fireEvent.click(within(card).getByRole("button", { name: /一键领取/ }));
    const summary = await within(card).findByText(/一键领取完成/);
    expect(summary.textContent).toContain("1.5M Token");
    expect(summary.textContent).toContain("+100 积分");
    expect(command).toHaveBeenCalledWith("models.apps.claimAll", { provider: "lobsterai" });

    fireEvent.click(screen.getByRole("button", { name: /同步模型/ }));
    expect(await screen.findByText("已同步 7 个模型")).toBeTruthy();
    expect(command).toHaveBeenCalledWith("models.apps.sync", {});
    expect(onSynced).toHaveBeenCalledTimes(1);
  });

  it("shows the unavailable state with a retry action when the service cannot start", async () => {
    const { client } = fakeClient({
      "models.apps.status": () => ({ ok: false, available: false, message: "未找到内置的 OFM 服务", freeModels: 0, totalModels: 0, syncedModels: 0, synced: false, providers: [] }),
    });
    render(<OfmAppsPanel client={client} zh query="" preview={false} />);
    expect(await screen.findByText("OFM 服务暂不可用")).toBeTruthy();
    expect(screen.getByText("未找到内置的 OFM 服务")).toBeTruthy();
    const syncButton = screen.getByRole("button", { name: /同步模型/ }) as HTMLButtonElement;
    expect(syncButton.disabled).toBe(true);
  });

  it("opens account management, confirms removal and updates the card counts", async () => {
    let accounts = [{ id: "acc-1", provider: "lobsterai", nickname: "Alice", enabled: true }];
    const buildSnapshot = (): OfmAppsSnapshot => ({
      ok: true,
      available: true,
      version: "3.1.3",
      freeModels: 7,
      totalModels: 7,
      syncedModels: 0,
      synced: false,
      providers: OFM_APP_METAS.map((meta) => meta.id === "lobsterai"
        ? { status: { id: meta.id, accounts: { total: accounts.length, enabled: accounts.length }, models: { total: 19, disabled: 0 }, closed: false }, accounts }
        : emptyProvider(meta.id)),
    });
    const { client, command } = fakeClient({
      "models.apps.status": () => buildSnapshot(),
      "models.apps.account.remove": () => {
        accounts = [];
        return { ok: true };
      },
    });
    render(<OfmAppsPanel client={client} zh query="" preview={false} />);
    const card = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-provider="lobsterai"]');
      expect(element).toBeTruthy();
      return element!;
    });
    await screen.findByText("运行中");
    fireEvent.click(within(card).getByRole("button", { name: /管理账号/ }));
    const dialog = await screen.findByRole("dialog", { name: /管理账号/ });
    expect(within(dialog).getByText("Alice")).toBeTruthy();
    expect(within(dialog).getByText("余额未刷新")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: /删除/ }));
    expect(within(dialog).getByText(/确认删除 Alice/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /确认删除/ }));
    expect(await within(dialog).findByText(/已删除账号 Alice/)).toBeTruthy();
    expect(command).toHaveBeenCalledWith("models.apps.account.remove", { provider: "lobsterai", accountId: "acc-1" });
    await waitFor(() => expect(within(dialog).getByText("暂无可管理的账号")).toBeTruthy());
    expect(within(card).getByRole("button", { name: /管理账号 · 0/ })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("manages OFM models with search, filters, switches, restore and automatic sync", async () => {
    let models: OfmAppModel[] = [
      { id: "m1", name: "Model One", disabled: false, dead: false, isFree: true },
      { id: "m2", name: "Model Two", disabled: true, dead: false },
      { id: "m3", name: "Model Dead", disabled: false, dead: true },
    ];
    const snapshot: OfmAppsSnapshot = {
      ok: true,
      available: true,
      version: "3.1.3",
      freeModels: 7,
      totalModels: 7,
      syncedModels: 7,
      synced: true,
      providers: OFM_APP_METAS.map((meta) => meta.id === "trae"
        ? { status: { id: meta.id, accounts: { total: 0, enabled: 0 }, models: { total: models.length, disabled: models.filter((model) => model.disabled).length }, closed: false }, accounts: [] }
        : emptyProvider(meta.id)),
    };
    const { client, command } = fakeClient({
      "models.apps.status": () => snapshot,
      "models.apps.sync": () => ({ ok: true, models: 7, freeModels: 7, message: "已同步 7 个模型" }),
      "models.apps.models.list": () => ({ ok: true, provider: "trae", models: [...models], maxContext: { on: false, overriddenByEnv: false } }),
      "models.apps.models.setDisabled": (input) => {
        const request = input as { modelId: string; disabled: boolean };
        models = models.map((model) => model.id === request.modelId ? { ...model, disabled: request.disabled } : model);
        return { ok: true, provider: "trae", disabledModels: {} };
      },
      "models.apps.models.clearDead": (input) => {
        const request = input as { modelId: string };
        models = models.map((model) => model.id === request.modelId ? { ...model, dead: false } : model);
        return { ok: true, provider: "trae", deadModels: models.filter((model) => model.dead).map((model) => model.id) };
      },
      "models.apps.models.setAllDisabled": (input) => {
        const request = input as { disabled: boolean };
        models = models.map((model) => ({ ...model, disabled: request.disabled }));
        return { ok: true, provider: "trae", disabledModels: {} };
      },
      "models.apps.models.maxContext": (input) => {
        const request = input as { on: boolean };
        return { ok: true, provider: "trae", maxContext: { on: request.on, overriddenByEnv: false } };
      },
    });
    render(<OfmAppsPanel client={client} zh query="" preview={false} />);
    const card = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-provider="trae"]');
      expect(element).toBeTruthy();
      return element!;
    });
    await screen.findByText("运行中");
    fireEvent.click(within(card).getByRole("button", { name: /管理模型/ }));
    const dialog = await screen.findByRole("dialog", { name: /管理模型/ });
    expect(await within(dialog).findByText("Model One")).toBeTruthy();
    expect(within(dialog).getByText("Model Dead")).toBeTruthy();

    fireEvent.change(within(dialog).getByRole("textbox", { name: "搜索模型" }), { target: { value: "dead" } });
    expect(within(dialog).queryByText("Model One")).toBeNull();
    expect(within(dialog).getByText("Model Dead")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /清空搜索/ }));
    const filterGroup = within(dialog).getByRole("group", { name: "按模型状态筛选" });
    fireEvent.click(within(filterGroup).getByRole("button", { name: /^已停用/ }));
    expect(within(dialog).getByText("Model Two")).toBeTruthy();
    expect(within(dialog).queryByText("Model One")).toBeNull();
    fireEvent.click(within(filterGroup).getByRole("button", { name: /^全部/ }));

    const switchOne = within(dialog).getByRole("switch", { name: "停用 Model One" });
    expect(switchOne.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(switchOne);
    await waitFor(() => expect(command).toHaveBeenCalledWith("models.apps.models.setDisabled", { provider: "trae", modelId: "m1", disabled: true }));
    expect(await within(dialog).findByRole("switch", { name: "启用 Model One" })).toBeTruthy();
    await waitFor(() => expect(command).toHaveBeenCalledWith("models.apps.sync", {}));

    fireEvent.click(within(dialog).getByRole("button", { name: /恢复显示/ }));
    await waitFor(() => expect(command).toHaveBeenCalledWith("models.apps.models.clearDead", { provider: "trae", modelId: "m3" }));
    expect(await within(dialog).findByRole("switch", { name: "停用 Model Dead" })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: /全部停用/ }));
    expect(within(dialog).getByText(/确认停用 Trae 的全部模型/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /确认停用/ }));
    await waitFor(() => expect(command).toHaveBeenCalledWith("models.apps.models.setAllDisabled", { provider: "trae", disabled: true }));
    expect(await within(dialog).findByRole("switch", { name: "启用 Model One" })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: /全部启用/ }));
    await waitFor(() => expect(command).toHaveBeenCalledWith("models.apps.models.setAllDisabled", { provider: "trae", disabled: false }));
    expect(await within(dialog).findByRole("switch", { name: "停用 Model One" })).toBeTruthy();

    const maxSwitch = within(dialog).getByRole("switch", { name: "最大上下文模式" });
    expect(maxSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(maxSwitch);
    await waitFor(() => expect(command).toHaveBeenCalledWith("models.apps.models.maxContext", { provider: "trae", on: true }));
    await waitFor(() => expect(within(dialog).getByRole("switch", { name: "最大上下文模式" }).getAttribute("aria-checked")).toBe("true"));
  });
});