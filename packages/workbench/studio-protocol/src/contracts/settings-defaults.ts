import {
  GUI_SETTING_DEFINITIONS,
  GUI_SETTING_KEYS,
  isGuiSettingKey,
  validateGuiSetting,
  type GuiSettingKey,
} from "./gui-settings.js";
import type { FeatureSettingKey, FeatureSettingValue } from "./feature-settings.js";
import type { NativePreferenceKey, NativePreferenceValue } from "./native-preferences.js";
import type {
  StudioRuntimeSettingKey,
  StudioRuntimeSettingValue,
} from "./runtime-settings.js";

const GUI_DEFAULTS = Object.fromEntries(
  GUI_SETTING_KEYS.map(key => [key, GUI_SETTING_DEFINITIONS[key].default]),
) as Record<GuiSettingKey, unknown>;

const EXTRA_RUNTIME_SETTING_DEFAULTS = {
  "modelRoles.judge": "",
  "claudeResets.autoRedeem": "unset",
  "codexResets.autoRedeem": "unset",
  "claudeResets.autoRedeem5h": "unset",
  "claudeResets.autoRedeemWeekly": "unset",
  "claudeResets.autoRedeemFable": "unset",
  "claudeResets.minBlockedMinutes": 60,
  "claudeResets.keepCredits": 0,
  "claudeResets.salvageHorizonHours": 12,
  "mcp.startupTimeoutMs": 250,
  "ttsr.judge": "auto",
  "edit.autoRepair.enabled": false,
  "features.unexpectedStopDetection": "mechanical",
  "providers.unexpectedStopModel": "online",
  extendedContext: true,
  "compaction.asyncEnabled": true,
  "compaction.methodOrder": ["remote", "snapcompact", "handoff", "shake", "soft"],
  "providers.openai-codex.codeMode": "off",
  "plan.autosave": false,
  "plan.autosaveDir": "",
  "retry.waitForUsageReset": false,
  "compaction.experimentalContextManagement": false,
  "task.enableEffort": false,
  "task.maxEffort": "max",
  "task.agentServiceTierOverrides": {},
  "providers.autoThinkingMaxEffort": "xhigh",
  "providers.judgmentProvider": "auto",
  "images.describeForTextModels": true,
  "images.questionTimeoutMs": 300000,
  "providers.fetch": "auto",
  "secrets.enabled": "auto",
  "tools.approvalKeys": "default",
  "input.confirmClear": "off",
  "input.confirmExit": "off",
  "input.confirmInterrupt": false,
  "paste.largeMenuThreshold": 100,
} as const;

/** Complete defaults for every Runtime setting exposed to the Studio bridge. */
export const STUDIO_RUNTIME_SETTING_DEFAULTS: Record<StudioRuntimeSettingKey, unknown> = {
  ...GUI_DEFAULTS,
  ...EXTRA_RUNTIME_SETTING_DEFAULTS,
} as Record<StudioRuntimeSettingKey, unknown>;

const SERVICE_TIERS = ["inherit", "none", "auto", "default", "flex", "scale", "priority", "ultrafast"];
const CONFIRM_MODES = ["off", "double", "confirm"];
const STOP_MODES = ["none", "mechanical", "smart"];
const STOP_MODELS = ["online", "qwen3-1.7b", "llama3.2:3b", "gemma-3-1b", "qwen2.5-1.5b", "lfm2-1.2b"];
const COMPACTION_METHODS = ["remote", "snapcompact", "handoff", "soft", "shake"];
const CODE_MODES = ["off", "on", "auto"];
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
const YES_NO_UNSET = ["unset", "yes", "no"];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertOneOf(key: string, value: unknown, values: readonly string[]): void {
  if (typeof value !== "string" || !values.includes(value)) throw new Error(`Invalid value for ${key}`);
}

function assertFiniteNumber(key: string, value: unknown, min: number, max: number, integer = true): void {
  if (
    typeof value !== "number"
    || !Number.isFinite(value)
    || (integer ? !Number.isSafeInteger(value) : false)
    || value < min
    || value > max
  ) {
    throw new Error(`Invalid value for ${key}`);
  }
}

function assertString(key: string, value: unknown, maxLength = 4096): void {
  if (typeof value !== "string" || value.length > maxLength || /[\u0000-\u001f]/u.test(value)) {
    throw new Error(`Invalid value for ${key}`);
  }
}

