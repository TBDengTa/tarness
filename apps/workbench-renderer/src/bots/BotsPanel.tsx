import { useCallback, useEffect, useState } from "react";
import type { BotRunView, BotSummaryView, StudioClient } from "@tarness/client-contract";
import { useI18n } from "../i18n";
import { hostErrorMessage } from "../hostError";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { PanelFrame } from "../ui/PanelFrame";
import { Table, type TableColumn } from "../ui/Table";

export interface BotListModel {
  readonly bots: readonly BotSummaryView[];
  readonly runs: readonly BotRunView[];
  readonly diagnostics: readonly string[];
}

const EMPTY: BotListModel = { bots: [], runs: [], diagnostics: [] };

/** Minimal Bots panel: lists disk-backed bot definitions and their scheduled runs. */
export function BotsPanel({ client, visible = true, initial }: { readonly client?: StudioClient | null | undefined; readonly visible?: boolean; readonly initial?: BotListModel }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [data, setData] = useState<BotListModel>(initial ?? EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!visible || !client || initial) return;
    setBusy(true);
    setError("");
    try {
      setData(await client.query("bot.list", {}));
    } catch (cause) {
      setError(hostErrorMessage(cause, zh ? "读取 Bots 失败" : "Failed to load bots"));
    } finally {
      setBusy(false);
    }
  }, [client, initial, visible, zh]);

  useEffect(() => { void load(); }, [load]);

  const botColumns: readonly TableColumn<BotSummaryView>[] = [
    { key: "name", header: zh ? "名称" : "Name", render: (bot) => <strong>{bot.name}</strong> },
    { key: "purpose", header: zh ? "用途" : "Purpose", render: (bot) => bot.purpose },
    { key: "triggers", header: zh ? "触发" : "Triggers", render: (bot) => bot.triggers.map((trigger) => <Badge key={trigger} tone="neutral">{trigger}</Badge>) },
    { key: "branch", header: zh ? "基线" : "Base", render: (bot) => <code>{bot.baseBranch}</code> },
  ];
  const runColumns: readonly TableColumn<BotRunView>[] = [
    { key: "bot", header: zh ? "Bot" : "Bot", render: (run) => run.botId },
    { key: "event", header: zh ? "事件" : "Event", render: (run) => `${run.eventKind} · ${run.eventId}` },
    { key: "branch", header: zh ? "分支" : "Branch", render: (run) => <code>{run.branch}</code> },
    { key: "status", header: zh ? "状态" : "Status", align: "end", render: (run) => <Badge tone={run.status === "started" ? "success" : "danger"}>{run.status}</Badge> },
  ];

  return (
    <PanelFrame
      title="Bots"
      subtitle={zh ? `${data.bots.length} 个 Bot · ${data.runs.length} 次运行` : `${data.bots.length} bots · ${data.runs.length} runs`}
      actions={<Button size="small" variant="outline" onClick={() => void load()} disabled={!client || busy}>{zh ? "刷新" : "Refresh"}</Button>}
      flush
    >
      <div className="bots-panel-body">
        {error ? <p role="alert" className="bots-panel-error">{error}</p> : null}
        {data.diagnostics.length ? (
          <div className="bots-panel-diagnostics" role="status">
            {data.diagnostics.map((line, index) => <p key={index}>{line}</p>)}
          </div>
        ) : null}
        <section className="bots-panel-section" aria-label={zh ? "Bot 定义" : "Bot definitions"}>
          <h3>{zh ? "定义" : "Definitions"}</h3>
          <Table
            ariaLabel={zh ? "Bot 列表" : "Bot list"}
            columns={botColumns}
            rows={data.bots}
            rowKey={(bot) => bot.id}
            empty={<EmptyState title={zh ? "还没有 Bot 定义" : "No bots yet"} hint={zh ? "在 profile 的 bots 目录放置 Markdown 定义。" : "Drop Markdown definitions into the profile bots directory."} />}
          />
        </section>
        <section className="bots-panel-section" aria-label={zh ? "运行记录" : "Run history"}>
          <h3>{zh ? "运行记录" : "Runs"}</h3>
          <Table
            ariaLabel={zh ? "运行记录" : "Bot runs"}
            columns={runColumns}
            rows={data.runs}
            rowKey={(run) => run.id}
            empty={<EmptyState title={zh ? "还没有运行" : "No runs yet"} />}
          />
        </section>
      </div>
    </PanelFrame>
  );
}
