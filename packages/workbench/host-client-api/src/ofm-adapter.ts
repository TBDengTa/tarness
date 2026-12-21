import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  OfmAccountAddInput,
  OfmAccountAddResult,
  OfmAccountRemoveInput,
  OfmAccountRemoveResult,
  OfmAppAccount,
  OfmAppModel,
  OfmAppModelClearDeadInput,
  OfmAppModelClearDeadResult,
  OfmAppModelMaxContextInput,
  OfmAppModelMaxContextResult,
  OfmAppModelsListInput,
  OfmAppModelsListResult,
  OfmAppModelSetAllDisabledInput,
  OfmAppModelSetAllDisabledResult,
  OfmAppModelSetDisabledInput,
  OfmAppModelSetDisabledResult,
  OfmAppProviderId,
  OfmAppProviderSnapshot,
  OfmAppProviderStatus,
  OfmAppsSnapshot,
  OfmMaxContextState,
  OfmModelCatalogInfo,
  OfmClaimAllInput,
  OfmClaimAllResult,
  OfmClaimOutcome,
  OfmClaimSummary,
  OfmCreditBalance,
  OfmCreditPackage,
  OfmCreditsBalanceInput,
  OfmCreditsBalanceResult,
  OfmLoginPollInput,
  OfmLoginPollResult,
  OfmSmsSendInput,
  OfmSmsSendResult,
  OfmSmsSubmitInput,
  OfmSmsSubmitResult,
  OfmSyncModelsResult,
  ModelConfigThinkingEffort,
  ModelProviderModelInput,
  ModelProviderUpsertInput,
  ModelThinkingConfig,
} from "@tarness/client-contract";
import type { HostModelsService } from "./services.js";
import { hostText } from "./locale.js";

export const OFM_APP_PROVIDER_IDS: ReadonlyArray<OfmAppProviderId> = [
  "lobsterai", "qoder", "qodercn", "trae", "loomy", "raccoon", "minimax", "zcode",
];

export const OFM_MANAGED_PROVIDER_ID = "our-free-model";

const PROVIDER_SET = new Set<string>(OFM_APP_PROVIDER_IDS);

type FetchLike = typeof fetch;
type SpawnLike = typeof nodeSpawn;

export interface OfmAppsOptions {
  /** Explicit vendor/our-free-model root (tests or custom deployments). */
  readonly root?: string;
  /** OFM standalone data directory. Defaults to ~/.tarness/our-free-model. */
  readonly dataDir?: string;
  /** Fixed loopback port; otherwise a free port is picked per start. */
  readonly port?: number;
  readonly fetch?: FetchLike;
  readonly spawn?: SpawnLike;
  /** Executable used to run the OFM standalone CLI. Defaults to process.execPath. */
  readonly nodeExecutable?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly startTimeoutMs?: number;
  readonly rpcTimeoutMs?: number;
}

interface SidecarReady {
  readonly baseUrl: string;
  readonly key: string;
  readonly version?: string;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : undefined;
}