/** Validate one value for a Studio bridge Runtime setting key. */
export function validateStudioRuntimeSetting(key: string, value: unknown): asserts value is StudioRuntimeSettingValue {
  if (isGuiSettingKey(key)) {
    validateGuiSetting(key, value);
    return;
  }
  switch (key) {
    case "modelRoles.judge":
    case "plan.autosaveDir":
      assertString(key, value);
      return;
    case "claudeResets.autoRedeem":
    case "codexResets.autoRedeem":
    case "claudeResets.autoRedeem5h":
    case "claudeResets.autoRedeemWeekly":
    case "claudeResets.autoRedeemFable":
      assertOneOf(key, value, YES_NO_UNSET);
      return;
    case "claudeResets.minBlockedMinutes":
      assertFiniteNumber(key, value, 0, 100000);
      return;
    case "claudeResets.keepCredits":
      assertFiniteNumber(key, value, 0, 1000);
      return;
    case "claudeResets.salvageHorizonHours":
      assertFiniteNumber(key, value, 0, 10000);
      return;
    case "mcp.startupTimeoutMs":
      assertFiniteNumber(key, value, 0, 600000);
      return;
    case "ttsr.judge":
      assertOneOf(key, value, ["auto", "on", "off"]);
      return;
    case "edit.autoRepair.enabled":
    case "extendedContext":
    case "compaction.asyncEnabled":
    case "plan.autosave":
    case "retry.waitForUsageReset":
    case "compaction.experimentalContextManagement":
    case "task.enableEffort":
    case "images.describeForTextModels":
    case "input.confirmInterrupt":
      if (typeof value !== "boolean") throw new Error(`Invalid value for ${key}`);
      return;
    case "features.unexpectedStopDetection":
      assertOneOf(key, value, STOP_MODES);
      return;
    case "providers.unexpectedStopModel":
      assertOneOf(key, value, STOP_MODELS);
      return;
    case "compaction.methodOrder": {
      if (!Array.isArray(value) || value.length > COMPACTION_METHODS.length) throw new Error(`Invalid value for ${key}`);
      const seen = new Set<string>();
      for (const item of value) {
        if (typeof item !== "string" || !COMPACTION_METHODS.includes(item) || seen.has(item)) {
          throw new Error(`Invalid value for ${key}`);
        }
        seen.add(item);
      }
      return;
    }
    case "providers.openai-codex.codeMode":
      assertOneOf(key, value, CODE_MODES);
      return;
    case "task.maxEffort":
      assertOneOf(key, value, EFFORTS);
      return;
    case "task.agentServiceTierOverrides": {
      if (!isPlainRecord(value)) throw new Error(`Invalid value for ${key}`);
      const entries = Object.entries(value);
      if (entries.length > 256 || entries.some(([name, tier]) =>
        name.trim().length === 0
        || name.length > 256
        || /[\u0000-\u001f]/u.test(name)
        || ["__proto__", "constructor", "prototype"].includes(name)
        || typeof tier !== "string"
        || !SERVICE_TIERS.includes(tier))) {
        throw new Error(`Invalid value for ${key}`);
      }
      return;
    }
    case "providers.autoThinkingMaxEffort":
      assertOneOf(key, value, ["xhigh", "max"]);
      return;
    case "providers.judgmentProvider":
      assertOneOf(key, value, ["auto", "typesafe", "llm"]);
      return;
    case "images.questionTimeoutMs":
      assertFiniteNumber(key, value, 0, 3_600_000);
      return;
    case "providers.fetch":
      assertOneOf(key, value, ["auto", "local", "parallel", "firecrawl", "jina"]);
      return;
    case "secrets.enabled":
      assertOneOf(key, value, ["auto", "on", "off"]);
      return;
    case "tools.approvalKeys":
      assertOneOf(key, value, ["default", "strict"]);
      return;
    case "input.confirmClear":
    case "input.confirmExit":
      assertOneOf(key, value, CONFIRM_MODES);
      return;
    case "paste.largeMenuThreshold":
      assertFiniteNumber(key, value, 0, 100000);
      return;
    default:
      throw new Error(`Unsupported runtime setting: ${key}`);
  }
}

