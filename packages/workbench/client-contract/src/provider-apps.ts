/**
 * 国内应用（Our Free Model）适配契约。
 * Host 负责启动本地 OFM 服务并代理管理 RPC；渲染端只接收脱敏后的状态与结果。
 */

export type OfmAppProviderId =
  | "lobsterai"
  | "qoder"
  | "qodercn"
  | "trae"
  | "loomy"
  | "raccoon"
  | "minimax"
  | "zcode";

export interface OfmAppAccount {
  readonly id: string;
  readonly provider: string;
  readonly nickname: string;
  readonly enabled: boolean;
  readonly refreshable?: boolean;
  readonly refreshError?: string;
  readonly source?: string;
  readonly accountName?: string;
  readonly phone?: string;
}

export interface OfmAppProviderStatus {
  readonly id: string;
  readonly accounts: { readonly total: number; readonly enabled: number; readonly pending?: number };
  readonly models: { readonly total: number; readonly disabled: number };
  readonly closed: boolean;
}

export interface OfmAppProviderSnapshot {
  readonly status: OfmAppProviderStatus;
  readonly accounts: ReadonlyArray<OfmAppAccount>;
}

export interface OfmAppsSnapshot {
  readonly ok: boolean;
  /** OFM 本地服务是否已可用。 */
  readonly available: boolean;
  readonly version?: string;
  readonly message?: string;
  /** 内置免费通道（OpenCode / Kilo）返回的模型数量。 */
  readonly freeModels: number;
  /** OFM 当前全部可见模型数量。 */
  readonly totalModels: number;
  /** 已同步到 Tarness 受管供应商的模型数量。 */
  readonly syncedModels: number;
  readonly synced: boolean;
  readonly providers: ReadonlyArray<OfmAppProviderSnapshot>;
}

export interface OfmCreditPackage {
  readonly name: string;
  readonly unit: string;
  readonly remaining: number;
  readonly total: number;
  readonly used: number;
  readonly active: boolean;
  readonly cycleStartTime?: string;
  readonly cycleEndTime?: string;
  readonly expiredTime?: string;
}

export interface OfmCreditBalance {
  readonly total: number;
  readonly expiredTotal: number;
  readonly packages: ReadonlyArray<OfmCreditPackage>;
}

export interface OfmCreditBalanceAccount {
  readonly accountId: string;
  readonly nickname: string;
  /** null 表示查询失败；与余额为 0 严格区分。 */
  readonly balance: OfmCreditBalance | null;
  readonly error?: string;
}

export interface OfmCreditsBalanceInput {
  readonly provider: OfmAppProviderId;
  /** 用户主动刷新余额时为 true，跳过渠道缓存。 */
  readonly force?: boolean;
}

export interface OfmCreditsBalanceResult {
  readonly ok: boolean;
  readonly provider: OfmAppProviderId;
  readonly accounts: ReadonlyArray<OfmCreditBalanceAccount>;
  readonly windowDays?: number;
  readonly message?: string;
}

export interface OfmClaimOutcome {
  readonly accountId: string;
  readonly nickname: string;
  readonly kind: "claimed" | "already-claimed" | "inactive" | "failed";
  readonly credit?: number;
  readonly unit?: "token" | "credit";
  readonly message?: string;
  readonly actionRequired?: boolean;
  readonly coversToday?: boolean;
}

export interface OfmClaimSummary {
  readonly claimed: number;
  readonly totalCredit: number;
  readonly alreadyClaimed: number;
  readonly inactive: number;
  readonly failed: number;
  readonly coversToday: number;
  readonly totalByUnit: { readonly token: number; readonly credit: number };
}

export interface OfmClaimAllInput {
  readonly provider: OfmAppProviderId;
}

export interface OfmClaimAllResult {
  readonly ok: boolean;
  readonly provider: OfmAppProviderId;
  readonly results: ReadonlyArray<OfmClaimOutcome>;
  readonly summary: OfmClaimSummary;
  readonly message?: string;
}

export interface OfmAccountAddInput {
  readonly provider: OfmAppProviderId;
  /** 仅短信登录渠道（Loomy）需要。 */
  readonly phone?: string;
  /** 仅 ZCode 需要；缺省 bigmodel。 */
  readonly zcodeProvider?: "bigmodel" | "zai";
}