function asArray(value: unknown): ReadonlyArray<unknown> {
  return Array.isArray(value) ? value : [];
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function numberOf(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function boolOf(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function providerOf(value: unknown): OfmAppProviderId {
  if (typeof value === "string" && PROVIDER_SET.has(value)) return value as OfmAppProviderId;
  throw new Error(hostText("不支持的 OFM 渠道。", "Unsupported domestic app provider."));
}

function cleanRpcMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  const record = asRecord(error);
  const message = textOf(record?.message) ?? textOf(record?.error);
  return message ?? hostText("OFM 服务返回了无法解析的错误。", "The domestic app service returned an unreadable error.");
}

/** One signed-in channel model with the metadata the composer needs for thinking controls. */
export interface OfmChannelModel {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly image?: boolean;
  readonly reasoning: boolean;
  readonly thinkingConfig?: ModelThinkingConfig;
}

const OFM_THINKING_EFFORTS: ReadonlyArray<ModelConfigThinkingEffort> = [
  "minimal", "low", "medium", "high", "xhigh", "max",
];

export function ofmChannelModel(id: string, record: JsonRecord | undefined): OfmChannelModel {
  if (!record) return { id, reasoning: false };
  const name = textOf(record.name);
  const contextRaw = numberOf(record.context_window ?? record.contextWindow ?? record.maxContextWindow);
  const maxRaw = numberOf(record.max_tokens ?? record.maxTokens ?? record.maxOutput ?? record.maxOutputTokens);
  const input = asArray(record.input).filter((item): item is string => typeof item === "string");
  const capabilities = asArray(record.x_ofm_capabilities).filter((item): item is string => typeof item === "string");
  const modalities = asArray(record.inputModalities).filter((item): item is string => typeof item === "string");
  const image = record.vision === true
    || input.includes("image")
    || capabilities.includes("vision")
    || modalities.includes("image");

  const reasoningRecord = asRecord(record.reasoning);
  const declared = asArray(reasoningRecord?.efforts ?? record.x_ofm_efforts ?? record.efforts);
  const declaredIds = declared.flatMap((entry) => {
    if (typeof entry === "string") return [entry];
    const item = asRecord(entry);
    const canonical = textOf(item?.canonical);
    const ownId = textOf(item?.id);
    return canonical !== undefined ? [canonical, ...(ownId === undefined ? [] : [ownId])] : ownId === undefined ? [] : [ownId];
  });
  const openAiEfforts = asArray(reasoningRecord?.openai_efforts ?? record.x_ofm_openai_efforts)
    .filter((item): item is string => typeof item === "string");
  const candidates = openAiEfforts.length > 0 ? openAiEfforts : declaredIds;
  const efforts = OFM_THINKING_EFFORTS.filter((level) => candidates.includes(level));
  const reasoning = record.reasoning === true || reasoningRecord !== undefined || efforts.length > 0;

  let thinkingConfig: ModelThinkingConfig | undefined;
  if (efforts.length > 0) {
    const defaultRaw = textOf(reasoningRecord?.default)
      ?? textOf(reasoningRecord?.effortDefault)
      ?? textOf(record.x_ofm_effort_default)
      ?? textOf(record.effortDefault);
    const defaultLevel = defaultRaw !== undefined && efforts.includes(defaultRaw as ModelConfigThinkingEffort)
      ? defaultRaw as ModelConfigThinkingEffort
      : undefined;
    const canDisable = declaredIds.some((level) => level === "off" || level === "disabled") || openAiEfforts.includes("off");
    thinkingConfig = {
      mode: "effort",
      efforts,
      ...(defaultLevel === undefined ? {} : { defaultLevel }),
      ...(canDisable ? {} : { requiresEffort: true }),
    };
  }
  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(contextRaw > 0 ? { contextWindow: Math.trunc(contextRaw) } : {}),
    ...(maxRaw > 0 ? { maxTokens: Math.trunc(maxRaw) } : {}),
    ...(image ? { image: true } : {}),
    reasoning,
    ...(thinkingConfig === undefined ? {} : { thinkingConfig }),
  };
}

class OfmSidecar {
  readonly #options: OfmAppsOptions;
  #child: ChildProcess | undefined;
  #ready: SidecarReady | undefined;
  #starting: Promise<SidecarReady> | undefined;
  #stderrTail = "";
  #disposed = false;
  #exitHook: (() => void) | undefined;

  constructor(options: OfmAppsOptions) {
    this.#options = options;
  }

  get fetchImpl(): FetchLike {
    return this.#options.fetch ?? globalThis.fetch;
  }

  get rpcTimeoutMs(): number {
    return this.#options.rpcTimeoutMs ?? 60_000;
  }

  async ensureReady(): Promise<SidecarReady> {
    if (this.#disposed) throw new Error(hostText("OFM 服务已停止。", "The domestic app service has stopped."));
    if (this.#ready) return this.#ready;
    if (this.#starting) return this.#starting;
    this.#starting = this.#start().finally(() => { this.#starting = undefined; });
    return this.#starting;
  }

  async rpc<T = unknown>(method: string, payload: JsonRecord = {}): Promise<T> {
    const ready = await this.ensureReady();
    let response: Response;
    try {
      response = await this.fetchImpl(`${ready.baseUrl}/api/management/channels/rpc`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ready.key}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ method, payload }),
        signal: AbortSignal.timeout(this.rpcTimeoutMs),
      });
    } catch (error) {
      throw new Error(hostText(`无法连接 OFM 服务：${cleanRpcMessage(error)}`, `Could not reach the domestic app service: ${cleanRpcMessage(error)}`));
    }
    const text = await response.text();
    let envelope: JsonRecord | undefined;
    try {
      envelope = asRecord(JSON.parse(text));
    } catch {
      envelope = undefined;
    }
    if (!response.ok) {
      const message = cleanRpcMessage(envelope?.error) ?? `HTTP ${response.status}`;
      throw new Error(message);
    }
    if (!envelope) throw new Error(hostText("OFM 服务返回了非 JSON 响应。", "The domestic app service returned a non-JSON response."));
    if (envelope.ok === false) throw new Error(cleanRpcMessage(envelope.error));
    return (envelope.value === undefined ? envelope : envelope.value) as T;
  }

  async fetchModels(): Promise<{
    readonly ids: ReadonlyArray<string>;
    readonly freeIds: ReadonlyArray<string>;
    readonly models: ReadonlyArray<OfmChannelModel>;
  }> {
    const ready = await this.ensureReady();
    let response: Response;
    try {
      response = await this.fetchImpl(`${ready.baseUrl}/v1/models`, {
        headers: { Authorization: `Bearer ${ready.key}`, Accept: "application/json" },
        signal: AbortSignal.timeout(Math.min(this.rpcTimeoutMs, 20_000)),
      });
    } catch (error) {
      throw new Error(hostText(`无法读取 OFM 模型列表：${cleanRpcMessage(error)}`, `Could not read domestic app models: ${cleanRpcMessage(error)}`));
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = asRecord(await response.json());
    const rows = asArray(body?.data).map((row) => {
      if (typeof row === "string") return { id: row, ownedBy: undefined as string | undefined, record: undefined as JsonRecord | undefined };
      const record = asRecord(row);
      return { id: textOf(record?.id), ownedBy: textOf(record?.owned_by), record };
    }).filter((row): row is { id: string; ownedBy: string | undefined; record: JsonRecord | undefined } => row.id !== undefined);
    const isFree = (row: { id: string; ownedBy: string | undefined }): boolean =>
      row.ownedBy === "our-free-model" || /-free$/u.test(row.id) || /^combo:.*-free$/u.test(row.id);
    const freeIds = rows.filter(isFree).map((row) => row.id);
    // Keyless free lanes are intentionally not offered: only models backed by a
    // signed-in domestic app account are exposed to Tarness.
    const models = rows.filter((row) => !isFree(row)).map((row) => ofmChannelModel(row.id, row.record));
    const ids = models.map((model) => model.id);
    return { ids, freeIds, models };
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    this.#ready = undefined;
    const child = this.#child;
    this.#child = undefined;
    if (this.#exitHook) {
      process.removeListener("exit", this.#exitHook);
      this.#exitHook = undefined;
    }
    if (child && child.exitCode === null) {
      try { child.kill(); } catch { /* already gone */ }
    }
  }

  async #start(): Promise<SidecarReady> {
    const root = this.#resolveRoot();
    if (!root) {
      throw new Error(hostText(
        "未找到内置的OFM 服务（vendor/our-free-model）。",
        "The bundled domestic app service (vendor/our-free-model) was not found.",
      ));
    }
    const cliPath = join(root, "packages", "standalone", "cli.mjs");
    const dataDir = resolve(this.#options.dataDir ?? this.#options.env?.TARNESS_OFM_DATA ?? process.env.TARNESS_OFM_DATA ?? join(homedir(), ".tarness", "our-free-model"));
    await mkdir(dataDir, { recursive: true });
    const port = this.#options.port ?? await findFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...this.#options.env,
    };
    const nodeExecutable = this.#resolveNodeExecutable(root);
    if (process.versions.electron && nodeExecutable === process.execPath) {
      childEnv.ELECTRON_RUN_AS_NODE = "1";
    }
    this.#stderrTail = "";
    const spawnImpl = this.#options.spawn ?? nodeSpawn;
    const child = spawnImpl(nodeExecutable, [
      cliPath,
      "--port", String(port),
      "--data-dir", dataDir,
      "--no-refresh",
      "--no-lan",
    ], {
      cwd: root,
      env: childEnv,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    this.#child = child;
    child.stderr?.on("data", (chunk: Buffer | string) => {
      this.#stderrTail = `${this.#stderrTail}${String(chunk)}`.slice(-2000);
    });
    child.once("error", (error) => {
      if (this.#child === child) {
        this.#child = undefined;
        this.#ready = undefined;
      }
      this.#stderrTail = `${this.#stderrTail}\n${cleanRpcMessage(error)}`.trim().slice(-2000);
    });
    child.once("exit", () => {
      if (this.#child === child) {
        this.#child = undefined;
        this.#ready = undefined;
      }
    });
    if (this.#exitHook) process.removeListener("exit", this.#exitHook);
    this.#exitHook = () => {
      try {
        if (this.#child && this.#child.exitCode === null) this.#child.kill();
      } catch { /* best effort on process exit */ }
    };
    process.once("exit", this.#exitHook);

    const timeoutMs = this.#options.startTimeoutMs ?? 40_000;
    const deadline = Date.now() + timeoutMs;
    let healthy = false;
    let version: string | undefined;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        this.#killChild();
        throw new Error(hostText(
          `OFM 服务启动失败：${this.#stderrTail.trim().split(/\r?\n/u).slice(-2).join(" ") || `exit ${child.exitCode}`}`,
          `The domestic app service failed to start: ${this.#stderrTail.trim().split(/\r?\n/u).slice(-2).join(" ") || `exit ${child.exitCode}`}`,
        ));
      }
      try {
        const response = await this.fetchImpl(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          const health = asRecord(await response.json());
          if (health && health.ok !== false) {
            version = textOf(health.version);
            healthy = true;
            break;
          }
        }
      } catch {
        // Not listening yet; keep polling until the deadline.
      }
      await delay(150);
    }
    if (!healthy) {
      this.#killChild();
      throw new Error(hostText("启动 OFM 服务超时，请稍后重试。", "Timed out starting the domestic app service; try again."));
    }
    const key = await this.#readForwardKey(dataDir, deadline);
    if (!key) {
      this.#killChild();
      throw new Error(hostText("OFM 服务未生成访问密钥。", "The domestic app service did not produce an access key."));
    }
    this.#ready = { baseUrl, key, ...(version ? { version } : {}) };
    return this.#ready;
  }

  #killChild(): void {
    const child = this.#child;
    this.#child = undefined;
    this.#ready = undefined;
    if (child && child.exitCode === null) {
      try { child.kill(); } catch { /* ignore */ }
    }
    if (this.#exitHook) {
      process.removeListener("exit", this.#exitHook);
      this.#exitHook = undefined;
    }
  }

  async #readForwardKey(dataDir: string, deadline: number): Promise<string | undefined> {
    const settingsPath = join(dataDir, "settings.json");
    for (;;) {
      try {
        const settings = asRecord(JSON.parse(await readFile(settingsPath, "utf8")));
        const existing = textOf(settings?.forwardKey);
        if (existing) return existing;
        // settings.json exists without a key: write one without disturbing siblings.
        const next = { ...(settings ?? {}), forwardKey: randomBytes(24).toString("hex") };
        await writeFile(settingsPath, JSON.stringify(next, null, 2), "utf8");
        return next.forwardKey;
      } catch {
        // The service writes settings.json shortly after binding its port.
      }
      if (Date.now() >= deadline) return undefined;
      await delay(120);
    }
  }

  #resolveRoot(): string | undefined {
    if (this.#options.root) {
      return existsSync(join(this.#options.root, "packages", "standalone", "cli.mjs")) ? this.#options.root : undefined;
    }
    const candidates: Array<string | undefined> = [this.#options.env?.TARNESS_OFM_DIR, process.env.TARNESS_OFM_DIR];
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath) {
      candidates.push(join(resourcesPath, "our-free-model"), join(resourcesPath, "vendor", "our-free-model"));
    }
    let cursor = process.cwd();
    for (let depth = 0; depth < 8; depth++) {
      candidates.push(join(cursor, "vendor", "our-free-model"));
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    let here = dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 8; depth++) {
      candidates.push(join(here, "vendor", "our-free-model"));
      const parent = dirname(here);
      if (parent === here) break;
      here = parent;
    }
    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        if (existsSync(join(candidate, "packages", "standalone", "cli.mjs"))) return candidate;
      } catch { /* try next */ }
    }
    return undefined;
  }

  #resolveNodeExecutable(root: string): string {
    if (this.#options.nodeExecutable) return this.#options.nodeExecutable;
    const envNode = this.#options.env?.TARNESS_NODE ?? process.env.TARNESS_NODE;
    if (envNode && existsSync(envNode)) return envNode;
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath) {
      const bundled = join(resourcesPath, "engines", `${process.platform}-${process.arch}`, "node", process.platform === "win32" ? "node.exe" : "node");
      if (existsSync(bundled)) return bundled;
    }
    const rootNode = join(root, "node_modules", "node", "bin", process.platform === "win32" ? "node.exe" : "node");
    if (existsSync(rootNode)) return rootNode;
    return process.execPath;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function sameModelIds(current: ReadonlyArray<string>, next: ReadonlyArray<string>): boolean {
  const left = [...new Set(current)].sort();
  const right = [...new Set(next)].sort();
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => port > 0 ? resolvePort(port) : reject(new Error("No free loopback port")));
    });
  });
}

