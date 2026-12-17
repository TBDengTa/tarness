import { Select } from "../ui/Select";
import { useI18n } from "../i18n";
import { AUTOCOMPLETE_MAX_VISIBLE_RANGE, useAppSettings } from "./appSettings";
import { SettingRow, SettingSection, Switch } from "./SettingRow";

/**
 * Interaction behaviours that were previously listed under Planned settings:
 * large-paste strategy, autocomplete max rows, emoji autocomplete and token usage.
 */
export function InteractionBehaviorSettings(_props: { readonly ctl?: unknown }) {
  const { t, resolvedLanguage } = useI18n();
  const { settings, update } = useAppSettings();
  const zh = resolvedLanguage === "zh";
  return (
    <SettingSection title={zh ? "输入与显示增强" : "Input and display"} desc={zh ? "这些选项会立即作用于对话输入框与消息显示。" : "These options apply immediately to the composer and message display."}>
      <SettingRow label={t("settings.interaction.paste")} desc={t("settings.interaction.pasteDesc")}>
        <Select
          className="select"
          aria-label={t("settings.interaction.paste")}
          value={settings.pastePolicy}
          onChange={(event) => update({ pastePolicy: event.target.value as typeof settings.pastePolicy })}
        >
          <option value="ask">{zh ? "弹出菜单选择处理方式" : "Ask with menu"}</option>
          <option value="insert">{zh ? "直接插入" : "Insert directly"}</option>
          <option value="attachment">{zh ? "自动转为附件" : "Attach as file"}</option>
          <option value="codeblock">{zh ? "自动包裹代码块" : "Wrap in code block"}</option>
        </Select>
      </SettingRow>
      <SettingRow label={t("settings.interaction.autocomplete")} desc={t("settings.interaction.autocompleteDesc")}>
        <input
          className="input input-number"
          type="number"
          min={AUTOCOMPLETE_MAX_VISIBLE_RANGE.min}
          max={AUTOCOMPLETE_MAX_VISIBLE_RANGE.max}
          step={1}
          aria-label={t("settings.interaction.autocomplete")}
          value={settings.autocompleteMaxVisible}
          onChange={(event) => {
            const raw = Number(event.target.value);
            if (!Number.isFinite(raw)) return;
            const next = Math.min(AUTOCOMPLETE_MAX_VISIBLE_RANGE.max, Math.max(AUTOCOMPLETE_MAX_VISIBLE_RANGE.min, Math.round(raw)));
            update({ autocompleteMaxVisible: next });
          }}
          style={{ width: 84 }}
        />
      </SettingRow>
      <SettingRow label={t("settings.interaction.emoji")} desc={t("settings.interaction.emojiDesc")}>
        <Switch
          checked={settings.emojiAutocomplete}
          onChange={(emojiAutocomplete) => update({ emojiAutocomplete })}
          label={t("settings.interaction.emoji")}
        />
      </SettingRow>
      <SettingRow label={t("settings.interaction.showTokenUsage")} desc={t("settings.interaction.showTokenUsageDesc")}>
        <Switch
          checked={settings.showTokenUsage}
          onChange={(showTokenUsage) => update({ showTokenUsage })}
          label={t("settings.interaction.showTokenUsage")}
        />
      </SettingRow>
    </SettingSection>
  );
}

/**
 * Task and agent settings previously listed under Planned settings. The values
 * are consumed by the desktop composer/goal status and forwarded as runtime
 * preferences where the dsh runtime supports them.
 */
export function TaskAgentBehaviorSettings(_props: { readonly ctl?: unknown }) {
  const { t, resolvedLanguage } = useI18n();
  const { settings, update } = useAppSettings();
  const zh = resolvedLanguage === "zh";
  return (
    <SettingSection title={zh ? "目标与子代理" : "Goals and subagents"} desc={zh ? "控制 Goal 展示、自动继续、后台任务轮询和子代理委派偏好。" : "Control Goal status, auto-continuation, background polling and subagent delegation."}>
      <SettingRow label={t("settings.tasks.goalStatus")} desc={t("settings.tasks.goalStatusDesc")}>
        <Switch
          checked={settings.goalStatusVisible}
          onChange={(goalStatusVisible) => update({ goalStatusVisible })}
          label={t("settings.tasks.goalStatus")}
        />
      </SettingRow>
      <SettingRow label={t("settings.tasks.goalAutoplay")} desc={t("settings.tasks.goalAutoplayDesc")}>
        <Select
          className="select"
          aria-label={t("settings.tasks.goalAutoplay")}
          value={settings.goalAutoplay}
          onChange={(event) => update({ goalAutoplay: event.target.value as typeof settings.goalAutoplay })}
        >
          <option value="manual">{zh ? "手动继续" : "Continue manually"}</option>
          <option value="auto">{zh ? "自动继续" : "Continue automatically"}</option>
        </Select>
      </SettingRow>
      <SettingRow label={t("settings.tasks.execPolling")} desc={t("settings.tasks.execPollingDesc")}>
        <Select
          className="select"
          aria-label={t("settings.tasks.execPolling")}
          value={settings.execPolling}
          onChange={(event) => update({ execPolling: event.target.value as typeof settings.execPolling })}
        >
          <option value="adaptive">{zh ? "自适应" : "Adaptive"}</option>
          <option value="fixed">{zh ? "固定间隔" : "Fixed interval"}</option>
        </Select>
      </SettingRow>
      <SettingRow label={t("settings.tasks.taskPreferDelegate")} desc={t("settings.tasks.taskPreferDelegateDesc")}>
        <Switch
          checked={settings.preferDelegate}
          onChange={(preferDelegate) => update({ preferDelegate })}
          label={t("settings.tasks.taskPreferDelegate")}
        />
      </SettingRow>
    </SettingSection>
  );
}