export interface OfmAccountAddResult {
  readonly ok: boolean;
  readonly provider: OfmAppProviderId;
  readonly accountId?: string;
  readonly loginUrl?: string;
  readonly loginMode?: "url" | "sms";
  readonly reused?: boolean;
  readonly message?: string;
}

export interface OfmAccountRemoveInput {
  readonly provider: OfmAppProviderId;
  readonly accountId: string;
}

export interface OfmAccountRemoveResult {
  readonly ok: boolean;
  readonly message?: string;
}

export interface OfmLoginPollInput {
  readonly provider: OfmAppProviderId;
  readonly accountId: string;
}

export interface OfmLoginPollResult {
  readonly ok: boolean;
  readonly done: boolean;
  readonly success?: boolean;
  readonly error?: string;
}

export interface OfmSmsSendInput {
  readonly provider: OfmAppProviderId;
  readonly accountId: string;
  readonly phone: string;
}

export interface OfmSmsSendResult {
  readonly ok: boolean;
  readonly msgid?: string;
  readonly message?: string;
}

export interface OfmSmsSubmitInput {
  readonly provider: OfmAppProviderId;
  readonly accountId: string;
  readonly code: string;
}

export interface OfmSmsSubmitResult {
  readonly ok: boolean;
  readonly done: boolean;
  readonly error?: string;
}

export interface OfmModelCatalogInfo {
  readonly source: string;
  readonly pricing?: string;
  readonly snapshotDate?: string;
  readonly refreshedAt?: string;
  readonly refreshSupported: boolean;
  readonly refreshUnavailableReason?: string;
}

export interface OfmAppModel {
  readonly id: string;
  readonly name: string;
  /** true 表示该模型已被用户关闭，不会出现在可选模型列表中。 */
  readonly disabled: boolean;
  /** true 表示该模型被标记为上游失效，可通过 clearDead 恢复显示。 */
  readonly dead: boolean;
  readonly isFree?: boolean;
}

export interface OfmMaxContextState {
  readonly on: boolean;
  readonly overriddenByEnv?: boolean;
}

export interface OfmAppModelsListInput {
  readonly provider: OfmAppProviderId;
}

export interface OfmAppModelsListResult {
  readonly ok: boolean;
  readonly provider: OfmAppProviderId;
  readonly models: ReadonlyArray<OfmAppModel>;
  readonly catalog?: OfmModelCatalogInfo;
  /** 仅 Trae 返回最大上下文开关状态。 */
  readonly maxContext?: OfmMaxContextState;
  readonly message?: string;
}

export interface OfmAppModelSetDisabledInput {
  readonly provider: OfmAppProviderId;
  readonly modelId: string;
  readonly disabled: boolean;
}

export interface OfmAppModelSetDisabledResult {
  readonly ok: boolean;
  readonly provider: OfmAppProviderId;
  readonly disabledModels?: Readonly<Record<string, boolean>>;
  readonly message?: string;
}

export interface OfmAppModelClearDeadInput {
  readonly provider: OfmAppProviderId;
  /** 省略时恢复该应用全部失效模型。 */
  readonly modelId?: string;
}

export interface OfmAppModelClearDeadResult {
  readonly ok: boolean;
  readonly provider: OfmAppProviderId;
  readonly deadModels?: ReadonlyArray<string>;
  readonly message?: string;
}

export interface OfmAppModelSetAllDisabledInput {
  readonly provider: OfmAppProviderId;
  readonly disabled: boolean;
}

export interface OfmAppModelSetAllDisabledResult {
  readonly ok: boolean;
  readonly provider: OfmAppProviderId;
  readonly disabledModels?: Readonly<Record<string, boolean>>;
  readonly message?: string;
}

export interface OfmAppModelMaxContextInput {
  readonly provider: OfmAppProviderId;
  readonly on: boolean;
}

export interface OfmAppModelMaxContextResult {
  readonly ok: boolean;
  readonly provider: OfmAppProviderId;
  readonly maxContext?: OfmMaxContextState;
  readonly message?: string;
}

export interface OfmSyncModelsResult {
  readonly ok: boolean;
  readonly models: number;
  readonly freeModels: number;
  readonly message: string;
}