function unavailableSnapshot(message: string): OfmAppsSnapshot {
  return {
    ok: false,
    available: false,
    message,
    freeModels: 0,
    totalModels: 0,
    syncedModels: 0,
    synced: false,
    providers: [],
  };
}

function sanitizeAccount(raw: unknown): OfmAppAccount | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const id = textOf(record.id);
  const provider = textOf(record.provider);
  if (!id || !provider) return undefined;
  const nickname = textOf(record.nickname) ?? textOf(record.accountName) ?? textOf(record.phone) ?? id;
  const result: OfmAppAccount = {
    id,
    provider,
    nickname,
    enabled: boolOf(record.enabled, true),
    ...(typeof record.refreshable === "boolean" ? { refreshable: record.refreshable } : {}),
    ...(textOf(record.refreshError) ? { refreshError: textOf(record.refreshError) } : {}),
    ...(textOf(record.source) ? { source: textOf(record.source) } : {}),
    ...(textOf(record.accountName) ? { accountName: textOf(record.accountName) } : {}),
    ...(textOf(record.phone) ? { phone: textOf(record.phone) } : {}),
  };
  return result;
}

function sanitizeModel(raw: unknown): OfmAppModel | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const id = textOf(record.id);
  if (!id) return undefined;
  return {
    id,
    name: textOf(record.name) ?? id,
    disabled: boolOf(record.disabled, false),
    dead: boolOf(record.dead, false),
    ...(typeof record.isFree === "boolean" ? { isFree: record.isFree } : {}),
  };
}

