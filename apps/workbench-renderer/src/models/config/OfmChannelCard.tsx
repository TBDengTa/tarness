import type { OfmAppProviderId, OfmAppProviderSnapshot, OfmCreditsBalanceResult } from "@tarness/client-contract";
import { Brand } from "../../brands";
import { Icon } from "../../icons";

export interface OfmAppMeta {
  readonly id: OfmAppProviderId;
  readonly name: string;
  readonly vendor: string;
  readonly desc: string;
  readonly loginMode: "url" | "sms";
  readonly loginHint?: string;
}

export interface OfmCardNotice {
  readonly kind: "ok" | "error" | "info";
  readonly text: string;
}

export function formatCreditAmount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

export function formatTokenAmount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000_000) return `${Number((value / 1_000_000_000).toFixed(2))}B Token`;
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(2))}M Token`;
  if (value >= 10_000) return `${Number((value / 10_000).toFixed(1))}万 Token`;
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value)} Token`;
}

export interface OfmChannelCardProps {
  readonly meta: OfmAppMeta;
  readonly provider: OfmAppProviderSnapshot | undefined;
  readonly available: boolean;
  readonly preview: boolean;
  readonly zh: boolean;
  readonly balance: OfmCreditsBalanceResult | undefined;
  readonly notice: OfmCardNotice | undefined;
  readonly busyAction: "add" | "balance" | "claim" | undefined;
  readonly onAdd: () => void;
  readonly onBalance: () => void;
  readonly onClaim: () => void;
  readonly onManageAccounts: () => void;
  readonly onManageModels: () => void;
}

