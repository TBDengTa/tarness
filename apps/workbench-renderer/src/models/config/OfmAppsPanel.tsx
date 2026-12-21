import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OfmAccountRemoveResult, OfmAppAccount, OfmAppProviderId, OfmAppsSnapshot, OfmClaimAllResult, OfmCreditsBalanceResult, OfmSyncModelsResult, StudioClient } from "@tarness/client-contract";
import { Icon } from "../../icons";
import { hostErrorMessage } from "../../hostError";
import { runAppAccountAdd, runAppAccountRemove, runAppBalance, runAppClaimAll, runAppsStatus, runAppsSync } from "./apps";
import { OfmAccountsDialog } from "./OfmAccountsDialog";
import { OfmChannelCard, formatCreditAmount, formatTokenAmount, type OfmAppMeta, type OfmCardNotice } from "./OfmChannelCard";
import { OfmLoginDialog } from "./OfmLoginDialog";
import { OfmModelsDialog } from "./OfmModelsDialog";

export const OFM_APP_METAS: ReadonlyArray<OfmAppMeta> = [
  { id: "lobsterai", name: "LobsterAI", vendor: "有道", desc: "龙虾助手账号，支持每日签到积分、余额查询与一键领取。", loginMode: "url", loginHint: "通过浏览器授权接入有道 LobsterAI 账号" },
  { id: "trae", name: "Trae", vendor: "字节", desc: "字节跳动 Trae 编程助手，模型覆盖最广，支持每日签到额度。", loginMode: "url", loginHint: "通过浏览器授权接入 Trae 账号" },
  { id: "qoder", name: "Qoder", vendor: "阿里系", desc: "Qoder 国际版，每日免费 Credits，支持模型余额查询。", loginMode: "url", loginHint: "通过浏览器授权接入 Qoder 账号" },
  { id: "qodercn", name: "Qoder 中国版", vendor: "阿里系", desc: "中国版端点与模型池，支持每日积分领取与余额查询。", loginMode: "url", loginHint: "通过浏览器授权接入 Qoder 中国版账号" },
  { id: "zcode", name: "ZCode", vendor: "智谱", desc: "智谱开放平台编程助手，默认使用 bigmodel.cn 登录，可领取 Token 额度。", loginMode: "url", loginHint: "通过浏览器登录智谱开放平台（bigmodel.cn）" },
  { id: "loomy", name: "Loomy", vendor: "讯飞", desc: "讯飞 Loomy，支持微信扫码或短信验证码登录，提供每日积分。", loginMode: "sms", loginHint: "使用手机号和短信验证码登录 Loomy" },
  { id: "minimax", name: "MiniMax Code", vendor: "MiniMax", desc: "MiniMax 国内站端点，支持设备码 / PKCE 登录与每日签到。", loginMode: "url", loginHint: "通过浏览器授权接入 MiniMax Code 账号" },
  { id: "raccoon", name: "Raccoon", vendor: "商汤", desc: "商汤 Raccoon 编程助手账号，支持积分余额查询与领取。", loginMode: "url", loginHint: "通过浏览器授权接入 Raccoon 账号" },
];

const APP_MODELS: Record<OfmAppProviderId, number> = {
  lobsterai: 19, qoder: 17, qodercn: 14, trae: 44, loomy: 8, raccoon: 6, minimax: 3, zcode: 3,
};

const PREVIEW_SNAPSHOT: OfmAppsSnapshot = {
  ok: true,
  available: true,
  version: "3.1.3",
  freeModels: 0,
  totalModels: 0,
  syncedModels: 0,
  synced: false,
  providers: OFM_APP_METAS.map((meta) => ({
    status: {
      id: meta.id,
      accounts: { total: 0, enabled: 0 },
      models: { total: APP_MODELS[meta.id], disabled: 0 },
      closed: false,
    },
    accounts: [],
  })),
};

type ProviderAction = "add" | "balance" | "claim";
type NoticeMap = Partial<Record<string, OfmCardNotice>>;
type BalanceMap = Partial<Record<string, OfmCreditsBalanceResult>>;
type BusyMap = Partial<Record<string, ProviderAction>>;