function sanitizeCatalog(raw: unknown): OfmModelCatalogInfo | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const source = textOf(record.source);
  if (!source) return undefined;
  return {
    source,
    refreshSupported: boolOf(record.refreshSupported, false),
    ...(textOf(record.pricing) ? { pricing: textOf(record.pricing) } : {}),
    ...(textOf(record.snapshotDate) ? { snapshotDate: textOf(record.snapshotDate) } : {}),
    ...(textOf(record.refreshedAt) ? { refreshedAt: textOf(record.refreshedAt) } : {}),
    ...(textOf(record.refreshUnavailableReason) ? { refreshUnavailableReason: textOf(record.refreshUnavailableReason) } : {}),
  };
}

function sanitizeMaxContext(raw: unknown): OfmMaxContextState | undefined {
  const record = asRecord(raw);
  if (!record || typeof record.on !== "boolean") return undefined;
  return {
    on: record.on,
    ...(typeof record.overriddenByEnv === "boolean" ? { overriddenByEnv: record.overriddenByEnv } : {}),
  };
}

function sanitizeDisabledMap(raw: unknown): Readonly<Record<string, boolean>> | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const result: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "boolean") result[key] = value;
  }
  return result;
}

function sanitizeStringList(raw: unknown): ReadonlyArray<string> {
  return asArray(raw).map(textOf).filter((item): item is string => item !== undefined);
}

function sanitizePackage(raw: unknown): OfmCreditPackage | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const name = textOf(record.name) ?? hostText("额度包", "Credit package");
  const unit = textOf(record.unit) ?? "credit";
  return {
    name,
    unit,
    remaining: numberOf(record.remaining),
    total: numberOf(record.total),
    used: numberOf(record.used),
    active: boolOf(record.active, true),
    ...(textOf(record.cycleStartTime) ? { cycleStartTime: textOf(record.cycleStartTime) } : {}),
    ...(textOf(record.cycleEndTime) ? { cycleEndTime: textOf(record.cycleEndTime) } : {}),
    ...(textOf(record.expiredTime) ? { expiredTime: textOf(record.expiredTime) } : {}),
  };
}