/** Defaults for the additive feature settings surface. */
export const FEATURE_SETTING_DEFAULTS: Record<FeatureSettingKey, FeatureSettingValue> = {
  "providers.webKeyless": true,
  "disassembler.backend": "auto",
  "disassembler.maxOpen": 4,
  "disassembler.idleCloseSec": 900,
  "mcp.builtinTransforms": true,
  "mcp.evalNamespaces": true,
  "task.crossInstance": true,
  "task.agentPrewalkAuto": {},
  "task.enableLsp": true,
  "providers.cacheWarming": "idle",
  "providers.cacheWarmingStrategy": "auto",
  "providers.cacheWarmingCompactPercent": 60,
  "providers.cacheWarmingCompactTokens": 150000,
  "mnemopi.recallRelevance": "off",
  "mnemopi.embeddingQueryPrefix": "",
  "mnemopi.embeddingInputType": true,
  "tools.intentTracing": false,
  "live.endpoint": "",
  "live.apiKey": "",
  "live.voice": "arbor",
  "models.noJudge": false,
  "models.noSpotlight": false,
  "models.offline": false,
  "find.verifyModel": "",
  "find.hitThreshold": 0.5,
  "encourageEdits": true,
  "commit.enabled": true,
  "todo.midRunNudges": "capped",
  "shellPath": "",
  "bash.allowedEnvVars": [],
  "bash.patterns": [],
  "ttsr.repeatMode": "once",
  "magicKeywords.enabled": true,
  "magicKeywords.chillax": true,
  "out.enabled": true,
  "btw.inject": false,
  "composer.predictionAlternatives": false,
  "display.shellVisualization": true,
  "title.refreshAfterPrompts": 0,
  "display.advisorCollapsedLines": 0,
  "task.steps": false,
  "task.autoParallel": "off",
  "task.perCallModel": "off",
  "task.perCallModelAllow": [],
  "task.workerThreads": 4,
  "ovnfs.path": "",
  "prewalk.from": "@default",
  "prewalk.into": "@smol",
  "retry.rateLimitWalksChain": false,
  "providers.openaiResponsesWebsockets": false,
  "providers.openai-codex.daybreak": true,
  "judgment.attemptTimeoutMs": 3000,
  "skills.manualSkills": [],
  "hindsight.globalScope": false,
  "tools.commands": true,
  "tools.commandDocs": "catalog",
  "tools.commandInline": [],
  "tools.commandNotices": true,
  "spotlight.experiment.enabled": false,
  "spotlight.url": "",
  "spotlight.model": "",
  "spotlight.thinking": "low",
  "spotlight.timeoutMs": 5000,
  "spotlight.experiment.holdout": 0.15,
  "spotlight.experiment.scoreFree": 0.15,
  "spotlight.experiment.tools": ["*"],
  "task.agentAccountPools": {},
  "compaction.modelThresholds": {},
  "retry.fallbackOn": "any",
  "contextFiles.extra": [],
  "task.structured": false,
  "bash.gitGuard": false,
  "worktree.onStart": "off",
  "worktree.onExit": "keep",
  "composer.predictions": false,
  "speech.speed": 1,
  "tts.localSpeed": 1,
  "gc.compress": false,
  "gc.compressAfterDays": 7,
  "prewalk.auto": "suggest",
  "prewalk.autoTarget": "@smol",
  "async.widgets": true,
  "computer.enabled": false,
  "computer.display": "active",
  "computer.maxWidth": 3840,
  "computer.maxHeight": 2400,
  "tools.restrictedFolders": [],
  "computer.takeover": "fallback",
  "eval.tools.enabled": false,
  "mcp.shared": true,
  "mcp.idleStopMinutes": 5,
  "bash.reapBackground": true,
  "pty.notify": "on",
  "todo.backend": "native",
  "binja.installDir": "",
  "binja.python": "",
  "extensionHandlers.modeControl": true,
  "recap.enabled": true,
  "recap.idleSeconds": 240,
  "compaction.idleEnabled": false,
  "compaction.idleThresholdTokens": 200000,
  "compaction.idleTimeoutSeconds": 300,
  "gc.autoCompress": false,
  "session.worktreeScope": "repo",
  "stt.enabled": false,
  "stt.language": "zh",
  "stt.submitTrigger": "never",
  "generate_image.enabled": false,
  "speechgen.enabled": false,
};

