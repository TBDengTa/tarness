/**
 * Runtime settings store for the bundled dsh runtime.
 *
 * Persists the "模型与服务" settings that the desktop Settings page exposes
 * into `<dsh-home>/tarness-runtime-settings.json`, serves them through the
 * studio bridge (`runtimeSettings` + `runtime.settings.get/set`), and emits a
 * generated profile patch on startup so model retry and tool-call loop guard
 * settings reach the dsh kernel on the next runtime launch.
 */

import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  STUDIO_RUNTIME_SETTING_DEFAULTS,
  STUDIO_RUNTIME_SETTING_KEYS,
  validateStudioRuntimeSetting,
  type ApprovalMode,
  type StudioRuntimeSettingsActivation,
  type StudioRuntimeSettingsGetResult,
  type StudioRuntimeSettingsSetResult,
  type StudioRuntimeSettingsSnapshot,
  type StudioRuntimeSettingKey,
  type StudioRuntimeSettingValue,
} from '@tarness/studio-protocol'

/** Settings surfaced by the desktop Settings page. */
export const DSH_RUNTIME_SETTING_KEYS = STUDIO_RUNTIME_SETTING_KEYS

export type DshRuntimeSettingKey = StudioRuntimeSettingKey

const RUNTIME_SETTING_KEY_SET: ReadonlySet<string> = new Set(DSH_RUNTIME_SETTING_KEYS)
const APPROVAL_MODES: ReadonlyArray<ApprovalMode> = ['always-ask', 'always-ask-cached', 'write', 'yolo']

/** Remember (always-ask-cached) has no kernel grant cache; normalize it to one-shot Review. */
export function normalizeApprovalMode(mode: ApprovalMode): ApprovalMode {
  return mode === 'always-ask-cached' ? 'always-ask' : mode
}

/** Keys whose value is applied to the dsh kernel profile patch on the next launch. */
const PATCH_APPLIED_KEYS: ReadonlySet<DshRuntimeSettingKey> = new Set([
  'retry.enabled',
  'retry.maxRetries',
  'model.toolCallLoopGuard.enabled',
  'model.toolCallLoopGuard.threshold',
])

export const RUNTIME_SETTINGS_FILE = 'tarness-runtime-settings.json'
export const RUNTIME_SETTINGS_PATCH_FILE = 'tarness-runtime-settings.patch.yml'

interface StoredRuntimeSettings {
  readonly values?: Readonly<Record<string, unknown>>
  readonly approvalMode?: unknown
}

function isSupportedKey(key: string): key is DshRuntimeSettingKey {
  return RUNTIME_SETTING_KEY_SET.has(key)
}

function defaultSettings(): Record<DshRuntimeSettingKey, unknown> {
  const values = {} as Record<DshRuntimeSettingKey, unknown>
  for (const key of DSH_RUNTIME_SETTING_KEYS) {
    const fallback = STUDIO_RUNTIME_SETTING_DEFAULTS[key]
    values[key] = fallback !== null && typeof fallback === 'object' ? structuredClone(fallback) : fallback
  }
  return values
}

export class DshRuntimeSettingsStore {
  readonly #filePath: string
  readonly #activeValues: Record<DshRuntimeSettingKey, unknown>
  #values: Record<DshRuntimeSettingKey, unknown>
  #approvalMode: ApprovalMode

  constructor(dshHome: string) {
    this.#filePath = join(dshHome, RUNTIME_SETTINGS_FILE)
    const loaded = this.#load()
    this.#values = { ...loaded.values }
    this.#activeValues = structuredClone({ ...loaded.values })
    this.#approvalMode = loaded.approvalMode
  }

  #load(): { values: Record<DshRuntimeSettingKey, unknown>; approvalMode: ApprovalMode } {
    const values = defaultSettings()
    let approvalMode: ApprovalMode = 'always-ask'
    try {
      const raw = JSON.parse(readFileSync(this.#filePath, 'utf8')) as StoredRuntimeSettings
      const stored = raw?.values;
      if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
        for (const [key, value] of Object.entries(stored)) {
          if (!isSupportedKey(key)) continue
          try {
            validateStudioRuntimeSetting(key, value)
            values[key] = value
          } catch {
            // Keep the schema default for invalid persisted values.
          }
        }
      }
      if (typeof raw?.approvalMode === 'string' && APPROVAL_MODES.includes(raw.approvalMode as ApprovalMode)) {
        approvalMode = normalizeApprovalMode(raw.approvalMode as ApprovalMode)
      }
    } catch {
      // Missing or malformed file: use defaults.
    }
    return { values, approvalMode }
  }

