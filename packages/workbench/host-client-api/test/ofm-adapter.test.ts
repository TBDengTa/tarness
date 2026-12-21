import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createOfmAppsService, ofmChannelModel } from "../src/ofm-adapter.js";
import type { HostModelsService } from "../src/services.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../");
const bundledRoot = join(repoRoot, "vendor", "our-free-model");

test("OFM channel models carry reasoning efforts and context metadata for the composer", () => {
  const doubao = ofmChannelModel("trae/Doubao-Seed-Code", {
    id: "trae/Doubao-Seed-Code",
    name: "Doubao-Seed-Code",
    context_window: 200000,
    max_tokens: 32000,
    x_ofm_capabilities: ["chat", "vision"],
    reasoning: {
      efforts: [{ id: "light", canonical: "low" }, { id: "high", canonical: "high" }],
      openai_efforts: ["low", "high"],
      default: "high",
    },
  });
  assert.equal(doubao.reasoning, true);
  assert.equal(doubao.contextWindow, 200000);
  assert.equal(doubao.maxTokens, 32000);
  assert.equal(doubao.image, true);
  assert.deepEqual(doubao.thinkingConfig?.efforts, ["low", "high"]);
  assert.equal(doubao.thinkingConfig?.defaultLevel, "high");
  assert.equal(doubao.thinkingConfig?.requiresEffort, true);

  const deepseek = ofmChannelModel("trae/DeepSeek-V4-Flash", {
    id: "trae/DeepSeek-V4-Flash",
    x_ofm_capabilities: ["chat"],
  });
  assert.equal(deepseek.reasoning, false);
  assert.equal(deepseek.thinkingConfig, undefined);
});