interface LoginState {
  readonly meta: OfmAppMeta;
  readonly mode: "url" | "sms";
  readonly accountId?: string | undefined;
  readonly loginUrl?: string | undefined;
  readonly reused?: boolean | undefined;
}

export interface OfmAppsPanelProps {
  readonly client: StudioClient;
  readonly zh: boolean;
  readonly query: string;
  readonly preview: boolean;
  readonly onSynced?: (() => void) | undefined;
}

export function OfmAppsPanel({ client, zh, query, preview, onSynced }: OfmAppsPanelProps) {
  const L = useCallback((zhText: string, enText: string) => zh ? zhText : enText, [zh]);
  const [snapshot, setSnapshot] = useState<OfmAppsSnapshot | null>(preview ? PREVIEW_SNAPSHOT : null);
  const [loading, setLoading] = useState(!preview);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<OfmCardNotice | undefined>(undefined);
  const [busy, setBusy] = useState<BusyMap>({});
  const [balances, setBalances] = useState<BalanceMap>({});
  const [notices, setNotices] = useState<NoticeMap>({});
  const [login, setLogin] = useState<LoginState | null>(null);
  const [manageAccountsFor, setManageAccountsFor] = useState<OfmAppMeta | null>(null);
  const [manageModelsFor, setManageModelsFor] = useState<OfmAppMeta | null>(null);
  const busyRef = useRef<BusyMap>({});
  const requestSeq = useRef(0);
  const syncingRef = useRef(false);

  const loadStatus = useCallback(async (showLoading = false) => {
    if (preview) return;
    const seq = ++requestSeq.current;
    if (showLoading) setLoading(true);
    try {
      const next = await runAppsStatus(client);
      if (seq !== requestSeq.current) return;
      setSnapshot(next);
      setStatusError(null);
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      if (showLoading) setSnapshot(null);
      setStatusError(hostErrorMessage(cause, L("读取 OFM 服务状态失败。", "Failed to read the OFM service status.")));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [client, preview]);

  useEffect(() => {
    if (preview) {
      setSnapshot(PREVIEW_SNAPSHOT);
      setLoading(false);
      return;
    }
    void loadStatus(true);
    return () => { requestSeq.current++; };
  }, [preview, loadStatus]);

  const setNotice = useCallback((provider: string, notice: OfmCardNotice | undefined) => {
    setNotices((previous) => {
      const next = { ...previous };
      if (notice) next[provider] = notice;
      else delete next[provider];
      return next;
    });
  }, []);

  const tryStart = (provider: OfmAppProviderId, action: ProviderAction): boolean => {
    if (preview || !snapshot?.available || busyRef.current[provider]) return false;
    busyRef.current = { ...busyRef.current, [provider]: action };
    setBusy(busyRef.current);
    return true;
  };

  const finishAction = (provider: OfmAppProviderId) => {
    const next = { ...busyRef.current };
    delete next[provider];
    busyRef.current = next;
    setBusy(next);
  };

  const handleRefresh = async () => {
    if (preview) return;
    await loadStatus(true);
  };

  const handleSync = async () => {
    if (preview || syncingRef.current || !snapshot?.available) return;
    syncingRef.current = true;
    setSyncing(true);
    setSyncNotice(undefined);
    try {
      const result = await runAppsSync(client);
      if (!result.ok) {
        setSyncNotice({ kind: "error", text: result.message || L("同步 OFM 模型失败。", "Failed to sync OFM models.") });
        return;
      }
      setSyncNotice({ kind: "ok", text: result.message || L(`已同步 ${result.models} 个模型`, `Synced ${result.models} models`) });
      onSynced?.();
      await loadStatus(false);
    } catch (cause) {
      setSyncNotice({ kind: "error", text: hostErrorMessage(cause, L("同步 OFM 模型失败。", "Failed to sync OFM models.")) });
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  };

  const handleAdd = async (meta: OfmAppMeta) => {
    if (!tryStart(meta.id, "add")) return;
    setNotice(meta.id, undefined);
    try {
      if (meta.loginMode === "sms") {
        // Loomy uses SMS verification; the dialog collects the phone number first.
        setLogin({ meta, mode: "sms" });
        return;
      }
      const res = await runAppAccountAdd(client, { provider: meta.id });
      if (!res.ok) {
        setNotice(meta.id, { kind: "error", text: res.message ?? L("创建登录会话失败，请重试。", "Could not start sign-in; try again.") });
        return;
      }
      if (res.reused && !res.loginUrl) {
        setNotice(meta.id, { kind: "ok", text: L("已复用现有账号。", "Reused the existing account.") });
        void loadStatus(false);
        return;
      }
      if (res.loginMode === "sms" || !res.loginUrl) {
        if (res.accountId) setLogin({ meta, mode: "sms", accountId: res.accountId, reused: res.reused });
        else setNotice(meta.id, { kind: "error", text: L("未获取到登录地址，请重试。", "No sign-in URL was returned; try again.") });
        return;
      }
      window.open(res.loginUrl, "_blank", "noopener,noreferrer");
      setLogin({ meta, mode: "url", accountId: res.accountId, loginUrl: res.loginUrl, reused: res.reused });
    } catch (cause) {
      setNotice(meta.id, { kind: "error", text: hostErrorMessage(cause, L("创建登录会话失败，请重试。", "Could not start sign-in; try again.")) });
    } finally {
      finishAction(meta.id);
    }
  };

  const handleBalance = async (meta: OfmAppMeta) => {
    if (!tryStart(meta.id, "balance")) return;
    setNotice(meta.id, undefined);
    try {
      const result = await runAppBalance(client, { provider: meta.id, force: true });
      setBalances((previous) => ({ ...previous, [meta.id]: result }));
      if (!result.ok) {
        setNotice(meta.id, { kind: "error", text: result.message ?? L("刷新余额失败，请稍后重试。", "Failed to refresh balances; try again.") });
        return;
      }
      const failed = result.accounts.filter((account) => account.balance === null).length;
      if (result.accounts.length === 0) {
        setNotice(meta.id, { kind: "info", text: L("该应用下暂无可查询余额的账号。", "No accounts with queryable balances yet.") });
      } else if (failed > 0) {
        setNotice(meta.id, { kind: "info", text: L(`已查询 ${result.accounts.length} 个账号，${failed} 个查询失败`, `Checked ${result.accounts.length} account(s); ${failed} failed`) });
      } else {
        setNotice(meta.id, { kind: "ok", text: L(`已刷新 ${result.accounts.length} 个账号余额`, `Refreshed balances for ${result.accounts.length} account(s)`) });
      }
    } catch (cause) {
      setNotice(meta.id, { kind: "error", text: hostErrorMessage(cause, L("刷新余额失败，请稍后重试。", "Failed to refresh balances; try again.")) });
    } finally {
      finishAction(meta.id);
    }
  };

  const claimText = (result: OfmClaimAllResult): string => {
    const summary = result.summary;
    const parts: string[] = [];
    if (summary.claimed > 0) parts.push(L(`已领取 ${summary.claimed} 个账号`, `claimed on ${summary.claimed}`));
    if (summary.alreadyClaimed > 0) parts.push(L(`已领过 ${summary.alreadyClaimed} 个`, `${summary.alreadyClaimed} already claimed`));
    if (summary.inactive > 0) parts.push(L(`不可领 ${summary.inactive} 个`, `${summary.inactive} inactive`));
    if (summary.failed > 0) parts.push(L(`失败 ${summary.failed} 个`, `${summary.failed} failed`));
    const gains: string[] = [];
    if (summary.totalByUnit.token > 0) gains.push(`+${formatTokenAmount(summary.totalByUnit.token)}`);
    if (summary.totalByUnit.credit > 0) gains.push(`+${formatCreditAmount(summary.totalByUnit.credit)} ${L("积分", "credits")}`);
    let text = `${L("一键领取完成", "Daily claim finished")}：${parts.join(" · ") || L("今日暂无可领取额度", "nothing to claim today")}`;
    if (gains.length > 0) text += ` · ${gains.join(" · ")}`;
    const actionable = result.results.find((item) => item.actionRequired && item.message)?.message;
    if (actionable) text += ` · ${actionable}`;
    const failedMessage = result.results.find((item) => item.kind === "failed" && item.message)?.message;
    if (summary.failed > 0 && failedMessage) text += `（${failedMessage}）`;
    return text;
  };

  const handleClaim = async (meta: OfmAppMeta) => {
    if (!tryStart(meta.id, "claim")) return;
    setNotice(meta.id, undefined);
    try {
      const result = await runAppClaimAll(client, { provider: meta.id });
      if (!result.ok) {
        setNotice(meta.id, { kind: "error", text: result.message ?? L("一键领取失败，请稍后重试。", "Claim failed; try again.") });
        return;
      }
      setNotice(meta.id, { kind: result.summary.failed > 0 ? "info" : "ok", text: claimText(result) });
      const refreshed = await runAppBalance(client, { provider: meta.id });
      if (refreshed.ok) setBalances((previous) => ({ ...previous, [meta.id]: refreshed }));
    } catch (cause) {
      setNotice(meta.id, { kind: "error", text: hostErrorMessage(cause, L("一键领取失败，请稍后重试。", "Claim failed; try again.")) });
    } finally {
      finishAction(meta.id);
    }
  };

  const handleLoginSuccess = (message: string) => {
    const provider = login?.meta;
    setLogin(null);
    if (provider) {
      setNotice(provider.id, { kind: "ok", text: message });
      setBalances((previous) => {
        const next = { ...previous };
        delete next[provider.id];
        return next;
      });
    }
    void loadStatus(false);
  };

  const handleLoginClose = () => {
    setLogin(null);
    void loadStatus(false);
  };

  const handleDeleteAccount = async (meta: OfmAppMeta, account: OfmAppAccount): Promise<OfmAccountRemoveResult> => {
    try {
      const result = await runAppAccountRemove(client, { provider: meta.id, accountId: account.id });
      if (!result.ok) return result;
      const nickname = account.nickname || account.accountName || account.phone || account.id;
      setSnapshot((previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          providers: previous.providers.map((entry) => {
            if (entry.status.id !== meta.id) return entry;
            const nextAccounts = entry.accounts.filter((item) => item.id !== account.id);
            const statusAccounts = entry.status.accounts;
            return {
              ...entry,
              accounts: nextAccounts,
              status: {
                ...entry.status,
                accounts: {
                  ...statusAccounts,
                  total: nextAccounts.length,
                  enabled: nextAccounts.filter((item) => item.enabled).length,
                  ...(typeof statusAccounts.pending === "number" ? { pending: Math.max(0, statusAccounts.pending - 1) } : {}),
                },
              },
            };
          }),
        };
      });
      setBalances((previous) => {
        const current = previous[meta.id];
        if (!current) return previous;
        return {
          ...previous,
          [meta.id]: { ...current, accounts: current.accounts.filter((item) => item.accountId !== account.id) },
        };
      });
      setNotice(meta.id, { kind: "ok", text: L(`已删除账号 ${nickname}`, `Removed account ${nickname}`) });
      void loadStatus(false);
      return result;
    } catch (cause) {
      return { ok: false, message: hostErrorMessage(cause, L("删除账号失败，请稍后重试。", "Failed to remove the account; try again.")) };
    }
  };

  const handleModelsChanged = async (): Promise<OfmSyncModelsResult | null> => {
    await loadStatus(false);
    if (!snapshot?.synced) return null;
    try {
      const result = await runAppsSync(client);
      if (!result.ok) {
        setSyncNotice({ kind: "error", text: result.message || L("同步 OFM 模型失败。", "Failed to sync OFM models.") });
        return result;
      }
      setSyncNotice({ kind: "ok", text: result.message || L(`已同步 ${result.models} 个模型`, `Synced ${result.models} models`) });
      onSynced?.();
      await loadStatus(false);
      return result;
    } catch (cause) {
      const message = hostErrorMessage(cause, L("同步 OFM 模型失败。", "Failed to sync OFM models."));
      setSyncNotice({ kind: "error", text: message });
      return { ok: false, models: 0, freeModels: 0, message };
    }
  };

  const trimmedQuery = query.trim().toLowerCase();
  const matches = (...fields: Array<string | undefined>) => !trimmedQuery || fields.some((field) => field?.toLowerCase().includes(trimmedQuery));
  const visibleMetas = useMemo(
    () => OFM_APP_METAS.filter((meta) => matches(meta.name, meta.vendor, meta.desc, meta.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trimmedQuery],
  );
  const totalApps = visibleMetas.length;
  const providerById = (id: OfmAppProviderId) => snapshot?.providers.find((item) => item.status.id === id);
  const available = snapshot?.available === true && !statusError;
  const version = snapshot?.version;
  const stateLabel = preview
    ? L("预览数据", "Preview data")
    : loading && !snapshot
      ? L("正在启动…", "Starting…")
      : available
        ? L("运行中", "Running")
        : L("不可用", "Unavailable");

  return (
    <section className="pc-category ofm-category" data-group="OFM" aria-label="OFM">
      <header className="pc-group-head">
        <span className="pc-group-icon tone-rose"><Icon name="package" /></span>
        <span className="pc-group-title">
          <span className="pc-group-name">OFM<span className="pc-group-count">{totalApps}</span></span>
          <span className="pc-group-desc">{L("通过 OFM 接入有道、字节、阿里、讯飞、商汤、MiniMax、智谱等应用账号，支持余额查询与一键领取。", "Connect accounts for Youdao, ByteDance, Alibaba, iFlytek, SenseTime, MiniMax, Zhipu and more through OFM, with balance checks and one-click claims.")}</span>
        </span>
      </header>

      <div className={`ofm-hero${available ? "" : " is-down"}`}>
        <div className="ofm-hero-info">
          <div className="ofm-service-line">
            <span className={`ofm-service-dot${available ? " is-on" : ""}`} aria-hidden="true" />
            <b>{L("OFM 本地服务", "OFM local service")}</b>
            <span className={`ofm-service-state${available ? " is-on" : ""}`}>{stateLabel}</span>
            {version ? <span className="ofm-version">v{version}</span> : null}
            {loading && snapshot ? <span className="ofm-spinner sm" aria-hidden="true" /> : null}
          </div>
          <div className="ofm-stats">
            <span className="ofm-stat"><span className="ofm-stat-num">{snapshot?.totalModels ?? 0}</span>{L("渠道登录模型", "channel models")}</span>
            <span className={`ofm-stat${snapshot?.synced ? " is-synced" : ""}`}><span className="ofm-stat-num">{snapshot?.synced ? snapshot.syncedModels : 0}</span>{L("已同步受管模型", "managed models")}</span>
            {snapshot?.synced ? <span className="chip green xs"><Icon name="check" extra="xs" />{L("已接入 Tarness", "Connected to Tarness")}</span> : <span className="chip gray xs">{L("尚未同步", "Not synced")}</span>}
          </div>
        </div>
        <div className="ofm-hero-actions">
          <button type="button" className="btn small outline" disabled={preview || loading} onClick={() => { void handleRefresh(); }}>
            {loading ? <span className="ofm-spinner" aria-hidden="true" /> : <Icon name="refresh" extra="sm" />}
            {L("刷新状态", "Refresh")}
          </button>
          <button type="button" className="btn small primary" disabled={preview || syncing || loading || !available} onClick={() => { void handleSync(); }} title={!available ? L("OFM 服务当前不可用", "OFM service is unavailable") : L("把 OFM 模型同步为 Tarness 受管供应商", "Sync OFM models into a managed Tarness provider")}>
            {syncing ? <span className="ofm-spinner" aria-hidden="true" /> : <Icon name="download" extra="sm" />}
            {syncing ? L("同步中…", "Syncing…") : L("同步模型", "Sync models")}
          </button>
        </div>
      </div>

      {syncNotice ? (
        <div className={`ofm-panel-notice is-${syncNotice.kind}`} role="status">
          <Icon name={syncNotice.kind === "error" ? "alert" : "check"} extra="sm" />
          <span>{syncNotice.text}</span>
        </div>
      ) : null}

      {loading && !snapshot ? (
        <div className="ofm-loading-card" role="status">
          <span className="ofm-spinner" aria-hidden="true" />
          <div><b>{L("正在启动 OFM 服务…", "Starting OFM service…")}</b><span>{L("首次启动会在本机拉起 OFM，需要几秒钟。", "The first launch starts OFM locally and takes a few seconds.")}</span></div>
        </div>
      ) : null}

      {!loading && (!available || statusError) ? (
        <div className="ofm-unavailable-card" role="alert">
          <span className="ofm-unavailable-icon"><Icon name="alert" /></span>
          <div>
            <b>{statusError ? L("无法连接 OFM 服务", "Could not reach the OFM service") : L("OFM 服务暂不可用", "OFM service is unavailable")}</b>
            <p>{statusError ?? snapshot?.message ?? L("请检查内置服务是否完整，然后重试。", "Check that the bundled service is present, then retry.")}</p>
          </div>
          <button type="button" className="btn small outline" disabled={preview || loading} onClick={() => { void handleRefresh(); }}><Icon name="refresh" extra="sm" />{L("重试", "Retry")}</button>
        </div>
      ) : null}

      {preview ? <div className="ofm-preview-note"><Icon name="info" extra="sm" />{L("当前为界面预览模式：OFM 服务不会在预览中启动，实际使用请打开真实工作区。", "Preview mode: the OFM service is not started here; open a real workspace to use it.")}</div> : null}

      {visibleMetas.length > 0 ? (
        <div className="ofm-app-grid">
          {visibleMetas.map((meta) => (
            <OfmChannelCard
              key={meta.id}
              meta={meta}
              provider={providerById(meta.id)}
              available={available}
              preview={preview}
              zh={zh}
              balance={balances[meta.id]}
              notice={notices[meta.id]}
              busyAction={busy[meta.id]}
              onAdd={() => { void handleAdd(meta); }}
              onBalance={() => { void handleBalance(meta); }}
              onClaim={() => { void handleClaim(meta); }}
              onManageAccounts={() => { setManageModelsFor(null); setManageAccountsFor(meta); }}
              onManageModels={() => { setManageAccountsFor(null); setManageModelsFor(meta); }}
            />
          ))}
        </div>
      ) : (
        <div className="pc-empty">{L("没有匹配的 OFM 应用。", "No OFM apps match your search.")}</div>
      )}

      {login ? (
        <OfmLoginDialog
          client={client}
          zh={zh}
          provider={login.meta}
          mode={login.mode}
          accountId={login.accountId}
          loginUrl={login.loginUrl}
          reused={login.reused}
          onClose={handleLoginClose}
          onSuccess={handleLoginSuccess}
        />
      ) : null}

      {manageAccountsFor ? (
        <OfmAccountsDialog
          meta={manageAccountsFor}
          provider={providerById(manageAccountsFor.id)}
          balance={balances[manageAccountsFor.id]}
          zh={zh}
          preview={preview}
          onClose={() => setManageAccountsFor(null)}
          onDelete={(account) => handleDeleteAccount(manageAccountsFor, account)}
        />
      ) : null}

      {manageModelsFor ? (
        <OfmModelsDialog
          client={client}
          meta={manageModelsFor}
          zh={zh}
          preview={preview}
          onClose={() => setManageModelsFor(null)}
          onChanged={handleModelsChanged}
        />
      ) : null}
    </section>
  );
}