  #activation(): StudioRuntimeSettingsActivation {
    const sources: Partial<Record<StudioRuntimeSettingKey, 'env' | 'runtime' | 'overlay' | 'project' | 'global' | 'default'>> = {}
    for (const key of DSH_RUNTIME_SETTING_KEYS) {
      const fallback = STUDIO_RUNTIME_SETTING_DEFAULTS[key]
      sources[key] = JSON.stringify(this.#values[key]) === JSON.stringify(fallback) ? 'default' : 'global'
    }
    const restartRequired = [...PATCH_APPLIED_KEYS].filter(key => this.#values[key] !== this.#activeValues[key]) as StudioRuntimeSettingKey[]
    return {
      sources,
      configured: structuredClone(this.#values) as Partial<StudioRuntimeSettingsSnapshot>,
      restartRequired,
    }
  }

  /** Settings snapshot published on the bridge state snapshot. */
  snapshotValues(): Partial<StudioRuntimeSettingsSnapshot> {
    return { ...this.#values } as Partial<StudioRuntimeSettingsSnapshot>
  }

  activation(): StudioRuntimeSettingsActivation {
    return this.#activation()
  }

  /** Snapshot pair consumed by the studio bridge. */
  snapshot(): {
    readonly values: Partial<StudioRuntimeSettingsSnapshot>
    readonly activation: StudioRuntimeSettingsActivation
  } {
    return { values: this.snapshotValues(), activation: this.activation() }
  }

  /** Values that the next runtime launch should apply to the generated kernel patch. */
  appliedValues(): { readonly retryEnabled: boolean; readonly maxRetries: number; readonly loopGuardEnabled: boolean; readonly loopGuardThreshold: number } {
    return {
      retryEnabled: this.#values['retry.enabled'] === true,
      maxRetries: typeof this.#values['retry.maxRetries'] === 'number' ? this.#values['retry.maxRetries'] : 10,
      loopGuardEnabled: this.#values['model.toolCallLoopGuard.enabled'] === true,
      loopGuardThreshold: typeof this.#values['model.toolCallLoopGuard.threshold'] === 'number' ? this.#values['model.toolCallLoopGuard.threshold'] : 5,
    }
  }

  get(input?: { readonly keys?: ReadonlyArray<string> }): StudioRuntimeSettingsGetResult {
    const keys = Array.isArray(input?.keys) ? input.keys.filter(isSupportedKey) : undefined
    const values: Record<string, unknown> = {}
    for (const key of keys ?? DSH_RUNTIME_SETTING_KEYS) values[key] = this.#values[key]
    return {
      values: values as Partial<StudioRuntimeSettingsSnapshot>,
      activation: this.#activation(),
    }
  }

  /** Currently selected tool approval mode; drives the kernel permission preset. */
  approvalModeValue(): ApprovalMode {
    return this.#approvalMode
  }

  /** Update the selected approval mode (normalized for the kernel); persisted unless `persist` is false. */
  async setApprovalMode(mode: ApprovalMode, persist = true): Promise<ApprovalMode> {
    if (!APPROVAL_MODES.includes(mode)) throw new Error(`Unsupported approval mode: ${String(mode)}`)
    this.#approvalMode = normalizeApprovalMode(mode)
    if (persist) await this.#persist()
    return this.#approvalMode
  }

  async set(input: { readonly key: string; readonly value: unknown; readonly persist?: boolean }): Promise<StudioRuntimeSettingsSetResult> {
    const key = input.key
    if (!isSupportedKey(key)) throw new Error(`dsh runtime does not support setting: ${key}`)
    let value = input.value
    const fallback = STUDIO_RUNTIME_SETTING_DEFAULTS[key]
    if (typeof fallback === 'number' && typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Number(value))) {
      value = Number(value)
    }
    validateStudioRuntimeSetting(key, value)
    this.#values[key] = value !== null && typeof value === 'object' ? structuredClone(value) : value
    const persisted = input.persist !== false
    if (persisted) await this.#persist()
    const restartRequired = PATCH_APPLIED_KEYS.has(key) && this.#values[key] !== this.#activeValues[key]
    return {
      key: key as StudioRuntimeSettingKey,
      value: value as StudioRuntimeSettingValue,
      persisted,
      effectiveValue: value as StudioRuntimeSettingValue,
      ...(restartRequired ? { restartRequired: true } : {}),
    }
  }

  async #persist(): Promise<void> {
    await mkdir(join(this.#filePath, '..'), { recursive: true })
    const temp = `${this.#filePath}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify({ values: this.#values, approvalMode: this.#approvalMode }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, this.#filePath)
  }
}

/**
 * Write the generated kernel patch that maps supported runtime settings onto
 * dsh profile rows. Returns the patch path.
 */
export async function writeRuntimeSettingsPatch(dshHome: string, store: DshRuntimeSettingsStore): Promise<string> {
  const applied = store.appliedValues()
  const maxRetries = applied.retryEnabled ? Math.max(0, Math.min(100, Math.trunc(applied.maxRetries))) : 0
  const threshold = Math.max(1, Math.min(100, Math.trunc(applied.loopGuardThreshold)))
  const lines: string[] = [
    '# Generated by Tarness desktop runtime: model retry and tool-call loop guard.',
    '- id: llm-deepseek',
    '  config:',
    '    retryPolicy:',
    '      mode: normal',
    `      maxRetries: ${maxRetries}`,
  ]
  if (applied.loopGuardEnabled) {
    lines.push(
      '- id: repeat-tool-reminder',
      '  config:',
      `    thresholds: [${threshold}]`,
      '    exclude: [todo_write, team_task_update, update_goal]',
      '    restartCountAfter: [wait_agent, job_output, ask_user_question]',
      '    argumentsPreviewChars: 500',
    )
  } else {
    lines.push(
      '- id: repeat-tool-reminder',
      '  disabled: true',
    )
  }
  const patchPath = join(dshHome, RUNTIME_SETTINGS_PATCH_FILE)
  await writeFile(patchPath, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
  return patchPath
}

/** Convenience factory used by tests and the runtime entrypoint. */
export function loadRuntimeSettings(dshHome: string): DshRuntimeSettingsStore {
  return new DshRuntimeSettingsStore(dshHome)
}

export type { StudioRuntimeSettingsSnapshot }