function sanitizeBalance(raw: unknown): OfmCreditBalance | null {
  const record = asRecord(raw);
  if (!record) return null;
  return {
    total: numberOf(record.total),
    expiredTotal: numberOf(record.expiredTotal),
    packages: asArray(record.packages)
      .map(sanitizePackage)
      .filter((item): item is OfmCreditPackage => item !== undefined),
  };
}

function emptySummary(): OfmClaimSummary {
  return { claimed: 0, totalCredit: 0, alreadyClaimed: 0, inactive: 0, failed: 0, coversToday: 0, totalByUnit: { token: 0, credit: 0 } };
}

function sanitizeClaimOutcome(raw: unknown): OfmClaimOutcome | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const accountId = textOf(record.accountId);
  if (!accountId) return undefined;
  const kindRaw = textOf(record.kind);
  const kind: OfmClaimOutcome["kind"] = kindRaw === "claimed" || kindRaw === "already-claimed" || kindRaw === "inactive" || kindRaw === "failed"
    ? kindRaw
    : "failed";
  return {
    accountId,
    nickname: textOf(record.nickname) ?? accountId,
    kind,
    ...(typeof record.credit === "number" ? { credit: record.credit } : {}),
    ...(record.unit === "token" || record.unit === "credit" ? { unit: record.unit } : {}),
    ...(textOf(record.message) ? { message: textOf(record.message) } : {}),
    ...(record.actionRequired === true ? { actionRequired: true } : {}),
    ...(typeof record.coversToday === "boolean" ? { coversToday: record.coversToday } : {}),
  };
}

/**
 * OFM（Our Free Model）服务：懒启动本地 standalone sidecar、持有进程、
 * 代理管理 RPC，并把模型同步为 Tarness 受管 OpenAI 兼容供应商。
 */
export interface OfmAppsService {
  readonly sidecar: OfmSidecar;
  status(base: HostModelsService): Promise<OfmAppsSnapshot>;
  syncModels(base: HostModelsService): Promise<OfmSyncModelsResult>;
  /** Restart healing: if a synced managed provider exists, start OFM and update its local endpoint. */
  ensureManaged(base: HostModelsService): Promise<void>;
  balance(input: OfmCreditsBalanceInput): Promise<OfmCreditsBalanceResult>;
  claimAll(input: OfmClaimAllInput): Promise<OfmClaimAllResult>;
  addAccount(input: OfmAccountAddInput): Promise<OfmAccountAddResult>;
  removeAccount(input: OfmAccountRemoveInput): Promise<OfmAccountRemoveResult>;
  listModels(input: OfmAppModelsListInput): Promise<OfmAppModelsListResult>;
  setModelDisabled(input: OfmAppModelSetDisabledInput): Promise<OfmAppModelSetDisabledResult>;
  clearDeadModels(input: OfmAppModelClearDeadInput): Promise<OfmAppModelClearDeadResult>;
  setAllModelsDisabled(input: OfmAppModelSetAllDisabledInput): Promise<OfmAppModelSetAllDisabledResult>;
  setMaxContext(input: OfmAppModelMaxContextInput): Promise<OfmAppModelMaxContextResult>;
  pollLogin(input: OfmLoginPollInput): Promise<OfmLoginPollResult>;
  sendSms(input: OfmSmsSendInput): Promise<OfmSmsSendResult>;
  submitSms(input: OfmSmsSubmitInput): Promise<OfmSmsSubmitResult>;
  dispose(): Promise<void>;
}

function managedProviderNote(): string {
  return hostText(
    "OFM 渠道登录模型：仅包含已登录渠道的模型，不包含免密免费通道。",
    "OFM channel models: signed-in channels only, without keyless free channels.",
  );
}

function managedProviderInput(ready: SidecarReady, models: ReadonlyArray<OfmChannelModel>): ModelProviderUpsertInput {
  return {
    id: OFM_MANAGED_PROVIDER_ID,
    name: "OFM",
    website: "https://github.com/Ebony-Vinyl/dsh-our-free-model",
    note: managedProviderNote(),
    api: "openai-completions",
    icon: "ofm",
    endpointUrl: `${ready.baseUrl}/v1`,
    local: true,
    enabled: true,
    auth: { type: "api-key", apiKey: ready.key },
    models: models.map((model): ModelProviderModelInput => ({
      id: model.id,
      ...(model.name === undefined ? {} : { name: model.name }),
      ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
      ...(model.image === true ? { image: true } : {}),
      reasoning: model.reasoning,
      ...(model.thinkingConfig === undefined ? {} : { thinkingConfig: model.thinkingConfig }),
    })),
  };
}

