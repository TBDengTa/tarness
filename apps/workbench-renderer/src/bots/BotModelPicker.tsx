/**
 * Bot 的模型 / 思考强度胶囊，复用对话 Composer 的 ComposerModelMenu 与 ThinkingSliderPopover，
 * 让 Bots 的底部输入栏和对话一样能选模型、调思考强度（Orca 的 Bot 也有 per-bot 的模型选择）。
 *
 * 选择结果持久化在 Bot 的 markdown 定义里（`model: provider/id`、`thinking: high`），
 * 派单 `bot.run` 时由 Host 写进 `session.create`，所以这个 Bot 的会话从第一轮起就用它。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { BotSummaryView, ModelConfigReadModel, ModelRoleRecord, SessionThinkingSelector, StudioClient } from "@tarness/client-contract";
import { SESSION_THINKING_SELECTORS, clampRoleThinking, roleThinkingControl } from "@tarness/client-contract";
import { ComposerModelMenu } from "../ComposerModelPicker";
import { ThinkingSliderPopover } from "../composer/ThinkingSlider";
import { hostErrorMessage } from "../hostError";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { providerIconStore } from "../models/providerIcon/providerIconStore";
import { MODEL_THINKING } from "../preview/modelConfigFixtures";
import { surfaceWindow, useSurfaceDocument } from "../dock/SurfaceContext";

export interface BotModelPatch {
  /** `null` clears the stored selector (falls back to the default role). */
  readonly model?: string | null;
  /** `null` clears the stored level (falls back to the model's default). */
  readonly thinking?: string | null;
}

interface BotModelPickerProps {
  readonly client?: StudioClient | null;
  readonly bot: BotSummaryView;
  /** Persist the patch on the bot; resolves `true` when the save succeeded. */
  readonly onPatch: (patch: BotModelPatch) => Promise<boolean>;
}

type MenuKind = "none" | "model" | "thinking";

function modelShortName(selector: string): string {
  const tail = selector.split("/").pop() ?? selector;
  return tail.split(":")[0] || selector;
}

function isThinkingSelector(value: string): value is SessionThinkingSelector {
  return SESSION_THINKING_SELECTORS.includes(value as SessionThinkingSelector);
}

/** Runtime/mocks can hand back a partial object; only a real catalog is usable. */
export function isModelCatalog(value: ModelConfigReadModel | null | undefined): value is ModelConfigReadModel {
  return Boolean(value) && Array.isArray(value?.availableModels) && Array.isArray(value?.providers) && Array.isArray(value?.roles);
}

