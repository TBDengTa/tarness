import { useCallback, useEffect, useRef, useState } from "react";
import { useAnnotationActions } from "../annotations/Annotations";
import type { DesignModeApi, DesignModeBounds } from "../../../workbench/src/design-mode-shared";
import "../design/designMode.css";

/** Convert a renderer element rectangle to main-window content coordinates. */
export function boundsOf(element: Element | null): DesignModeBounds | undefined {
  if (!element) return undefined;
  const rect = element.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return undefined;
  return {
    x: Math.max(0, Math.round(rect.left)),
    y: Math.max(0, Math.round(rect.top)),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };
}

export function DesignModePane({ zh = false, onInsert, onNotice }: {
  zh?: boolean;
  onInsert?: (text: string) => void;
  onNotice?: (message: string) => void;
}) {
  const api: DesignModeApi | undefined = globalThis.ompStudioDesignMode;
  const actions = useAnnotationActions();
  const insert = onInsert ?? actions?.insertPrompt;
  const [url, setUrl] = useState("http://localhost:3000");
  const [sessionId, setSessionId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [prompt, setPrompt] = useState("");
  const [preview, setPreview] = useState<{ name: string; dataUrl: string; width: number; height: number }>();
  const stageRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<string | undefined>(undefined);

  const reportNotice = useCallback((message: string) => {
    setNotice(message);
    onNotice?.(message);
  }, [onNotice]);

  const syncBounds = useCallback(() => {
    const id = sessionRef.current;
    const bounds = boundsOf(stageRef.current);
    if (!api || !id || !bounds) return;
    void api.setBounds(id, bounds).catch(() => undefined);
  }, [api]);

  useEffect(() => {
    if (!api || !sessionId) return;
    const stage = stageRef.current;
    if (!stage) return;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => syncBounds()) : undefined;
    observer?.observe(stage);
    window.addEventListener("resize", syncBounds);
    window.addEventListener("scroll", syncBounds, true);
    syncBounds();
    return () => { observer?.disconnect(); window.removeEventListener("resize", syncBounds); window.removeEventListener("scroll", syncBounds, true); };
  }, [api, sessionId, syncBounds]);

  useEffect(() => () => {
    const id = sessionRef.current;
    sessionRef.current = undefined;
    if (api && id) void api.close(id).catch(() => undefined);
  }, [api]);

  const open = async () => {
    if (!api || busy) return;
    const trimmed = url.trim();
    if (trimmed === "") { setError(zh ? "请输入要打开的网址" : "Enter a page URL"); return; }
    const bounds = boundsOf(stageRef.current);
    if (!bounds) { setError(zh ? "设计模式面板尚未布局" : "The design-mode stage is not laid out yet"); return; }
    setBusy(true); setError(""); setNotice(""); setPreview(undefined); setPrompt("");
    try {
      const previous = sessionRef.current;
      if (previous) await api.close(previous).catch(() => undefined);
      const opened = await api.open({ url: trimmed, bounds });
      sessionRef.current = opened.sessionId;
      setSessionId(opened.sessionId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };

  const pick = async () => {
    if (!api || !sessionRef.current || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api.pick(sessionRef.current);
      if (result.cancelled) { reportNotice(zh ? "已取消拾取" : "Pick cancelled"); return; }
      if (!result.prompt) throw new Error(zh ? "页面没有返回可用的元素捕获" : "The page did not return a usable element capture");
      setPrompt(result.prompt);
      if (result.screenshot) setPreview({ ...result.screenshot });
      if (insert) {
        insert(result.prompt);
        reportNotice(zh ? "已将 HTML / CSS / 截图引用送入输入框" : "HTML / CSS / screenshot reference inserted into the composer");
      } else {
        setError(zh ? "当前没有可用的输入框插入通道" : "No composer insertion channel is available");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };

  const close = async () => {
    const id = sessionRef.current;
    sessionRef.current = undefined;
    setSessionId(undefined); setPreview(undefined); setPrompt(""); setNotice("");
    if (api && id) await api.close(id).catch(() => undefined);
  };

  if (!api) {
    return <section className="design-mode-pane" aria-label={zh ? "设计模式" : "Design mode"}>
      <p role="status" className="design-mode-empty">
        {zh ? "设计模式需要桌面端窗口（Electron）才能内嵌网页并截图；当前环境未暴露该能力。" : "Design mode needs the desktop Electron window to embed a page and capture screenshots; this environment does not expose it."}
      </p>
    </section>;
  }

  return <section className="design-mode-pane" aria-label={zh ? "设计模式" : "Design mode"}>
    <form className="design-mode-bar" onSubmit={event => { event.preventDefault(); void open(); }}>
      <input className="input" aria-label={zh ? "设计模式网址" : "Design mode URL"} value={url} disabled={busy} onChange={event => setUrl(event.target.value)} placeholder="https://example.com" />
      <button type="submit" className="btn small primary" disabled={busy}>{busy ? "…" : zh ? "打开页面" : "Open page"}</button>
      <button type="button" className="btn small outline" disabled={!sessionId || busy} onClick={() => void pick()}>{zh ? "拾取元素" : "Pick element"}</button>
      <button type="button" className="btn small outline" disabled={!sessionId} onClick={() => void close()}>{zh ? "关闭页面" : "Close page"}</button>
    </form>
    {error ? <p role="alert" className="design-mode-error">{error}</p> : null}
    {notice ? <p role="status" className="design-mode-notice">{notice}</p> : null}
    <div ref={stageRef} className="design-mode-stage" aria-label={zh ? "内嵌页面" : "Embedded page"}>
      {!sessionId ? <p className="design-mode-hint">{zh ? "打开一个网页，然后点击「拾取元素」在页面中点选。" : "Open a page, then choose Pick element and click something on it."}</p> : null}
    </div>
    {preview ? <div className="design-mode-preview">
      <img src={preview.dataUrl} alt={preview.name} />
      <span className="muted small">{preview.name} · {preview.width}×{preview.height}</span>
    </div> : null}
    {prompt ? <pre className="design-mode-prompt" aria-label={zh ? "生成的 Prompt" : "Generated prompt"}>{prompt}</pre> : null}
  </section>;
}