test("OFM adapter reports unavailable without throwing when the bundled runtime is missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ofm-missing-"));
  const service = createOfmAppsService({ root: join(dir, "missing-ofm"), dataDir: join(dir, "data") });
  try {
    const status = await service.status({} as HostModelsService);
    assert.equal(status.ok, false);
    assert.equal(status.available, false);
    assert.match(status.message ?? "", /未找到|not found/i);
    const sync = await service.syncModels({} as HostModelsService);
    assert.equal(sync.ok, false);
  } finally {
    await service.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("OFM adapter starts the bundled sidecar, reads status and syncs models into a managed provider", async (t) => {
  if (!existsSync(join(bundledRoot, "packages", "standalone", "cli.mjs"))) {
    t.skip("vendor/our-free-model is not present");
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "ofm-adapter-"));
  let saved: Record<string, unknown> | undefined;
  const base = {
    get: async () => ({
      providers: saved ? [{ id: "our-free-model", models: saved.models }] : [],
    }),
    upsertProvider: async (input: Record<string, unknown>) => {
      saved = input;
      return { applied: true, message: "saved" };
    },
  } as unknown as HostModelsService;
  const service = createOfmAppsService({ root: bundledRoot, dataDir: dir, startTimeoutMs: 25_000 });
  try {
    const status = await service.status(base);
    assert.equal(status.ok, true, status.message);
    assert.equal(status.available, true);
    assert.ok((status.version ?? "").length > 0);
    assert.equal(status.freeModels, 0);
    assert.equal(status.providers.length, 8);
    assert.deepEqual(status.providers.map((item) => item.status.id), ["lobsterai", "qoder", "qodercn", "trae", "loomy", "raccoon", "minimax", "zcode"]);
    assert.equal(status.synced, false);
    for (const provider of status.providers) {
      assert.equal(provider.accounts.length, 0);
      assert.equal(provider.status.accounts.total, 0);
    }

    const balance = await service.balance({ provider: "lobsterai", force: false });
    assert.equal(balance.ok, true, balance.message);
    assert.equal(balance.provider, "lobsterai");
    assert.deepEqual(balance.accounts, []);
    assert.ok(typeof balance.windowDays === "number");

    const claim = await service.claimAll({ provider: "lobsterai" });
    assert.equal(claim.ok, true, claim.message);
    assert.deepEqual(claim.results, []);
    assert.equal(claim.summary.claimed, 0);
    assert.deepEqual(claim.summary.totalByUnit, { token: 0, credit: 0 });

    const listedModels = await service.listModels({ provider: "trae" });
    assert.equal(listedModels.ok, true, listedModels.message);
    assert.ok(listedModels.models.length >= 1);
    assert.equal(typeof listedModels.maxContext?.on, "boolean");
    const target = listedModels.models[0]!;
    const initialMaxContext = listedModels.maxContext?.on === true;

    const disabled = await service.setModelDisabled({ provider: "trae", modelId: target.id, disabled: true });
    assert.equal(disabled.ok, true, disabled.message);
    assert.equal(disabled.disabledModels?.[target.id], true);
    const listedDisabled = await service.listModels({ provider: "trae" });
    assert.equal(listedDisabled.models.find((model) => model.id === target.id)?.disabled, true);
    const enabled = await service.setModelDisabled({ provider: "trae", modelId: target.id, disabled: false });
    assert.equal(enabled.ok, true, enabled.message);
    assert.notEqual(enabled.disabledModels?.[target.id], true);

    const allOff = await service.setAllModelsDisabled({ provider: "trae", disabled: true });
    assert.equal(allOff.ok, true, allOff.message);
    const allOffList = await service.listModels({ provider: "trae" });
    assert.equal(allOffList.models.find((model) => model.id === target.id)?.disabled, true);
    const allOn = await service.setAllModelsDisabled({ provider: "trae", disabled: false });
    assert.equal(allOn.ok, true, allOn.message);
    const allOnList = await service.listModels({ provider: "trae" });
    assert.equal(allOnList.models.find((model) => model.id === target.id)?.disabled, false);

    const clearDead = await service.clearDeadModels({ provider: "trae", modelId: target.id });
    assert.equal(clearDead.ok, true, clearDead.message);
    assert.equal(clearDead.deadModels?.includes(target.id), false);
    const clearDeadInvalid = await service.clearDeadModels({ provider: "trae", modelId: "   " });
    assert.equal(clearDeadInvalid.ok, false);

    const maxContextOn = await service.setMaxContext({ provider: "trae", on: !initialMaxContext });
    assert.equal(maxContextOn.ok, true, maxContextOn.message);
    assert.equal(maxContextOn.maxContext?.on, !initialMaxContext);
    const maxContextRestored = await service.setMaxContext({ provider: "trae", on: initialMaxContext });
    assert.equal(maxContextRestored.ok, true, maxContextRestored.message);
    assert.equal(maxContextRestored.maxContext?.on, initialMaxContext);
    const maxContextUnsupported = await service.setMaxContext({ provider: "qoder", on: true });
    assert.equal(maxContextUnsupported.ok, false);

    const created = await service.addAccount({ provider: "lobsterai" });
    assert.equal(created.ok, true, created.message);
    assert.ok(created.accountId);
    const beforeDelete = await service.status(base);
    assert.equal(beforeDelete.providers.find((item) => item.status.id === "lobsterai")?.accounts.some((account) => account.id === created.accountId), true);
    const removed = await service.removeAccount({ provider: "lobsterai", accountId: created.accountId! });
    assert.equal(removed.ok, true, removed.message);
    const afterDelete = await service.status(base);
    assert.equal(afterDelete.providers.find((item) => item.status.id === "lobsterai")?.accounts.some((account) => account.id === created.accountId), false);
    assert.equal(afterDelete.providers.find((item) => item.status.id === "lobsterai")?.status.accounts.total, 0);

    const sync = await service.syncModels(base);
    if (sync.ok) {
      // A machine with a signed-in domestic app account syncs only channel models.
      assert.ok(sync.models >= 1);
      assert.equal(sync.freeModels, 0);
      assert.ok(saved);
      assert.equal(saved.id, "our-free-model");
      assert.equal(saved.local, true);
      assert.match(String(saved.endpointUrl), /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
      const auth = saved.auth as { type?: string; apiKey?: string };
      assert.equal(auth.type, "api-key");
      assert.ok((auth.apiKey ?? "").length >= 16);
      const models = saved.models as Array<{ id: string }>;
      assert.equal(models.length, sync.models);
      assert.equal(models.some((model) => /free/i.test(model.id)), false);

      const after = await service.status(base);
      assert.equal(after.synced, true);
      assert.equal(after.syncedModels, models.length);

      // A restarted sidecar gets a new loopback port; ensureManaged repoints an existing provider.
      let healed: Record<string, unknown> | undefined;
      const staleBase = {
        get: async () => ({ providers: [{ id: "our-free-model", endpointUrl: "http://127.0.0.1:1/v1", models: [] }] }),
        upsertProvider: async (input: Record<string, unknown>) => {
          healed = input;
          return { applied: true, message: "healed" };
        },
      } as unknown as HostModelsService;
      await service.ensureManaged(staleBase);
      assert.ok(healed);
      assert.equal(healed.endpointUrl, saved.endpointUrl);
      assert.equal(((healed.models as Array<unknown>) ?? []).length, sync.models);
    } else {
      assert.equal(sync.models, 0);
      assert.equal(sync.freeModels, 0);
      assert.match(sync.message ?? "", /登录|账号|渠道|sign in to a channel/i);
      assert.equal(saved, undefined);
    }
  } finally {
    await service.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});