export function OfmChannelCard({ meta, provider, available, preview, zh, balance, notice, busyAction, onAdd, onBalance, onClaim, onManageAccounts, onManageModels }: OfmChannelCardProps) {
  const L = (zhText: string, enText: string) => zh ? zhText : enText;
  const accounts = provider?.accounts ?? [];
  const totalAccounts = provider?.status.accounts.total ?? accounts.length;
  const enabledAccounts = provider?.status.accounts.enabled ?? accounts.filter((account) => account.enabled).length;
  const modelCount = provider?.status.models.total ?? 0;
  const closed = provider?.status.closed === true;
  const anyBusy = busyAction !== undefined;
  const blocked = !available || preview;
  const noAccounts = totalAccounts === 0;
  const emptyReason = noAccounts ? L("请先增加账号，再刷新余额或一键领取。", "Add an account first to refresh balance or claim daily credits.") : undefined;

  const stateChip = !available
    ? { cls: "gray", text: L("服务未就绪", "Service unavailable") }
    : closed
      ? { cls: "red", text: L("渠道已关闭", "Channel closed") }
      : totalAccounts > 0
        ? { cls: "green", text: L(`${enabledAccounts}/${totalAccounts} 已启用`, `${enabledAccounts}/${totalAccounts} enabled`) }
        : { cls: "gray", text: L("未接入账号", "No account") };

  return (
    <article className={`ofm-app-card${totalAccounts > 0 ? " has-accounts" : ""}${closed ? " is-closed" : ""}`} data-provider={meta.id}>
      <header className="ofm-app-head">
        <span className="ofm-app-brand"><Brand id={meta.id} name={meta.name} extra="sm" /></span>
        <span className="ofm-app-title">
          <span className="ofm-app-name">{meta.name}</span>
          <span className="ofm-app-vendor">{meta.vendor}</span>
        </span>
        <span className={`chip xs ${stateChip.cls}`}>{stateChip.text}</span>
      </header>
      <p className="ofm-app-desc">{meta.desc}</p>
      <div className="ofm-app-meta">
        <button
          type="button"
          className="ofm-meta-btn"
          disabled={blocked}
          onClick={onManageModels}
          title={blocked ? L("OFM 服务当前不可用", "OFM service is unavailable") : L("查看并管理该应用的模型开关与失效模型", "View and manage model switches and dead models for this app")}
        >
          <Icon name="sliders" extra="xs" />
          {L(`管理模型 · ${modelCount}`, `Manage models · ${modelCount}`)}
        </button>
        <button
          type="button"
          className="ofm-meta-btn"
          disabled={blocked}
          onClick={onManageAccounts}
          title={blocked ? L("OFM 服务当前不可用", "OFM service is unavailable") : L("查看全部账号并删除不需要的账号", "View all accounts and remove unwanted ones")}
        >
          <Icon name="user" extra="xs" />
          {L(`管理账号 · ${totalAccounts}`, `Manage accounts · ${totalAccounts}`)}
        </button>
        {meta.loginMode === "sms" ? <span className="chip blue xs">{L("短信登录", "SMS sign-in")}</span> : null}
      </div>

      <div className="ofm-accounts">
        {noAccounts ? (
          <div className="ofm-accounts-empty">
            <Icon name="user" extra="sm" />
            <span>{emptyReason ?? L("还没有账号，点击「增加账号」开始登录。", "No accounts yet. Click “Add account” to sign in.")}</span>
          </div>
        ) : (
          <ul className="ofm-account-list">
            {accounts.slice(0, 4).map((account) => {
              const row = balance?.accounts.find((item) => item.accountId === account.id);
              const nickname = account.nickname || account.accountName || account.phone || account.id;
              const subtitle = [account.accountName && account.accountName !== nickname ? account.accountName : "", account.phone && account.phone !== nickname ? account.phone : ""].filter(Boolean).join(" · ");
              let balanceText: string;
              let balanceClass = "is-muted";
              if (!balance) {
                balanceText = L("余额未刷新", "Balance not refreshed");
              } else if (!row) {
                balanceText = "—";
              } else if (row.balance === null) {
                balanceText = row.error ? L(`查询失败：${row.error}`, `Failed: ${row.error}`) : L("查询失败", "Balance unavailable");
                balanceClass = "is-error";
              } else {
                balanceText = `${formatCreditAmount(row.balance.total)} ${L("积分", "credits")}`;
                balanceClass = row.balance.total > 0 ? "is-ok" : "is-zero";
              }
              const packageTitle = row?.balance?.packages.length
                ? row.balance.packages.map((pack) => `${pack.name}: ${formatCreditAmount(pack.remaining)} ${pack.unit}${pack.active ? "" : L("（已失效）", " (expired)")}`).join("\n")
                : undefined;
              return (
                <li key={account.id} className={`ofm-account-row${account.enabled ? "" : " is-disabled"}`}>
                  <span className="ofm-account-avatar" aria-hidden="true">{Array.from(nickname)[0]?.toUpperCase() ?? "?"}</span>
                  <span className="ofm-account-main">
                    <span className="ofm-account-name" title={account.refreshError ? `${account.refreshError}` : undefined}>{nickname}{account.enabled ? null : <span className="chip gray xs">{L("已停用", "Disabled")}</span>}</span>
                    {subtitle ? <span className="ofm-account-sub">{subtitle}</span> : null}
                  </span>
                  <span className={`ofm-account-balance ${balanceClass}`} title={packageTitle ?? row?.error}>{balanceText}</span>
                </li>
              );
            })}
            {accounts.length > 4 ? <li className="ofm-account-more">{L(`另有 ${accounts.length - 4} 个账号，可点击「管理账号」查看全部`, `+${accounts.length - 4} more accounts — use “Manage accounts” to view all`)}</li> : null}
          </ul>
        )}
      </div>

      {notice ? (
        <div className={`ofm-card-notice is-${notice.kind}`} role="status">
          <Icon name={notice.kind === "error" ? "alert" : notice.kind === "ok" ? "check" : "info"} extra="sm" />
          <span>{notice.text}</span>
        </div>
      ) : null}

      <footer className="ofm-app-actions">
        <button type="button" className="ofm-act-btn primary" disabled={blocked || anyBusy} onClick={onAdd} title={blocked ? L("OFM 服务当前不可用", "OFM service is unavailable") : meta.loginHint}>
          {busyAction === "add" ? <span className="ofm-spinner" aria-hidden="true" /> : <Icon name="plus" extra="sm" />}
          {L("增加账号", "Add account")}
        </button>
        <button type="button" className="ofm-act-btn" disabled={blocked || anyBusy || noAccounts} onClick={onBalance} title={blocked ? L("OFM 服务当前不可用", "OFM service is unavailable") : emptyReason ?? L("向应用官方服务强制刷新余额", "Force-refresh balances from the app service")}>
          {busyAction === "balance" ? <span className="ofm-spinner" aria-hidden="true" /> : <Icon name="refresh" extra="sm" />}
          {L("刷新余额", "Refresh balance")}
        </button>
        <button type="button" className="ofm-act-btn" disabled={blocked || anyBusy || noAccounts} onClick={onClaim} title={blocked ? L("OFM 服务当前不可用", "OFM service is unavailable") : emptyReason ?? L("一键领取该应用下所有账号的今日额度", "Claim today’s credits for every account")}>
          {busyAction === "claim" ? <span className="ofm-spinner" aria-hidden="true" /> : <Icon name="sparkles" extra="sm" />}
          {L("一键领取", "Claim all")}
        </button>
      </footer>
    </article>
  );
}