export function createOfmAppsService(options: OfmAppsOptions = {}): OfmAppsService {
  const sidecar = new OfmSidecar(options);
  let managedEnsure: Promise<void> | undefined;

  async function status(base: HostModelsService): Promise<OfmAppsSnapshot> {
    let ready: SidecarReady;
    try {
      ready = await sidecar.ensureReady();
    } catch (error) {
      return unavailableSnapshot(cleanRpcMessage(error));
    }
    try {
      const [statusValue, modelResult, apps] = await Promise.all([
        sidecar.rpc<JsonRecord>("provider.status", { providers: [...OFM_APP_PROVIDER_IDS] }),
        sidecar.fetchModels(),
        Promise.all(OFM_APP_PROVIDER_IDS.map(async (provider) => {
          try {
            const value = await sidecar.rpc<JsonRecord>("account.list", { provider });
            const accounts = asArray(value.accounts)
              .map(sanitizeAccount)
              .filter((item): item is OfmAppAccount => item !== undefined);
            return { provider, accounts };
          } catch {
            return { provider, accounts: [] as ReadonlyArray<OfmAppAccount> };
          }
        })),
      ]);
      const statuses = asRecord(statusValue.statuses) ?? {};
      const accountsByProvider = new Map(apps.map((entry) => [entry.provider, entry.accounts]));
      const providers: OfmAppProviderSnapshot[] = OFM_APP_PROVIDER_IDS.map((provider) => {
        const raw = asRecord(statuses[provider]);
        const rawModels = asRecord(raw?.models);
        const rawAccounts = asRecord(raw?.accounts);
        const accounts = accountsByProvider.get(provider) ?? [];
        const st: OfmAppProviderStatus = {
          id: provider,
          accounts: {
            total: numberOf(rawAccounts?.total, accounts.length),
            enabled: numberOf(rawAccounts?.enabled, accounts.filter((item) => item.enabled).length),
            ...(typeof rawAccounts?.pending === "number" ? { pending: rawAccounts.pending } : {}),
          },
          models: {
            total: numberOf(rawModels?.total, 0),
            disabled: numberOf(rawModels?.disabled, 0),
          },
          closed: boolOf(raw?.closed, false),
        };
        return { status: st, accounts };
      });
      let syncedModels = 0;
      let synced = false;
      try {
        const model = await base.get();
        const provider = model.providers.find((item) => item.id === OFM_MANAGED_PROVIDER_ID);
        if (provider) {
          synced = true;
          syncedModels = provider.models.length;
          const liveModels = modelResult.models;
          const liveIds = liveModels.map((item) => item.id);
          if (liveModels.length === 0) {
            if (provider.models.length > 0) await base.deleteProvider({ id: OFM_MANAGED_PROVIDER_ID });
          } else if (provider.endpointUrl !== `${ready.baseUrl}/v1` || provider.name !== "OFM" || !sameModelIds(provider.models.map((item) => item.id), liveIds)) {
            // The loopback port changes across launches, and the channel roster
            // changes as accounts sign in or out; repoint and prune in one write.
            const healed = await base.upsertProvider(managedProviderInput(ready, liveModels));
            if (healed.applied !== false) syncedModels = liveModels.length;
          }
        }
      } catch {
        // Status still reports the OFM sidecar even if Tarness config cannot be read.
      }
      return {
        ok: true,
        available: true,
        ...(ready.version ? { version: ready.version } : {}),
        freeModels: 0,
        totalModels: modelResult.models.length,
        syncedModels,
        synced,
        providers,
      };
    } catch (error) {
      return unavailableSnapshot(cleanRpcMessage(error));
    }
  }

  async function syncModels(base: HostModelsService): Promise<OfmSyncModelsResult> {
    try {
      const ready = await sidecar.ensureReady();
      const { models } = await sidecar.fetchModels();
      if (models.length === 0) {
        return {
          ok: false,
          models: 0,
          freeModels: 0,
          message: hostText("暂无已登录渠道的可用模型，请先在渠道中登录账号。", "No signed-in channel models are available yet; sign in to a channel first."),
        };
      }
      const result = await base.upsertProvider(managedProviderInput(ready, models));
      if (result.applied === false) {
        return { ok: false, models: 0, freeModels: 0, message: result.message || hostText("同步 OFM 模型失败。", "Failed to sync domestic app models.") };
      }
      return {
        ok: true,
        models: models.length,
        freeModels: 0,
        message: hostText(
          `已同步 ${models.length} 个渠道登录模型`,
          `Synced ${models.length} signed-in channel models`,
        ),
      };
    } catch (error) {
      return { ok: false, models: 0, freeModels: 0, message: cleanRpcMessage(error) };
    }
  }

  async function balance(input: OfmCreditsBalanceInput): Promise<OfmCreditsBalanceResult> {
    const provider = providerOf(input.provider);
    try {
      const value = await sidecar.rpc<JsonRecord>("credits.balances", { provider, force: input.force === true });
      const accounts = asArray(value.accounts).map((raw) => {
        const record = asRecord(raw) ?? {};
        const accountId = textOf(record.accountId) ?? "";
        const nickname = textOf(record.nickname) ?? accountId;
        const error = textOf(record.error);
        const parsed = sanitizeBalance(record.balance);
        return {
          accountId,
          nickname,
          balance: error ? null : parsed,
          ...(error ? { error } : {}),
        };
      }).filter((item) => item.accountId.length > 0);
      return {
        ok: true,
        provider,
        accounts,
        ...(typeof value.windowDays === "number" ? { windowDays: value.windowDays } : {}),
      };
    } catch (error) {
      return { ok: false, provider, accounts: [], message: cleanRpcMessage(error) };
    }
  }

  async function claimAll(input: OfmClaimAllInput): Promise<OfmClaimAllResult> {
    const provider = providerOf(input.provider);
    try {
      const value = await sidecar.rpc<JsonRecord>("credits.claimAll", { provider });
      const results = asArray(value.results)
        .map(sanitizeClaimOutcome)
        .filter((item): item is OfmClaimOutcome => item !== undefined);
      const rawSummary = asRecord(value.summary) ?? {};
      const rawUnits = asRecord(rawSummary.totalByUnit) ?? {};
      const summary: OfmClaimSummary = {
        ...emptySummary(),
        claimed: numberOf(rawSummary.claimed),
        totalCredit: numberOf(rawSummary.totalCredit),
        alreadyClaimed: numberOf(rawSummary.alreadyClaimed),
        inactive: numberOf(rawSummary.inactive),
        failed: numberOf(rawSummary.failed),
        coversToday: numberOf(rawSummary.coversToday),
        totalByUnit: {
          token: numberOf(rawUnits.token),
          credit: numberOf(rawUnits.credit),
        },
      };
      return { ok: true, provider, results, summary };
    } catch (error) {
      return { ok: false, provider, results: [], summary: emptySummary(), message: cleanRpcMessage(error) };
    }
  }

  async function addAccount(input: OfmAccountAddInput): Promise<OfmAccountAddResult> {
    const provider = providerOf(input.provider);
    try {
      const value = await sidecar.rpc<JsonRecord>("account.create", {
        provider,
        ...(input.phone ? { phone: input.phone } : {}),
        ...(provider === "zcode" && input.zcodeProvider ? { zcodeProvider: input.zcodeProvider } : {}),
      });
      const accountId = textOf(value.accountId);
      if (!accountId) {
        return { ok: false, provider, message: hostText("OFM 服务未返回账号 ID。", "The domestic app service returned no account ID.") };
      }
      const loginUrl = textOf(value.loginUrl);
      const loginMode = value.loginMode === "sms" || (!loginUrl && provider === "loomy") ? "sms" : "url";
      return {
        ok: true,
        provider,
        accountId,
        ...(loginUrl ? { loginUrl } : {}),
        loginMode,
        ...(value.reused === true ? { reused: true } : {}),
      };
    } catch (error) {
      return { ok: false, provider, message: cleanRpcMessage(error) };
    }
  }

  async function removeAccount(input: OfmAccountRemoveInput): Promise<OfmAccountRemoveResult> {
    try {
      providerOf(input.provider);
      const accountId = textOf(input.accountId);
      if (!accountId) {
        return { ok: false, message: hostText("缺少要移除的账号 ID。", "Missing account ID to remove.") };
      }
      await sidecar.rpc("account.delete", { accountId });
      return { ok: true };
    } catch (error) {
      return { ok: false, message: cleanRpcMessage(error) };
    }
  }

  async function listModels(input: OfmAppModelsListInput): Promise<OfmAppModelsListResult> {
    const provider = providerOf(input.provider);
    try {
      const value = await sidecar.rpc<JsonRecord>("model.list", { provider });
      const models = asArray(value.models)
        .map(sanitizeModel)
        .filter((item): item is OfmAppModel => item !== undefined);
      const catalog = sanitizeCatalog(value.catalog);
      let maxContext: OfmMaxContextState | undefined;
      if (provider === "trae") {
        try {
          maxContext = sanitizeMaxContext(await sidecar.rpc<unknown>("model.getMaxContext", { provider }));
        } catch {
          // 最大上下文状态读取失败不影响模型目录本身。
        }
      }
      return {
        ok: true,
        provider,
        models,
        ...(catalog ? { catalog } : {}),
        ...(maxContext ? { maxContext } : {}),
      };
    } catch (error) {
      return { ok: false, provider, models: [], message: cleanRpcMessage(error) };
    }
  }

  async function setModelDisabled(input: OfmAppModelSetDisabledInput): Promise<OfmAppModelSetDisabledResult> {
    const provider = providerOf(input.provider);
    try {
      const modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
      if (!modelId) {
        return { ok: false, provider, message: hostText("缺少要修改的模型 ID。", "Missing model ID.") };
      }
      if (typeof input.disabled !== "boolean") {
        return { ok: false, provider, message: hostText("缺少模型启用状态。", "Missing model enabled state.") };
      }
      const value = await sidecar.rpc<JsonRecord>("model.setDisabled", { provider, modelId, disabled: input.disabled });
      const disabledModels = sanitizeDisabledMap(value.disabledModels);
      return { ok: true, provider, ...(disabledModels ? { disabledModels } : {}) };
    } catch (error) {
      return { ok: false, provider, message: cleanRpcMessage(error) };
    }
  }

  async function clearDeadModels(input: OfmAppModelClearDeadInput): Promise<OfmAppModelClearDeadResult> {
    const provider = providerOf(input.provider);
    try {
      let modelId: string | undefined;
      if (input.modelId !== undefined) {
        modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
        if (!modelId) {
          return { ok: false, provider, message: hostText("模型 ID 必须为非空字符串。", "Model ID must be a non-empty string.") };
        }
      }
      const value = await sidecar.rpc<JsonRecord>("model.clearDead", {
        provider,
        ...(modelId === undefined ? {} : { modelId }),
      });
      return { ok: true, provider, deadModels: sanitizeStringList(value.deadModels) };
    } catch (error) {
      return { ok: false, provider, message: cleanRpcMessage(error) };
    }
  }

  async function setAllModelsDisabled(input: OfmAppModelSetAllDisabledInput): Promise<OfmAppModelSetAllDisabledResult> {
    const provider = providerOf(input.provider);
    try {
      if (typeof input.disabled !== "boolean") {
        return { ok: false, provider, message: hostText("缺少批量启用状态。", "Missing bulk enabled state.") };
      }
      const value = await sidecar.rpc<JsonRecord>("model.setAllDisabled", { provider, disabled: input.disabled });
      const disabledModels = sanitizeDisabledMap(value.disabledModels);
      return { ok: true, provider, ...(disabledModels ? { disabledModels } : {}) };
    } catch (error) {
      return { ok: false, provider, message: cleanRpcMessage(error) };
    }
  }

  async function setMaxContext(input: OfmAppModelMaxContextInput): Promise<OfmAppModelMaxContextResult> {
    const provider = providerOf(input.provider);
    try {
      if (provider !== "trae") {
        return { ok: false, provider, message: hostText("仅 Trae 支持最大上下文模式。", "Only Trae supports max context mode.") };
      }
      if (typeof input.on !== "boolean") {
        return { ok: false, provider, message: hostText("缺少最大上下文开关状态。", "Missing max context state.") };
      }
      const value = await sidecar.rpc<unknown>("model.setMaxContext", { provider, on: input.on });
      const maxContext = sanitizeMaxContext(value);
      return { ok: true, provider, ...(maxContext ? { maxContext } : {}) };
    } catch (error) {
      return { ok: false, provider, message: cleanRpcMessage(error) };
    }
  }

  async function pollLogin(input: OfmLoginPollInput): Promise<OfmLoginPollResult> {
    const provider = providerOf(input.provider);
    try {
      const value = await sidecar.rpc<JsonRecord>("login.poll", { provider, accountId: input.accountId });
      return {
        ok: true,
        done: value.done === true,
        ...(typeof value.success === "boolean" ? { success: value.success } : {}),
        ...(textOf(value.error) ? { error: textOf(value.error) } : {}),
      };
    } catch (error) {
      return { ok: false, done: false, error: cleanRpcMessage(error) };
    }
  }

  async function sendSms(input: OfmSmsSendInput): Promise<OfmSmsSendResult> {
    const provider = providerOf(input.provider);
    try {
      const value = await sidecar.rpc<JsonRecord>("login.sendSms", { provider, accountId: input.accountId, phone: input.phone });
      return { ok: true, ...(textOf(value.msgid) ? { msgid: textOf(value.msgid) } : {}) };
    } catch (error) {
      return { ok: false, message: cleanRpcMessage(error) };
    }
  }

  async function submitSms(input: OfmSmsSubmitInput): Promise<OfmSmsSubmitResult> {
    const provider = providerOf(input.provider);
    try {
      const value = await sidecar.rpc<JsonRecord>("login.submitSms", { provider, accountId: input.accountId, code: input.code });
      return {
        ok: true,
        done: value.done === true,
        ...(textOf(value.error) ? { error: textOf(value.error) } : {}),
      };
    } catch (error) {
      return { ok: false, done: false, error: cleanRpcMessage(error) };
    }
  }

  async function ensureManaged(base: HostModelsService): Promise<void> {
    if (managedEnsure) return managedEnsure;
    managedEnsure = (async () => {
      try {
        const model = await base.get();
        const provider = model.providers.find((item) => item.id === OFM_MANAGED_PROVIDER_ID);
        if (!provider) return;
        const ready = await sidecar.ensureReady();
        const { models, ids } = await sidecar.fetchModels();
        if (models.length === 0) {
          if (provider.models.length > 0) await base.deleteProvider({ id: OFM_MANAGED_PROVIDER_ID });
          return;
        }
        if (provider.endpointUrl === `${ready.baseUrl}/v1` && provider.name === "OFM" && sameModelIds(provider.models.map((item) => item.id), [...ids])) return;
        await base.upsertProvider(managedProviderInput(ready, models));
      } catch {
        managedEnsure = undefined;
      }
    })();
    return managedEnsure;
  }

  return {
    sidecar,
    status,
    syncModels,
    ensureManaged,
    balance,
    claimAll,
    addAccount,
    removeAccount,
    listModels,
    setModelDisabled,
    clearDeadModels,
    setAllModelsDisabled,
    setMaxContext,
    pollLogin,
    sendSms,
    submitSms,
    dispose: () => sidecar.dispose(),
  };
}

