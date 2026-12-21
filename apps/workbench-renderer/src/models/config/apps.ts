import type {
  ConfigWriteResult,
  OfmAccountAddInput,
  OfmAccountAddResult,
  OfmAccountRemoveInput,
  OfmAccountRemoveResult,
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
  OfmAppsSnapshot,
  OfmClaimAllInput,
  OfmClaimAllResult,
  OfmCreditsBalanceInput,
  OfmCreditsBalanceResult,
  OfmLoginPollInput,
  OfmLoginPollResult,
  OfmSmsSendInput,
  OfmSmsSendResult,
  OfmSmsSubmitInput,
  OfmSmsSubmitResult,
  OfmSyncModelsResult,
  StudioClient,
} from "@tarness/client-contract";
import { waitReceipt } from "../../hostError";

async function runApps<T>(client: StudioClient, name: string, input: unknown): Promise<T> {
  const handle = await client.command(name as never, input as never);
  return waitReceipt<T>(client, handle.requestId);
}

export async function runAppsStatus(client: StudioClient): Promise<OfmAppsSnapshot> {
  const result = await runApps<OfmAppsSnapshot>(client, "models.apps.status", {});
  if (!result || typeof result !== "object" || !result.providers) {
    throw new Error("OFM 服务返回了无效状态。");
  }
  return result;
}

export function runAppsSync(client: StudioClient): Promise<OfmSyncModelsResult> {
  return runApps<OfmSyncModelsResult>(client, "models.apps.sync", {});
}

export function runAppBalance(client: StudioClient, input: OfmCreditsBalanceInput): Promise<OfmCreditsBalanceResult> {
  return runApps<OfmCreditsBalanceResult>(client, "models.apps.balance", input);
}

export function runAppClaimAll(client: StudioClient, input: OfmClaimAllInput): Promise<OfmClaimAllResult> {
  return runApps<OfmClaimAllResult>(client, "models.apps.claimAll", input);
}

export function runAppAccountAdd(client: StudioClient, input: OfmAccountAddInput): Promise<OfmAccountAddResult> {
  return runApps<OfmAccountAddResult>(client, "models.apps.account.add", input);
}

export function runAppAccountRemove(client: StudioClient, input: OfmAccountRemoveInput): Promise<OfmAccountRemoveResult> {
  return runApps<OfmAccountRemoveResult>(client, "models.apps.account.remove", input);
}

export function runAppModelsList(client: StudioClient, input: OfmAppModelsListInput): Promise<OfmAppModelsListResult> {
  return runApps<OfmAppModelsListResult>(client, "models.apps.models.list", input);
}

export function runAppModelSetDisabled(client: StudioClient, input: OfmAppModelSetDisabledInput): Promise<OfmAppModelSetDisabledResult> {
  return runApps<OfmAppModelSetDisabledResult>(client, "models.apps.models.setDisabled", input);
}

export function runAppModelClearDead(client: StudioClient, input: OfmAppModelClearDeadInput): Promise<OfmAppModelClearDeadResult> {
  return runApps<OfmAppModelClearDeadResult>(client, "models.apps.models.clearDead", input);
}

export function runAppModelSetAllDisabled(client: StudioClient, input: OfmAppModelSetAllDisabledInput): Promise<OfmAppModelSetAllDisabledResult> {
  return runApps<OfmAppModelSetAllDisabledResult>(client, "models.apps.models.setAllDisabled", input);
}

export function runAppModelMaxContext(client: StudioClient, input: OfmAppModelMaxContextInput): Promise<OfmAppModelMaxContextResult> {
  return runApps<OfmAppModelMaxContextResult>(client, "models.apps.models.maxContext", input);
}

export function runAppLoginPoll(client: StudioClient, input: OfmLoginPollInput): Promise<OfmLoginPollResult> {
  return runApps<OfmLoginPollResult>(client, "models.apps.login.poll", input);
}

export function runAppSendSms(client: StudioClient, input: OfmSmsSendInput): Promise<OfmSmsSendResult> {
  return runApps<OfmSmsSendResult>(client, "models.apps.login.sendSms", input);
}

export function runAppSubmitSms(client: StudioClient, input: OfmSmsSubmitInput): Promise<OfmSmsSubmitResult> {
  return runApps<OfmSmsSubmitResult>(client, "models.apps.login.submitSms", input);
}

export type AppsWriteResult = ConfigWriteResult;