/** Validate a feature setting value against the shape of its default. */
export function validateFeatureSettingValue(key: string, value: unknown): asserts value is FeatureSettingValue {
  if (!Object.hasOwn(FEATURE_SETTING_DEFAULTS, key)) throw new Error(`Unknown feature setting: ${key}`);
  const fallback = FEATURE_SETTING_DEFAULTS[key as FeatureSettingKey];
  if (typeof fallback === "boolean") {
    if (typeof value !== "boolean") throw new Error(`Invalid value for ${key}`);
    return;
  }
  if (typeof fallback === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid value for ${key}`);
    return;
  }
  if (typeof fallback === "string") {
    if (typeof value !== "string" || value.length > 65536) throw new Error(`Invalid value for ${key}`);
    return;
  }
  if (Array.isArray(fallback)) {
    if (!Array.isArray(value)) throw new Error(`Invalid value for ${key}`);
    try {
      if (JSON.stringify(value).length > 131072) throw new Error(`Invalid value for ${key}`);
    } catch {
      throw new Error(`Invalid value for ${key}`);
    }
    return;
  }
  if (fallback !== null && typeof fallback === "object") {
    if (!isPlainRecord(value)) throw new Error(`Invalid value for ${key}`);
    try {
      if (JSON.stringify(value).length > 131072) throw new Error(`Invalid value for ${key}`);
    } catch {
      throw new Error(`Invalid value for ${key}`);
    }
    return;
  }
  if (value !== null) throw new Error(`Invalid value for ${key}`);
}

/** Runtime-owned native preference metadata and defaults. */
export interface NativePreferenceDefinition {
  readonly group: "advisor" | "tools" | "titles" | "diagnostics";
  readonly label: string;
  readonly description: string;
  readonly type: "boolean" | "number" | "enum";
  readonly default: NativePreferenceValue;
  readonly choices?: readonly NativePreferenceValue[];
}

export const NATIVE_PREFERENCE_DEFINITIONS: Record<NativePreferenceKey, NativePreferenceDefinition> = {
  "advisor.enabled": {
    group: "advisor",
    label: "Enable Advisor",
    description: "Review tasks with the Advisor model. Additional model calls may be billed.",
    type: "boolean",
    default: false,
  },
  "advisor.reviewMode": {
    group: "advisor",
    label: "Review timing",
    description: "Review each eligible update or the final result. WATCHDOG configuration takes precedence.",
    type: "enum",
    default: "turn",
    choices: ["turn", "agent-end"],
  },
  "advisor.reviewInterval": {
    group: "advisor",
    label: "Review interval",
    description: "Review every N eligible updates, including accumulated changes.",
    type: "number",
    default: 1,
  },
  "advisor.syncBacklog": {
    group: "advisor",
    label: "Wait for reviews",
    description: "Numeric thresholds wait up to 30 seconds; strict mode waits for all scheduled reviews.",
    type: "enum",
    default: "off",
    choices: ["off", "1", "2", "3", "strict"],
  },
  "advisor.immuneTurns": {
    group: "advisor",
    label: "Reminder cooldown",
    description: "Reduce repeated interruptions for this many turns. Blockers are exempt.",
    type: "number",
    default: 3,
  },
  "advisor.maxNotesPerUpdate": {
    group: "advisor",
    label: "Notes per review",
    description: "Limit ordinary review notes. Blockers are exempt.",
    type: "number",
    default: 4,
  },
  "advisor.evictStaleResults": {
    group: "advisor",
    label: "Compact review context",
    description: "Replace old review tool results with short placeholders.",
    type: "boolean",
    default: true,
  },
  "advisor.continueSeverity": {
    group: "advisor",
    label: "Continue severity",
    description: "Minimum severity of an Advisor note that wakes the agent after its final answer; lower notes wait for your next message.",
    type: "enum",
    default: "concern",
    choices: ["nit", "concern", "blocker"],
  },
  "lsp.requestTimeout": {
    group: "tools",
    label: "LSP request timeout (seconds)",
    description: "Seconds to wait for language-server answers when the agent sets no timeout; raise it for slow cold starts.",
    type: "number",
    default: 10,
  },
  "sharpshooter.minPromptLength": {
    group: "tools",
    label: "Sharpshooter minimum prompt length",
    description: "Prompts shorter than this many characters do not trigger Sharpshooter.",
    type: "number",
    default: 16,
  },
  "title.icons": {
    group: "titles",
    label: "Title icons",
    description: "Choose title icons and short codes.",
    type: "enum",
    default: "emoji",
    choices: ["nf+emoji", "emoji", "boring"],
  },
  "title.generator": {
    group: "titles",
    label: "Title generation",
    description: "Use a side call to the current model or the title model role.",
    type: "enum",
    default: "fork",
    choices: ["fork", "tiny"],
  },
  "title.refreshOnReplan": {
    group: "titles",
    label: "Refresh title on replan",
    description: "Update automatic titles when a plan is reinitialized. Manual titles are preserved.",
    type: "boolean",
    default: true,
  },
  "telemetry.otlpExportEnabled": {
    group: "diagnostics",
    label: "OTLP export",
    description: "Export to configured OTEL destinations. Takes effect on the next launch.",
    type: "boolean",
    default: true,
  },
};

export function validateNativePreferenceValue(key: string, value: unknown): asserts value is NativePreferenceValue {
  if (!Object.hasOwn(NATIVE_PREFERENCE_DEFINITIONS, key)) throw new Error(`Unknown native preference: ${key}`);
  const definition = NATIVE_PREFERENCE_DEFINITIONS[key as NativePreferenceKey];
  if (definition.type === "boolean" && typeof value === "boolean") return;
  if (definition.type === "number" && typeof value === "number" && Number.isFinite(value) && Number.isSafeInteger(value)) return;
  if (definition.type === "enum" && typeof value === "string" && (definition.choices ?? []).includes(value)) return;
  throw new Error(`Invalid value for ${key}`);
}