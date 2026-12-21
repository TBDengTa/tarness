import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { OfmAccountRemoveResult, OfmAppAccount, OfmAppProviderSnapshot, OfmCreditsBalanceResult } from "@tarness/client-contract";
import { Brand } from "../../brands";
import { Icon } from "../../icons";
import { formatCreditAmount, type OfmAppMeta } from "./OfmChannelCard";

export interface OfmAccountsDialogProps {
  readonly meta: OfmAppMeta;
  readonly provider: OfmAppProviderSnapshot | undefined;
  readonly balance: OfmCreditsBalanceResult | undefined;
  readonly zh: boolean;
  readonly preview: boolean;
  readonly onClose: () => void;
  readonly onDelete: (account: OfmAppAccount) => Promise<OfmAccountRemoveResult>;
}

function nicknameOf(account: OfmAppAccount): string {
  return account.nickname || account.accountName || account.phone || account.id;
}

export function OfmAccountsDialog({ meta, provider, balance, zh, preview, onClose, onDelete }: OfmAccountsDialogProps) {
  const L = (zhText: string, enText: string) => zh ? zhText : enText;
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const accounts = provider?.accounts ?? [];
  const totalAccounts = provider?.status.accounts.total ?? accounts.length;
  const enabledAccounts = provider?.status.accounts.enabled ?? accounts.filter((account) => account.enabled).length;
  const busy = deletingId !== null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const removeAccount = async (account: OfmAppAccount) => {
    if (preview || busy) return;
    setDeletingId(account.id);
    setError(null);
    setNotice(null);
    try {
      const result = await onDelete(account);
      if (!result.ok) {
        setError(result.message ?? L("删除账号失败，请稍后重试。", "Failed to remove the account; try again."));
        return;
      }
      setConfirmId(null);
      setNotice(L(`已删除账号 ${nicknameOf(account)}`, `Removed account ${nicknameOf(account)}`));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : L("删除账号失败，请稍后重试。", "Failed to remove the account; try again."));
    } finally {
      setDeletingId(null);
    }
  };

  const dialog = (
    <div className="ofm-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div className="ofm-modal ofm-manage-modal ofm-accounts-modal" role="dialog" aria-modal="true" aria-labelledby="ofm-accounts-title">
        <div className="ofm-modal-head">
          <span className="ofm-modal-brand"><Brand id={meta.id} name={meta.name} extra="sm" /></span>
          <div>
            <h3 id="ofm-accounts-title">{L(`管理账号 · ${meta.name}`, `Manage accounts · ${meta.name}`)}</h3>
            <p>{meta.vendor} · {L(`${totalAccounts} 个账号，${enabledAccounts} 个已启用`, `${totalAccounts} account(s), ${enabledAccounts} enabled`)}</p>
          </div>
          <button type="button" className="ofm-icon-btn" aria-label={L("关闭", "Close")} disabled={busy} onClick={onClose}><Icon name="x" extra="sm" /></button>
        </div>

        <div className="ofm-modal-body">
          {preview ? (
            <div className="ofm-preview-note">
              <Icon name="info" extra="sm" />
              {L("当前为预览模式，不能删除账号；实际工作区中可在这里管理全部账号。", "Preview mode cannot remove accounts; manage them here in a real workspace.")}
            </div>
          ) : null}

          <div className="ofm-manage-summary">
            <span className="ofm-summary-chip"><Icon name="user" extra="xs" />{L(`共 ${totalAccounts} 个账号`, `${totalAccounts} accounts`)}</span>
            <span className="ofm-summary-chip is-ok"><span className="ofm-service-dot is-on" aria-hidden="true" />{L(`已启用 ${enabledAccounts} 个`, `${enabledAccounts} enabled`)}</span>
            {provider?.status.accounts.pending ? (
              <span className="ofm-summary-chip is-warn">{L(`等待登录 ${provider.status.accounts.pending} 个`, `${provider.status.accounts.pending} pending`)}</span>
            ) : null}
          </div>

          {notice ? <div className="ofm-inline-ok" role="status"><Icon name="check" extra="sm" /><span>{notice}</span></div> : null}
          {error ? <div className="ofm-inline-error" role="alert"><Icon name="alert" extra="sm" /><span>{error}</span></div> : null}

          {accounts.length === 0 ? (
            <div className="ofm-manage-empty">
              <span className="ofm-manage-empty-icon"><Icon name="user" /></span>
              <b>{L("暂无可管理的账号", "No accounts to manage")}</b>
              <span>{L("关闭此窗口后点击「增加账号」登录接入。", "Close this window and click “Add account” to sign in.")}</span>
            </div>
          ) : (
            <ul className="ofm-manage-list">
              {accounts.map((account) => {
                const nickname = nicknameOf(account);
                const subtitle = [account.accountName && account.accountName !== nickname ? account.accountName : "", account.phone && account.phone !== nickname ? account.phone : ""].filter(Boolean).join(" · ");
                const row = balance?.accounts.find((item) => item.accountId === account.id);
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
                const confirming = confirmId === account.id;
                const deleting = deletingId === account.id;
                return (
                  <li key={account.id} className={`ofm-manage-item${account.enabled ? "" : " is-disabled"}`} data-account-id={account.id}>
                    <div className="ofm-manage-row">
                      <span className="ofm-account-avatar" aria-hidden="true">{Array.from(nickname)[0]?.toUpperCase() ?? "?"}</span>
                      <span className="ofm-account-main">
                        <span className="ofm-account-name" title={account.refreshError ?? undefined}>
                          {nickname}
                          {account.enabled ? null : <span className="chip gray xs">{L("已停用", "Disabled")}</span>}
                        </span>
                        {subtitle ? <span className="ofm-account-sub">{subtitle}</span> : null}
                      </span>
                      <span className={`ofm-account-balance ${balanceClass}`} title={packageTitle ?? row?.error}>{balanceText}</span>
                      <button
                        type="button"
                        className="ofm-row-btn danger"
                        disabled={preview || busy}
                        title={preview ? L("预览模式不可删除账号", "Accounts cannot be removed in preview mode") : L("删除该账号及其登录凭据", "Remove this account and its stored credentials")}
                        onClick={() => { setConfirmId(account.id); setError(null); setNotice(null); }}
                      >
                        <Icon name="trash" extra="xs" />
                        {L("删除", "Remove")}
                      </button>
                    </div>
                    {confirming ? (
                      <div className="ofm-confirm-bar" role="group" aria-label={L("确认删除账号", "Confirm account removal")}>
                        <span>{L(`确认删除 ${nickname}？账号及其登录凭据将从本机移除。`, `Remove ${nickname}? The account and its stored credentials will be removed locally.`)}</span>
                        <div className="ofm-confirm-actions">
                          <button type="button" className="btn small outline" disabled={busy} onClick={() => setConfirmId(null)}>{L("取消", "Cancel")}</button>
                          <button type="button" className="ofm-row-btn danger solid" disabled={busy} onClick={() => { void removeAccount(account); }}>
                            {deleting ? <span className="ofm-spinner sm" aria-hidden="true" /> : <Icon name="trash" extra="xs" />}
                            {deleting ? L("删除中…", "Removing…") : L("确认删除", "Confirm remove")}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="ofm-modal-foot">
            <span className="ofm-modal-hint">{L("删除账号会同时移除保存在本机的登录凭据，操作不可撤销。", "Removing an account also deletes its stored local credentials. This cannot be undone.")}</span>
            <button type="button" className="btn small outline" disabled={busy} onClick={onClose}>{L("关闭", "Close")}</button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}