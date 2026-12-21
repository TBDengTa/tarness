import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type {
  OfmAppModel,
  OfmMaxContextState,
  OfmModelCatalogInfo,
  OfmSyncModelsResult,
  StudioClient,
} from "@tarness/client-contract";
import { Brand } from "../../brands";
import { Icon } from "../../icons";
import { hostErrorMessage } from "../../hostError";
import {
  runAppModelClearDead,
  runAppModelMaxContext,
  runAppModelsList,
  runAppModelSetAllDisabled,
  runAppModelSetDisabled,
} from "./apps";
import type { OfmAppMeta } from "./OfmChannelCard";

type ModelFilter = "all" | "enabled" | "disabled" | "dead";
type DialogNotice = { readonly kind: "ok" | "info" | "error"; readonly text: string };

export interface OfmModelsDialogProps {
  readonly client: StudioClient;
  readonly meta: OfmAppMeta;
  readonly zh: boolean;
  readonly preview: boolean;
  readonly onClose: () => void;
  /** Refresh panel status and, when already synced, re-sync the managed Tarness provider. */
  readonly onChanged: () => Promise<OfmSyncModelsResult | null>;
}

export function OfmModelsDialog({ client, meta, zh, preview, onClose, onChanged }: OfmModelsDialogProps) {
  const L = (zhText: string, enText: string) => zh ? zhText : enText;
  const [models, setModels] = useState<ReadonlyArray<OfmAppModel>>([]);
  const [maxContext, setMaxContext] = useState<OfmMaxContextState | undefined>(undefined);
  const [catalog, setCatalog] = useState<OfmModelCatalogInfo | undefined>(undefined);
  const [loading, setLoading] = useState(!preview);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<DialogNotice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ModelFilter>("all");
  const [confirmAll, setConfirmAll] = useState(false);
  const anyBusy = busy !== null;

  const loadModels = useCallback(async () => {
    if (preview) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const result = await runAppModelsList(client, { provider: meta.id });
      if (!result.ok) {
        setLoadError(result.message ?? L("读取模型列表失败，请稍后重试。", "Failed to load models; try again."));
        return;
      }
      setModels(result.models);
      setMaxContext(result.maxContext);
      setCatalog(result.catalog);
    } catch (cause) {
      setLoadError(hostErrorMessage(cause, L("读取模型列表失败，请稍后重试。", "Failed to load models; try again.")));
    } finally {
      setLoading(false);
    }
  }, [client, meta.id, preview]);

  useEffect(() => {
    if (preview) {
      setLoading(false);
      return;
    }
    void loadModels();
  }, [loadModels, preview]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !anyBusy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anyBusy, onClose]);

  const counts = useMemo(() => ({
    all: models.length,
    enabled: models.filter((model) => !model.disabled && !model.dead).length,
    disabled: models.filter((model) => model.disabled).length,
    dead: models.filter((model) => model.dead).length,
  }), [models]);

  const filteredModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return models.filter((model) => {
      if (filter === "enabled" && (model.disabled || model.dead)) return false;
      if (filter === "disabled" && !model.disabled) return false;
      if (filter === "dead" && !model.dead) return false;
      if (!needle) return true;
      return model.name.toLowerCase().includes(needle) || model.id.toLowerCase().includes(needle);
    });
  }, [filter, models, query]);

  const allEnabled = models.length > 0 && models.every((model) => !model.disabled);
  const allDisabled = models.length > 0 && models.every((model) => model.disabled);

  const runAfterChange = async (savedText: string) => {
    setNotice({ kind: "ok", text: savedText });
    try {
      const synced = await onChanged();
      if (!synced) return;
      if (synced.ok) {
        setNotice({
          kind: "ok",
          text: `${savedText} · ${synced.message || L(`已同步 ${synced.models} 个模型`, `Synced ${synced.models} models`)}`,
        });
      } else {
        setNotice({
          kind: "info",
          text: `${savedText} · ${L("同步到 Tarness 失败：", "Tarness sync failed: ")}${synced.message ?? ""}`,
        });
      }
    } catch (cause) {
      setNotice({
        kind: "info",
        text: `${savedText} · ${L("同步到 Tarness 失败：", "Tarness sync failed: ")}${hostErrorMessage(cause, "")}`,
      });
    }
  };

  const toggleModel = async (model: OfmAppModel, nextDisabled: boolean) => {
    if (preview || anyBusy) return;
    setBusy(`model:${model.id}`);
    setActionError(null);
    setNotice(null);
    try {
      const result = await runAppModelSetDisabled(client, { provider: meta.id, modelId: model.id, disabled: nextDisabled });
      if (!result.ok) {
        setActionError(result.message ?? L("保存模型状态失败，请稍后重试。", "Failed to save model state; try again."));
        return;
      }
      setModels((previous) => previous.map((item) => item.id === model.id ? { ...item, disabled: nextDisabled } : item));
      await runAfterChange(nextDisabled
        ? L(`已停用 ${model.name}`, `Disabled ${model.name}`)
        : L(`已启用 ${model.name}`, `Enabled ${model.name}`));
    } catch (cause) {
      setActionError(hostErrorMessage(cause, L("保存模型状态失败，请稍后重试。", "Failed to save model state; try again.")));
    } finally {
      setBusy(null);
    }
  };

  const restoreDead = async (model: OfmAppModel) => {
    if (preview || anyBusy) return;
    setBusy(`dead:${model.id}`);
    setActionError(null);
    setNotice(null);
    try {
      const result = await runAppModelClearDead(client, { provider: meta.id, modelId: model.id });
      if (!result.ok) {
        setActionError(result.message ?? L("恢复失效模型失败，请稍后重试。", "Failed to restore the model; try again."));
        return;
      }
      setModels((previous) => previous.map((item) => item.id === model.id ? { ...item, dead: false } : item));
      await runAfterChange(L(`已恢复显示 ${model.name}`, `Restored ${model.name}`));
    } catch (cause) {
      setActionError(hostErrorMessage(cause, L("恢复失效模型失败，请稍后重试。", "Failed to restore the model; try again.")));
    } finally {
      setBusy(null);
    }
  };

  const setAllDisabled = async (disabled: boolean) => {
    if (preview || anyBusy) return;
    setConfirmAll(false);
    setBusy("all");
    setActionError(null);
    setNotice(null);
    try {
      const result = await runAppModelSetAllDisabled(client, { provider: meta.id, disabled });
      if (!result.ok) {
        setActionError(result.message ?? L("批量修改模型失败，请稍后重试。", "Failed to update models in bulk; try again."));
        return;
      }
      setModels((previous) => previous.map((item) => item.dead && disabled ? item : { ...item, disabled }));
      await runAfterChange(disabled
        ? L("已停用全部模型", "Disabled all models")
        : L("已启用全部模型", "Enabled all models"));
    } catch (cause) {
      setActionError(hostErrorMessage(cause, L("批量修改模型失败，请稍后重试。", "Failed to update models in bulk; try again.")));
    } finally {
      setBusy(null);
    }
  };

  const toggleMaxContext = async () => {
    if (preview || anyBusy || !maxContext || maxContext.overriddenByEnv) return;
    const nextOn = !maxContext.on;
    setBusy("max");
    setActionError(null);
    setNotice(null);
    try {
      const result = await runAppModelMaxContext(client, { provider: meta.id, on: nextOn });
      if (!result.ok) {
        setActionError(result.message ?? L("保存最大上下文设置失败，请稍后重试。", "Failed to save max context setting; try again."));
        return;
      }
      setMaxContext(result.maxContext ?? { ...maxContext, on: nextOn });
      await runAfterChange(nextOn
        ? L("已开启最大上下文模式", "Enabled max context mode")
        : L("已关闭最大上下文模式", "Disabled max context mode"));
    } catch (cause) {
      setActionError(hostErrorMessage(cause, L("保存最大上下文设置失败，请稍后重试。", "Failed to save max context setting; try again.")));
    } finally {
      setBusy(null);
    }
  };

  const filterButtons: ReadonlyArray<{ readonly id: ModelFilter; readonly label: string; readonly count: number }> = [
    { id: "all", label: L("全部", "All"), count: counts.all },
    { id: "enabled", label: L("已启用", "Enabled"), count: counts.enabled },
    { id: "disabled", label: L("已停用", "Disabled"), count: counts.disabled },
    { id: "dead", label: L("已失效", "Dead"), count: counts.dead },
  ];

  const dialog = (
    <div className="ofm-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !anyBusy) onClose(); }}>
      <div className="ofm-modal ofm-manage-modal ofm-models-modal" role="dialog" aria-modal="true" aria-labelledby="ofm-models-title">
        <div className="ofm-modal-head">
          <span className="ofm-modal-brand"><Brand id={meta.id} name={meta.name} extra="sm" /></span>
          <div>
            <h3 id="ofm-models-title">{L(`管理模型 · ${meta.name}`, `Manage models · ${meta.name}`)}</h3>
            <p>{meta.vendor} · {L(`${counts.all} 个模型，${counts.enabled} 个可用`, `${counts.all} model(s), ${counts.enabled} available`)}</p>
          </div>
          <button type="button" className="ofm-icon-btn" aria-label={L("关闭", "Close")} disabled={anyBusy} onClick={onClose}><Icon name="x" extra="sm" /></button>
        </div>

        <div className="ofm-modal-body">
          {preview ? (
            <div className="ofm-preview-note">
              <Icon name="info" extra="sm" />
              {L("当前为预览模式，不能修改模型；实际工作区中可在这里管理模型开关。", "Preview mode cannot edit models; manage model switches here in a real workspace.")}
            </div>
          ) : null}

          <div className="ofm-model-toolbar">
            <label className="pc-search ofm-model-search">
              <Icon name="search" extra="sm" />
              <input
                className="pc-search-input"
                value={query}
                aria-label={L("搜索模型", "Search models")}
                placeholder={L("搜索模型名称或 ID…", "Search model name or ID…")}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query ? (
                <button type="button" className="pc-search-clear" aria-label={L("清空搜索", "Clear search")} onClick={() => setQuery("")}><Icon name="x" extra="xs" /></button>
              ) : null}
            </label>
            <div className="ofm-model-bulk">
              <button type="button" className="btn small outline" disabled={preview || anyBusy || loading || allEnabled} onClick={() => { void setAllDisabled(false); }}>
                <Icon name="check" extra="sm" />
                {L("全部启用", "Enable all")}
              </button>
              <button type="button" className="btn small outline danger" disabled={preview || anyBusy || loading || allDisabled} onClick={() => { setConfirmAll(true); setActionError(null); }}>
                <Icon name="x" extra="sm" />
                {L("全部停用", "Disable all")}
              </button>
            </div>
          </div>

          <div className="ofm-model-filters" role="group" aria-label={L("按模型状态筛选", "Filter models by status")}>
            {filterButtons.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`ofm-filter-btn${filter === item.id ? " is-active" : ""}`}
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
                <span>{item.count}</span>
              </button>
            ))}
          </div>

          {confirmAll ? (
            <div className="ofm-confirm-bar" role="group" aria-label={L("确认停用全部模型", "Confirm disabling all models")}>
              <span>{L(`确认停用 ${meta.name} 的全部模型？停用后可在本窗口重新启用。`, `Disable all ${meta.name} models? You can re-enable them here.`)}</span>
              <div className="ofm-confirm-actions">
                <button type="button" className="btn small outline" disabled={anyBusy} onClick={() => setConfirmAll(false)}>{L("取消", "Cancel")}</button>
                <button type="button" className="ofm-row-btn danger solid" disabled={anyBusy} onClick={() => { void setAllDisabled(true); }}>
                  {busy === "all" ? <span className="ofm-spinner sm" aria-hidden="true" /> : <Icon name="x" extra="xs" />}
                  {L("确认停用", "Confirm disable")}
                </button>
              </div>
            </div>
          ) : null}

          {notice ? <div className={`ofm-card-notice is-${notice.kind}`} role="status"><Icon name={notice.kind === "error" ? "alert" : notice.kind === "ok" ? "check" : "info"} extra="sm" /><span>{notice.text}</span></div> : null}
          {actionError ? <div className="ofm-inline-error" role="alert"><Icon name="alert" extra="sm" /><span>{actionError}</span></div> : null}

          {meta.id === "trae" && maxContext ? (
            <div className="ofm-maxctx-row">
              <div className="ofm-maxctx-text">
                <b>{L("最大上下文模式", "Max context mode")}</b>
                <span>
                  {maxContext.overriddenByEnv
                    ? L("当前由环境变量 DSH_TRAE_MAX_MODE 控制，界面内不可修改。", "Controlled by DSH_TRAE_MAX_MODE; change it in the environment.")
                    : L("让 Trae 模型使用 OFM 支持的最大上下文窗口。", "Use the largest context window supported by OFM for Trae models.")}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={maxContext.on}
                aria-label={L("最大上下文模式", "Max context mode")}
                className={`ofm-switch${maxContext.on ? " is-on" : ""}`}
                disabled={preview || anyBusy || maxContext.overriddenByEnv === true}
                onClick={() => { void toggleMaxContext(); }}
              >
                <span />
              </button>
            </div>
          ) : null}

          {catalog?.source === "static-snapshot" ? (
            <div className="ofm-model-catalog-note">
              <Icon name="info" extra="xs" />
              {L(`模型目录来自内置静态参考${catalog.snapshotDate ? `（${catalog.snapshotDate}）` : ""}`, `Model catalog comes from the bundled static reference${catalog.snapshotDate ? ` (${catalog.snapshotDate})` : ""}`)}
            </div>
          ) : null}

          {loading ? (
            <div className="ofm-model-state" role="status">
              <span className="ofm-spinner" aria-hidden="true" />
              <span>{L("正在读取模型目录…", "Loading model catalog…")}</span>
            </div>
          ) : loadError ? (
            <div className="ofm-model-state is-error" role="alert">
              <Icon name="alert" />
              <span>{loadError}</span>
              <button type="button" className="btn small outline" onClick={() => { void loadModels(); }}><Icon name="refresh" extra="sm" />{L("重试", "Retry")}</button>
            </div>
          ) : models.length === 0 ? (
            <div className="ofm-manage-empty">
              <span className="ofm-manage-empty-icon"><Icon name="layers" /></span>
              <b>{L("该应用暂无可管理的模型", "No models to manage for this app")}</b>
              <span>{L("请确认 OFM 服务可用，稍后重新打开此窗口。", "Make sure the OFM service is available, then reopen this window.")}</span>
            </div>
          ) : filteredModels.length === 0 ? (
            <div className="ofm-manage-empty">
              <span className="ofm-manage-empty-icon"><Icon name="search" /></span>
              <b>{L("没有匹配的模型", "No models match your filters")}</b>
              <span>{L("试试清空搜索词或切换状态筛选。", "Try clearing the search or choosing another status filter.")}</span>
            </div>
          ) : (
            <ul className="ofm-model-list">
              {filteredModels.map((model) => {
                const modelBusy = busy === `model:${model.id}` || busy === `dead:${model.id}`;
                return (
                  <li key={model.id} className={`ofm-model-row${model.disabled ? " is-disabled" : ""}${model.dead ? " is-dead" : ""}`} data-model-id={model.id}>
                    <span className="ofm-model-main">
                      <span className="ofm-model-name-line">
                        <span className="ofm-model-name">{model.name}</span>
                        {model.isFree ? <span className="chip green xs">{L("免费", "Free")}</span> : null}
                        {model.dead ? <span className="chip red xs">{L("已失效", "Dead")}</span> : model.disabled ? <span className="chip gray xs">{L("已停用", "Disabled")}</span> : null}
                      </span>
                      <span className="ofm-model-id">{model.id}</span>
                    </span>
                    <span className="ofm-model-action">
                      {modelBusy ? <span className="ofm-spinner sm" aria-hidden="true" /> : null}
                      {model.dead ? (
                        <button type="button" className="ofm-row-btn" disabled={preview || anyBusy} onClick={() => { void restoreDead(model); }}>
                          <Icon name="refresh" extra="xs" />
                          {L("恢复显示", "Restore")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={!model.disabled}
                          aria-label={model.disabled ? L(`启用 ${model.name}`, `Enable ${model.name}`) : L(`停用 ${model.name}`, `Disable ${model.name}`)}
                          className={`ofm-switch${model.disabled ? "" : " is-on"}`}
                          disabled={preview || anyBusy}
                          onClick={() => { void toggleModel(model, !model.disabled); }}
                        >
                          <span />
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="ofm-modal-foot">
            <span className="ofm-modal-hint">{L("模型改动会写入 OFM 配置；已同步时自动更新 Tarness 受管供应商的模型列表。", "Changes are saved to OFM; when synced, the managed Tarness provider updates automatically.")}</span>
            <button type="button" className="btn small outline" disabled={anyBusy} onClick={onClose}>{L("关闭", "Close")}</button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}