import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StudioClient } from "@tarness/client-contract";
import { Brand } from "../../brands";
import { Icon } from "../../icons";
import { hostErrorMessage } from "../../hostError";
import { runAppAccountAdd, runAppAccountRemove, runAppLoginPoll, runAppSendSms, runAppSubmitSms } from "./apps";

export interface OfmLoginApp {
  readonly id: string;
  readonly name: string;
  readonly vendor: string;
}

export interface OfmLoginDialogProps {
  readonly client: StudioClient;
  readonly zh: boolean;
  readonly provider: OfmLoginApp;
  readonly mode: "url" | "sms";
  readonly accountId?: string | undefined;
  readonly loginUrl?: string | undefined;
  readonly reused?: boolean | undefined;
  readonly onClose: () => void;
  readonly onSuccess: (message: string) => void;
}

export function OfmLoginDialog({ client, zh, provider, mode: initialMode, accountId: initialAccountId, loginUrl: initialLoginUrl, reused = false, onClose, onSuccess }: OfmLoginDialogProps) {
  const L = (zhText: string, enText: string) => zh ? zhText : enText;
  const [mode, setMode] = useState<"url" | "sms">(initialMode);
  const [accountId, setAccountId] = useState(initialAccountId ?? "");
  const [loginUrl, setLoginUrl] = useState(initialLoginUrl ?? "");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [waitStatus, setWaitStatus] = useState<"waiting" | "success" | "error" | "expired">("waiting");
  const [openedTick, setOpenedTick] = useState(0);
  const finishedRef = useRef(false);
  const pollingRef = useRef(false);
  const cancellingRef = useRef(false);
  const createdAccountRef = useRef(initialAccountId && !reused ? initialAccountId : "");
  const reusedRef = useRef(reused);

  const finish = (message: string) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onSuccess(message);
  };

  const cancel = async () => {
    if (cancellingRef.current) return;
    cancellingRef.current = true;
    finishedRef.current = true;
    const created = createdAccountRef.current;
    if (created && !reusedRef.current) {
      try {
        await runAppAccountRemove(client, { provider: provider.id as never, accountId: created });
      } catch {
        // Closing must not trap the user if cleanup fails.
      }
    }
    onClose();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") void cancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (mode !== "url" || !accountId) return;
    let disposed = false;
    const startedAt = Date.now();
    const tick = async () => {
      if (disposed || pollingRef.current || finishedRef.current) return;
      pollingRef.current = true;
      try {
        const result = await runAppLoginPoll(client, { provider: provider.id as never, accountId });
        if (disposed) return;
        if (result.done) {
          if (result.success !== false && !result.error) {
            setWaitStatus("success");
            finish(L(`已接入 ${provider.name}`, `${provider.name} connected`));
          } else {
            finishedRef.current = true;
            setWaitStatus("error");
            setError(result.error ?? L("登录未完成，请重试。", "Sign-in did not complete; try again."));
          }
        } else if (Date.now() - startedAt > 10 * 60 * 1000) {
          finishedRef.current = true;
          setWaitStatus("expired");
        }
      } catch (cause) {
        if (!disposed) setError(hostErrorMessage(cause, L("登录操作失败，请重试。", "Sign-in failed; try again.")));
      } finally {
        pollingRef.current = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, 2200);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [mode, accountId, client, provider.id, provider.name, zh]);

  const openLoginPage = () => {
    if (!loginUrl) return;
    if (waitStatus === "error" || waitStatus === "expired") {
      finishedRef.current = false;
      setWaitStatus("waiting");
      setError(null);
    }
    window.open(loginUrl, "_blank", "noopener,noreferrer");
    setOpenedTick((value) => value + 1);
  };

  const sendSms = async () => {
    const trimmedPhone = phone.trim();
    if (!trimmedPhone) {
      setError(L("请先输入手机号。", "Enter a phone number first."));
      return;
    }
    setSending(true);
    setError(null);
    setInfo(null);
    try {
      let account = accountId;
      if (!account) {
        const added = await runAppAccountAdd(client, { provider: provider.id as never, phone: trimmedPhone });
        if (!added.ok || !added.accountId) {
          setError(added.message ?? L("创建登录会话失败。", "Could not create a sign-in session."));
          return;
        }
        account = added.accountId;
        createdAccountRef.current = account;
        reusedRef.current = added.reused === true;
        setAccountId(account);
        if (added.loginMode === "url" && added.loginUrl) {
          setMode("url");
          setLoginUrl(added.loginUrl);
          window.open(added.loginUrl, "_blank", "noopener,noreferrer");
          return;
        }
      }
      const sent = await runAppSendSms(client, { provider: provider.id as never, accountId: account, phone: trimmedPhone });
      if (!sent.ok) {
        setError(sent.message ?? L("验证码发送失败。", "Could not send the verification code."));
        return;
      }
      setCodeSent(true);
      setInfo(L(`验证码已发送至 ${trimmedPhone}`, `Verification code sent to ${trimmedPhone}`));
    } catch (cause) {
      setError(hostErrorMessage(cause, L("登录操作失败，请重试。", "Sign-in failed; try again.")));
    } finally {
      setSending(false);
    }
  };

  const submitSms = async () => {
    if (!accountId || !code.trim()) {
      setError(L("请输入收到的验证码。", "Enter the verification code you received."));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await runAppSubmitSms(client, { provider: provider.id as never, accountId, code: code.trim() });
      if (result.ok && result.done) {
        finish(L(`已接入 ${provider.name}`, `${provider.name} connected`));
        return;
      }
      setError(result.error ?? L("验证码校验失败，请重试。", "Verification failed; try again."));
    } catch (cause) {
      setError(hostErrorMessage(cause, L("登录操作失败，请重试。", "Sign-in failed; try again.")));
    } finally {
      setSubmitting(false);
    }
  };

  const dialog = (
    <div className="ofm-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) void cancel(); }}>
      <div className="ofm-modal" role="dialog" aria-modal="true" aria-labelledby="ofm-login-title">
        <div className="ofm-modal-head">
          <span className="ofm-modal-brand"><Brand id={provider.id} name={provider.name} extra="sm" /></span>
          <div>
            <h3 id="ofm-login-title">{L(`登录 ${provider.name}`, `Sign in to ${provider.name}`)}</h3>
            <p>{provider.vendor} · {L("通过 OFM 本地服务接入", "Connected through OFM")}</p>
          </div>
          <button type="button" className="ofm-icon-btn" aria-label={L("关闭", "Close")} onClick={() => { void cancel(); }}><Icon name="x" extra="sm" /></button>
        </div>

        {mode === "url" ? (
          <div className="ofm-modal-body">
            <ol className="ofm-login-steps">
              <li>{L("点击下方按钮，在浏览器中打开授权页面。", "Open the authorization page in your browser.")}</li>
              <li>{L("在浏览器里完成登录，本窗口会自动检测结果并完成接入。", "Complete sign-in in the browser; this window detects it automatically.")}</li>
            </ol>
            <div className={`ofm-login-state${waitStatus === "error" || waitStatus === "expired" ? " is-error" : waitStatus === "success" ? " is-ok" : ""}`} role="status">
              {waitStatus === "success" ? <Icon name="check" extra="sm" /> : waitStatus === "waiting" ? <span className="ofm-spinner" aria-hidden="true" /> : <Icon name="alert" extra="sm" />}
              <span>
                {waitStatus === "success"
                  ? L("登录成功，正在刷新账号列表…", "Signed in. Refreshing accounts…")
                  : waitStatus === "expired"
                    ? L("等待登录超时，请重新发起登录。", "Sign-in timed out. Start again.")
                    : waitStatus === "error"
                      ? L("登录未完成，请重新打开登录页或重试。", "Sign-in did not complete. Reopen the page or try again.")
                      : `${L("已打开登录页，等待授权…", "Waiting for authorization…")}${openedTick > 0 ? " · " + L(`已提醒打开 ${openedTick} 次`, `${openedTick} open prompt${openedTick > 1 ? "s" : ""}`) : ""}`}
              </span>
            </div>
            {error ? <div className="ofm-inline-error" role="alert"><Icon name="alert" extra="sm" />{error}</div> : null}
            <div className="ofm-modal-actions">
              <button type="button" className="btn small outline" onClick={() => { void cancel(); }}>{L("取消", "Cancel")}</button>
              <button type="button" className="btn small primary" onClick={openLoginPage}><Icon name="external" extra="sm" />{L("打开登录页", "Open sign-in page")}</button>
            </div>
            <p className="ofm-modal-hint">{L("若浏览器没有自动打开，请点击「打开登录页」。登录成功后无需复制任何内容。", "If the browser did not open, click “Open sign-in page”. Nothing needs to be copied after signing in.")}</p>
          </div>
        ) : (
          <div className="ofm-modal-body">
            <p className="ofm-modal-lead">{L(`输入 ${provider.name} 绑定的手机号，获取短信验证码完成接入。`, `Enter the phone number bound to ${provider.name} and verify it by SMS.`)}</p>
            <div className="field">
              <label htmlFor="ofm-sms-phone">{L("手机号", "Phone number")}</label>
              <div className="ofm-inline-field">
                <input id="ofm-sms-phone" className="input mono" inputMode="tel" autoComplete="tel" placeholder="13800000000" value={phone} disabled={codeSent || sending} onChange={(event) => setPhone(event.target.value)} />
                <button type="button" className="btn small outline" disabled={sending || codeSent || !phone.trim()} onClick={() => { void sendSms(); }}>
                  {sending ? L("发送中…", "Sending…") : codeSent ? L("已发送", "Sent") : L("发送验证码", "Send code")}
                </button>
              </div>
            </div>
            {codeSent ? (
              <div className="field">
                <label htmlFor="ofm-sms-code">{L("短信验证码", "SMS code")}</label>
                <div className="ofm-inline-field">
                  <input id="ofm-sms-code" className="input mono" inputMode="numeric" autoComplete="one-time-code" placeholder={L("6 位验证码", "6-digit code")} value={code} onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !submitting) void submitSms(); }} />
                  <button type="button" className="btn small primary" disabled={submitting || !code.trim()} onClick={() => { void submitSms(); }}>
                    {submitting ? L("验证中…", "Verifying…") : L("完成登录", "Verify & sign in")}
                  </button>
                </div>
              </div>
            ) : null}
            {info ? <div className="ofm-inline-ok" role="status"><Icon name="check" extra="sm" />{info}</div> : null}
            {error ? <div className="ofm-inline-error" role="alert"><Icon name="alert" extra="sm" />{error}</div> : null}
            <div className="ofm-modal-actions">
              {codeSent ? <button type="button" className="btn small ghost" onClick={() => { setCodeSent(false); setCode(""); setError(null); setInfo(null); }}>{L("更换手机号", "Change number")}</button> : <span />}
              <button type="button" className="btn small outline" onClick={() => { void cancel(); }}>{L("取消", "Cancel")}</button>
            </div>
            <p className="ofm-modal-hint">{L("验证码只发送给应用官方服务，不会保存在 Tarness。", "The code goes directly to the app’s official service and is not stored by Tarness.")}</p>
          </div>
        )}
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}