export function BotModelPicker({ client, bot, onPatch }: BotModelPickerProps) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const [menu, setMenu] = useState<MenuKind>("none");
  const [data, setData] = useState<ModelConfigReadModel | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    setLoading(true);
    client.query("models.get", {}).then((next) => {
      if (cancelled) return;
      if (!isModelCatalog(next)) {
        setData(null);
        setLoadError(copy("模型目录不可用", "Model catalog is unavailable"));
        return;
      }
      providerIconStore(false).remember(next.providers);
      setData(next);
      setLoadError(next.unavailableReason ?? "");
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setLoadError(hostErrorMessage(cause, copy("模型目录读取失败", "Could not load model catalog")));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [client, refresh, zh]);

  const win = surfaceWindow(useSurfaceDocument());
  useEffect(() => {
    if (menu === "none") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMenu("none");
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [menu, win]);

  const models = data?.availableModels ?? [];
  const bySelector = useMemo(() => new Map(models.map((model) => [model.selector, model])), [models]);
  const rolesWithModel = useMemo(
    () => (data?.roles ?? []).filter((role) => role.primary !== "" && role.issue === undefined),
    [data],
  );
  const defaultRole = rolesWithModel.find((role) => role.id === "default") ?? rolesWithModel.find((role) => role.primary !== "");
  const hasOwnModel = bot.model !== undefined && bot.model !== "";
  const effectiveSelector = hasOwnModel ? (bot.model ?? "") : defaultRole?.primary ?? "";
  const selectedModel = bySelector.get(effectiveSelector);
  let modelLabel: string;
  if (effectiveSelector === "") {
    modelLabel = copy("默认模型", "Default model");
  } else if (hasOwnModel) {
    modelLabel = selectedModel?.name ?? modelShortName(effectiveSelector);
  } else {
    modelLabel = copy(`默认 · ${selectedModel?.name ?? modelShortName(effectiveSelector)}`, `Default · ${selectedModel?.name ?? modelShortName(effectiveSelector)}`);
  }

  const control = roleThinkingControl(selectedModel);
  let fallbackThinking = "off";
  if (!control.disabled) {
    const requiresEffort = selectedModel?.thinkingConfig?.requiresEffort === true;
    if (requiresEffort) fallbackThinking = selectedModel?.thinkingConfig?.defaultLevel ?? control.ids[0] ?? "off";
  }
  /* No per-bot level yet: an unbound bot follows the default role, so show the role's own level. */
  const inheritedThinking = hasOwnModel ? undefined : defaultRole?.thinking;
  const requestedThinking = bot.thinking === undefined || bot.thinking === "" ? inheritedThinking : bot.thinking;
  const clampedThinking = clampRoleThinking(requestedThinking, selectedModel) || fallbackThinking;
  const thinkingItems = MODEL_THINKING.filter((item) => control.ids.includes(item.id));
  const thinkingLabel = thinkingItems.find((item) => item.id === clampedThinking)?.label ?? "—";

  const openMenu = (kind: Exclude<MenuKind, "none">) => {
    if (menu === kind) {
      setMenu("none");
      return;
    }
    if (menu === "none") setRefresh((value) => value + 1);
    setMenu(kind);
  };
  const closeMenu = useCallback(() => setMenu("none"), []);

  const commit = async (patch: BotModelPatch): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      return await onPatch(patch);
    } finally {
      setBusy(false);
    }
  };

  const chooseRole = (role: ModelRoleRecord) => {
    setMenu("none");
    if (busy) return;
    const model = bySelector.get(role.primary);
    let raw: string | undefined;
    if (role.thinking === "auto") raw = model?.reasoning === false ? undefined : "auto";
    else raw = clampRoleThinking(role.thinking, model);
    const thinking = raw !== undefined && raw !== "" && isThinkingSelector(raw) ? raw : null;
    void commit({ model: role.primary, thinking });
  };

  const chooseModel = (selector: string, thinking?: SessionThinkingSelector) => {
    setMenu("none");
    if (busy) return;
    const model = bySelector.get(selector);
    const desired = clampRoleThinking(thinking ?? bot.thinking, model);
    void commit({ model: selector, thinking: desired === "" ? null : desired });
  };

  const commitThinking = async (id: string): Promise<boolean> => {
    if (!isThinkingSelector(id)) return false;
    return commit({ thinking: id });
  };

  const isRoleSelected = (role: ModelRoleRecord): boolean => {
    if (!hasOwnModel) {
      if (defaultRole === undefined) return false;
      return role.id === defaultRole.id;
    }
    if (role.primary !== bot.model) return false;
    return bot.thinking === undefined || bot.thinking === "" || bot.thinking === (role.thinking ?? "");
  };

  const isModelSelected = (selector: string): boolean => selector === effectiveSelector;
  const errorText = loadError === "" ? null : loadError;

  return (
    <>
      <span className="cmp-pill-wrap">
        <button
          type="button"
          className="pill-btn meta-model cmp-responsive-pill"
          aria-haspopup="menu"
          aria-expanded={menu === "model"}
          aria-label={copy("选择模型", "Select model")}
          aria-description={modelLabel}
          data-tip={`${copy("模型", "Model")}: ${modelLabel}`}
          disabled={busy || client === null || client === undefined}
          onClick={() => openMenu("model")}
        >
          <Icon name="cpu" extra="sm" />
          <span className="cmp-pill-label">{modelLabel}</span>
          <Icon name="chevron-d" extra="sm cmp-pill-caret" />
        </button>
        {menu === "model" ? (
          <ComposerModelMenu
            data={data}
            loading={loading}
            loadError={errorText}
            preview={false}
            allowConfigured
            disabled={busy}
            isRoleSelected={isRoleSelected}
            isModelSelected={isModelSelected}
            onChooseRole={chooseRole}
            onChooseModel={chooseModel}
            onClose={closeMenu}
          />
        ) : null}
      </span>
      <span className="cmp-pill-wrap">
        <button
          type="button"
          className="pill-btn cmp-responsive-pill"
          aria-haspopup="dialog"
          aria-expanded={menu === "thinking"}
          aria-label={copy("思考强度", "Reasoning effort")}
          aria-description={thinkingLabel}
          data-tip={`${copy("思考强度", "Reasoning effort")}: ${thinkingLabel}`}
          disabled={busy || selectedModel === undefined || control.disabled}
          onClick={() => openMenu("thinking")}
        >
          <Icon name="brain" extra="sm" />
          <span className="cmp-pill-label">{thinkingLabel}</span>
          <Icon name="chevron-d" extra="sm cmp-pill-caret" />
        </button>
        <ThinkingSliderPopover
          open={menu === "thinking"}
          items={thinkingItems}
          value={clampedThinking}
          unverified={selectedModel?.thinkingConfig?.unverified === true}
          onCommit={commitThinking}
          onClose={closeMenu}
        />
      </span>
    </>
  );
}