/** Compose OFM commands onto an existing HostModelsService (per-workspace adapter wrapper). */
export function withOfmApps(
  base: HostModelsService,
  apps: OfmAppsService,
  options: { ensureConfigDir?: () => Promise<void> } = {},
): HostModelsService {
  let bootstrapped = false;
  const bootstrap = () => {
    if (bootstrapped) return;
    bootstrapped = true;
    void apps.ensureManaged(base);
  };
  return {
    ...base,
    get: () => {
      bootstrap();
      return base.get();
    },
    getAppsStatus: () => {
      bootstrap();
      return apps.status(base);
    },
    syncAppsModels: async () => {
      try {
        await options.ensureConfigDir?.();
      } catch (error) {
        return { ok: false, models: 0, freeModels: 0, message: cleanRpcMessage(error) };
      }
      return apps.syncModels(base);
    },
    getAppBalance: input => apps.balance(input),
    claimAppCredits: input => apps.claimAll(input),
    addAppAccount: input => apps.addAccount(input),
    removeAppAccount: input => apps.removeAccount(input),
    listAppModels: input => apps.listModels(input),
    setAppModelDisabled: input => apps.setModelDisabled(input),
    clearDeadAppModels: input => apps.clearDeadModels(input),
    setAllAppModelsDisabled: input => apps.setAllModelsDisabled(input),
    setAppModelMaxContext: input => apps.setMaxContext(input),
    pollAppLogin: input => apps.pollLogin(input),
    sendAppSms: input => apps.sendSms(input),
    submitAppSms: input => apps.submitSms(input),
  };
}