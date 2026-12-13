/**
 * The canvas route of the workbench.
 *
 * Tarness draws on `basketikun/infinite-canvas` instead of the ported studio
 * canvas editor, and that canvas is a desktop window of its own: it streams
 * images/video from its own runtime and talks to the agent over MCP. So this
 * route is a launcher + status page, not a second canvas implementation —
 * opening the window is the only action it offers.
 *
 * The desktop exposes `ompStudioCanvas` through the preload bridge; when it is
 * absent (a renderer dev server without Electron) the page says so instead of
 * pretending a button would work.
 */

import { useCallback, useEffect, useState } from "react";
import { Icon } from "../icons";

type CanvasStatus = { readonly state: "stopped" | "starting" | "running" | "failed"; readonly ready: boolean; readonly error?: string };
type OpenMode = "new" | "recent" | "choose";

const LABEL: Record<CanvasStatus["state"], string> = {
  stopped: "未启动",
  starting: "启动中",
  running: "运行中",
  failed: "启动失败",
};

const STATUS_COLOR: Record<CanvasStatus["state"], string> = {
  stopped: "var(--text-3)",
  starting: "var(--text-3)",
  running: "var(--green)",
  failed: "var(--danger)",
};

export default function InfiniteCanvasPage() {
  const api = globalThis.ompStudioCanvas;
  const [status, setStatus] = useState<CanvasStatus | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (api === undefined) return;
    try {
      setStatus(await api.status());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  const open = async (mode: OpenMode): Promise<void> => {
    if (api === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      setStatus(await api.open(mode));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const state = status?.state ?? "stopped";

  return (
    <div className="canvas-launcher" style={{ display: "flex", flexDirection: "column", gap: 18, padding: "28px 32px", maxWidth: 760 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <Icon name="canvas" />
        <h2 style={{ margin: 0, fontSize: 18 }}>无限画布</h2>
        <span
          style={{
            marginLeft: "auto",
            fontSize: 12,
            color: STATUS_COLOR[state],
            border: "1px solid currentColor",
            borderRadius: 999,
            padding: "2px 10px",
          }}
        >
          {LABEL[state]}
        </span>
      </div>

      <p style={{ margin: 0, lineHeight: 1.7, color: "var(--text-3)" }}>
        画布运行在独立的桌面窗口中，使用 basketikun/infinite-canvas，不依赖浏览器页面。它以 MCP 服务器形式接入本工作台，会话里的 Agent
        可以直接在画布上新建节点、出图、连线。
      </p>

      {api === undefined ? (
        <p style={{ margin: 0, color: "var(--danger)" }}>当前渲染进程没有桌面画布接口：请在 Tarness 桌面应用中打开本页。</p>
      ) : (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void open("recent")}>
            打开画布
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void open("new")}>
            新建画布
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void open("choose")}>
            选择已有画布
          </button>
          <span style={{ alignSelf: "center", fontSize: 12, color: "var(--text-3)" }}>或使用 ⌘⇧I / 托盘菜单</span>
        </div>
      )}

      {(error ?? status?.error) === undefined ? null : (
        <p style={{ margin: 0, fontSize: 13, color: "var(--danger)" }}>{error ?? status?.error}</p>
      )}
    </div>
  );
}
