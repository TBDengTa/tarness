/**
 * Runtime-backed settings surfaces for the bundled dsh runtime.
 *
 * The desktop Settings page speaks the Studio protocol for feature switches,
 * native preferences, permissions, prediction/dictation configuration, budgets,
 * advisors, named secrets and model availability reads. This provider keeps
 * those preferences in the profile's dsh-home directory and answers the same
 * contracts the workbench expects from a full Runtime.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BridgeRuntimeSettingsProvider } from '@tarness/bridge'
import { parse as parseYaml } from 'yaml'
import { disabledProviderIds } from './provider-registry.js'
import {
  FEATURE_SETTING_DEFAULTS,
  FEATURE_SETTING_KEYS,
  NATIVE_PREFERENCE_DEFINITIONS,
  NATIVE_PREFERENCE_KEYS,
  validateFeatureSettingValue,
  validateNativePreferenceValue,
  type AdvisorConfigDocument,
  type AdvisorConfigView,
  type ApprovalMode,
  type DictationConfiguration,
  type FeatureSettingKey,
  type FeatureSettingRow,
  type FeatureSettingValue,
  type ModelAvailablePage,
  type NativePreference,
  type NativePreferenceKey,
  type NativePreferenceValue,
  type PredictionMethod,
  type PredictionSettings,
  type RuntimeAvailableModel,
  type RuntimeModelEffort,
  type RuntimeModelThinking,
  type SessionBudgetState,
  type StudioCompactionSpeculation,
  type StudioOperation,
  type StudioRuntimeSettingsActivation,
  type StudioRuntimeSettingsGetResult,
  type StudioRuntimeSettingsSetResult,
  type StudioRuntimeSettingsSnapshot,
} from '@tarness/studio-protocol'
import type { DshRuntimeSettingsStore } from './runtime-settings.js'

function cloneValue<T>(value: T): T {
  return value !== null && typeof value === 'object' ? structuredClone(value) : value
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, path)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/* -------------------------------------------------------------------------- */
/* Feature settings                                                            */
/* -------------------------------------------------------------------------- */

interface StoredFeatureFile {
  global?: Record<string, unknown>
  sessions?: Record<string, Record<string, unknown>>
}

class FeatureSettingsStore {
  readonly #path: string
  #global: Record<string, FeatureSettingValue>
  #sessions: Record<string, Record<string, FeatureSettingValue>>

  constructor(dshHome: string) {
    this.#path = join(dshHome, 'tarness-feature-settings.json')
    const raw = readJsonSync(this.#path)
    const global: Record<string, FeatureSettingValue> = {}
    const sessions: Record<string, Record<string, FeatureSettingValue>> = {}
    if (isRecord(raw)) {
      for (const [key, value] of Object.entries(isRecord(raw.global) ? raw.global : {})) {
        if (!(FEATURE_SETTING_KEYS as readonly string[]).includes(key)) continue
        try {
          validateFeatureSettingValue(key, value)
          global[key] = cloneValue(value)
        } catch {
          // Ignore invalid persisted overrides; defaults remain.
        }
      }
      for (const [sessionId, values] of Object.entries(isRecord(raw.sessions) ? raw.sessions : {})) {
        if (!isRecord(values)) continue
        const target: Record<string, FeatureSettingValue> = {}
        for (const [key, value] of Object.entries(values)) {
          if (!(FEATURE_SETTING_KEYS as readonly string[]).includes(key)) continue
          try {
            validateFeatureSettingValue(key, value)
            target[key] = cloneValue(value)
          } catch {
            // Ignore invalid persisted overrides.
          }
        }
        if (Object.keys(target).length > 0) sessions[sessionId] = target
      }
    }
    this.#global = global
    this.#sessions = sessions
  }

  #row(key: FeatureSettingKey, sessionId: string): FeatureSettingRow {
    const sessionValue = this.#sessions[sessionId]?.[key]
    const globalValue = this.#global[key]
    const fallback = FEATURE_SETTING_DEFAULTS[key]
    let row: FeatureSettingRow
    if (sessionValue !== undefined) row = { key, value: cloneValue(sessionValue), source: 'runtime' }
    else if (globalValue !== undefined) row = { key, value: cloneValue(globalValue), source: 'global' }
    else row = { key, value: cloneValue(fallback), source: 'default' }
    if (key === 'bash.patterns' || key === 'task.perCallModelAllow' || key === 'task.agentAccountPools') {
      row.editableValues = {
        global: cloneValue(globalValue ?? fallback),
        session: sessionValue === undefined ? null : cloneValue(sessionValue),
      }
    }
    return row
  }

  list(sessionId: string): { settings: FeatureSettingRow[] } {
    return { settings: FEATURE_SETTING_KEYS.map(key => this.#row(key, sessionId)) }
  }

  async set(sessionId: string, key: FeatureSettingKey, value: FeatureSettingValue, scope: 'session' | 'global'): Promise<FeatureSettingRow> {
    validateFeatureSettingValue(key, value)
    const stored = cloneValue(value)
    if (scope === 'global') {
      this.#global[key] = stored
    } else {
      this.#sessions[sessionId] = { ...(this.#sessions[sessionId] ?? {}), [key]: stored }
    }
    await this.#persist()
    return this.#row(key, sessionId)
  }

  async clearOverride(sessionId: string, key: FeatureSettingKey): Promise<FeatureSettingRow> {
    const sessionValues = this.#sessions[sessionId]
    if (sessionValues !== undefined && Object.hasOwn(sessionValues, key)) {
      delete sessionValues[key]
      if (Object.keys(sessionValues).length === 0) delete this.#sessions[sessionId]
    } else if (Object.hasOwn(this.#global, key)) {
      delete this.#global[key]
    }
    await this.#persist()
    return this.#row(key, sessionId)
  }

  effective(sessionId: string, key: FeatureSettingKey): FeatureSettingValue {
    return this.#row(key, sessionId).value
  }

  async #persist(): Promise<void> {
    await writeJson(this.#path, { global: this.#global, sessions: this.#sessions })
  }
}

function readJsonSync(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

/* -------------------------------------------------------------------------- */
/* Native preferences                                                          */
/* -------------------------------------------------------------------------- */

class NativePreferencesStore {
  readonly #path: string
  #global: Record<string, NativePreferenceValue>
  #sessions: Record<string, Record<string, NativePreferenceValue>>

  constructor(dshHome: string) {
    this.#path = join(dshHome, 'tarness-native-preferences.json')
    const raw = readJsonSync(this.#path)
    const global: Record<string, NativePreferenceValue> = {}
    const sessions: Record<string, Record<string, NativePreferenceValue>> = {}
    if (isRecord(raw)) {
      for (const [key, value] of Object.entries(isRecord(raw.global) ? raw.global : {})) {
        if (!(NATIVE_PREFERENCE_KEYS as readonly string[]).includes(key)) continue
        try {
          validateNativePreferenceValue(key, value)
          global[key] = value
        } catch {
          // ignore invalid persisted values
        }
      }
      for (const [sessionId, values] of Object.entries(isRecord(raw.sessions) ? raw.sessions : {})) {
        if (!isRecord(values)) continue
        const target: Record<string, NativePreferenceValue> = {}
        for (const [key, value] of Object.entries(values)) {
          if (!(NATIVE_PREFERENCE_KEYS as readonly string[]).includes(key)) continue
          try {
            validateNativePreferenceValue(key, value)
            target[key] = value
          } catch {
            // ignore
          }
        }
        if (Object.keys(target).length > 0) sessions[sessionId] = target
      }
    }
    this.#global = global
    this.#sessions = sessions
  }

  #row(key: NativePreferenceKey, sessionId: string, restartRequired = false): NativePreference {
    const definition = NATIVE_PREFERENCE_DEFINITIONS[key]
    const sessionValue = this.#sessions[sessionId]?.[key]
    const globalValue = this.#global[key]
    const source: NativePreference['source'] = sessionValue !== undefined ? 'runtime' : globalValue !== undefined ? 'global' : 'default'
    const value = sessionValue ?? globalValue ?? definition.default
    return {
      key,
      group: definition.group,
      label: definition.label,
      description: definition.description,
      value,
      effective: value,
      source,
      type: definition.type,
      ...(definition.choices === undefined ? {} : { choices: [...definition.choices] }),
      restartRequired: restartRequired && key === 'telemetry.otlpExportEnabled' && value !== definition.default,
    }
  }

  list(sessionId: string): { preferences: NativePreference[] } {
    return { preferences: NATIVE_PREFERENCE_KEYS.map(key => this.#row(key, sessionId)) }
  }

  async set(sessionId: string, key: NativePreferenceKey, value: NativePreferenceValue, scope: 'session' | 'global'): Promise<NativePreference> {
    validateNativePreferenceValue(key, value)
    if (scope === 'global') this.#global[key] = value
    else this.#sessions[sessionId] = { ...(this.#sessions[sessionId] ?? {}), [key]: value }
    await this.#persist()
    return this.#row(key, sessionId, true)
  }

  async clearOverride(sessionId: string, key: NativePreferenceKey): Promise<NativePreference> {
    const sessionValues = this.#sessions[sessionId]
    if (sessionValues !== undefined && Object.hasOwn(sessionValues, key)) {
      delete sessionValues[key]
      if (Object.keys(sessionValues).length === 0) delete this.#sessions[sessionId]
    } else if (Object.hasOwn(this.#global, key)) {
      delete this.#global[key]
    }
    await this.#persist()
    return this.#row(key, sessionId)
  }

  async #persist(): Promise<void> {
    await writeJson(this.#path, { global: this.#global, sessions: this.#sessions })
  }
}

/* -------------------------------------------------------------------------- */
/* Prediction                                                                  */
/* -------------------------------------------------------------------------- */

class PredictionStore {
  readonly #path: string
  #global: Record<string, unknown>
  #sessions: Record<string, Record<string, unknown>>

  constructor(dshHome: string) {
    this.#path = join(dshHome, 'tarness-prediction.json')
    const raw = readJsonSync(this.#path)
    this.#global = isRecord(raw) && isRecord(raw.global) ? { ...raw.global } : {}
    this.#sessions = isRecord(raw) && isRecord(raw.sessions) ? { ...(raw.sessions as Record<string, Record<string, unknown>>) } : {}
  }

  #validMethod(value: unknown): value is PredictionMethod {
    return value === 'off' || value === 'auto' || value === 'ngram' || value === 'smollm' || value === 'apple'
  }

  #status(sessionId: string): PredictionSettings {
    const sessionMethod = this.#sessions[sessionId]?.method
    const globalMethod = this.#global.method
    const method: PredictionMethod = this.#validMethod(sessionMethod) ? sessionMethod : this.#validMethod(globalMethod) ? globalMethod : 'off'
    const source = this.#validMethod(sessionMethod) ? 'runtime' : this.#validMethod(globalMethod) ? 'global' : 'default'
    return {
      method,
      effective: method === 'off' ? 'off' : method === 'apple' ? 'apple' : method === 'smollm' ? 'smollm' : 'ngram',
      source,
      download: { state: 'idle', bytes: 0, total: 0 },
    }
  }

  status(sessionId: string): PredictionSettings {
    return this.#status(sessionId)
  }

  async configure(sessionId: string, method: PredictionMethod, scope: 'session' | 'global'): Promise<PredictionSettings> {
    if (!this.#validMethod(method)) throw new Error(`Unsupported prediction method: ${String(method)}`)
    if (scope === 'global') this.#global.method = method
    else this.#sessions[sessionId] = { ...(this.#sessions[sessionId] ?? {}), method }
    await this.#persist()
    return this.#status(sessionId)
  }

  async clearOverride(sessionId: string): Promise<PredictionSettings> {
    if (this.#sessions[sessionId] !== undefined) {
      delete this.#sessions[sessionId].method
      if (Object.keys(this.#sessions[sessionId]).length === 0) delete this.#sessions[sessionId]
    } else {
      delete this.#global.method
    }
    await this.#persist()
    return this.#status(sessionId)
  }

  async #persist(): Promise<void> {
    await writeJson(this.#path, { global: this.#global, sessions: this.#sessions })
  }
}

/* -------------------------------------------------------------------------- */
/* Session budgets + advisors + named secrets                                  */
/* -------------------------------------------------------------------------- */

interface BudgetOverride {
  warnCost: number | null
  maxCost: number | null
}

class BudgetStore {
  readonly #path: string
  #global: Partial<BudgetOverride> = {}
  #sessions: Record<string, Partial<BudgetOverride>>

  constructor(dshHome: string) {
    this.#path = join(dshHome, 'tarness-session-budgets.json')
    const raw = readJsonSync(this.#path)
    if (isRecord(raw)) {
      if (isRecord(raw.global)) this.#global = parseBudgetOverride(raw.global)
      this.#sessions = {}
      for (const [sessionId, values] of Object.entries(isRecord(raw.sessions) ? raw.sessions : {})) {
        if (isRecord(values)) this.#sessions[sessionId] = parseBudgetOverride(values)
      }
    } else {
      this.#sessions = {}
    }
  }

  #state(sessionId: string): SessionBudgetState {
    const session = this.#sessions[sessionId] ?? {}
    const hasSessionWarn = Object.hasOwn(session, 'warnCost')
    const hasSessionMax = Object.hasOwn(session, 'maxCost')
    const hasGlobalWarn = Object.hasOwn(this.#global, 'warnCost')
    const hasGlobalMax = Object.hasOwn(this.#global, 'maxCost')
    const warnCost = hasSessionWarn ? session.warnCost ?? null : this.#global.warnCost ?? null
    const maxCost = hasSessionMax ? session.maxCost ?? null : this.#global.maxCost ?? null
    return {
      treeSpent: 0,
      warnCost,
      maxCost,
      limitReached: false,
      warnSource: hasSessionWarn ? 'runtime' : hasGlobalWarn ? 'global' : 'default',
      maxSource: hasSessionMax ? 'runtime' : hasGlobalMax ? 'global' : 'default',
    }
  }

  get(sessionId: string): SessionBudgetState {
    return this.#state(sessionId)
  }

  async set(sessionId: string, warnCost: number | null, maxCost: number | null, scope: 'session' | 'global'): Promise<SessionBudgetState> {
    validateBudgetValue('warnCost', warnCost)
    validateBudgetValue('maxCost', maxCost)
    if (scope === 'global') this.#global = { ...this.#global, warnCost, maxCost }
    else this.#sessions[sessionId] = { ...(this.#sessions[sessionId] ?? {}), warnCost, maxCost }
    await this.#persist()
    return this.#state(sessionId)
  }

  async clearOverride(sessionId: string): Promise<SessionBudgetState> {
    if (this.#sessions[sessionId] !== undefined) delete this.#sessions[sessionId]
    else this.#global = {}
    await this.#persist()
    return this.#state(sessionId)
  }

  async #persist(): Promise<void> {
    await writeJson(this.#path, { global: this.#global, sessions: this.#sessions })
  }
}

function parseBudgetOverride(value: Record<string, unknown>): Partial<BudgetOverride> {
  const out: Partial<BudgetOverride> = {}
  if (Object.hasOwn(value, 'warnCost')) {
    if (value.warnCost === null) out.warnCost = null
    else if (typeof value.warnCost === 'number' && Number.isFinite(value.warnCost) && value.warnCost >= 0) out.warnCost = value.warnCost
  }
  if (Object.hasOwn(value, 'maxCost')) {
    if (value.maxCost === null) out.maxCost = null
    else if (typeof value.maxCost === 'number' && Number.isFinite(value.maxCost) && value.maxCost >= 0) out.maxCost = value.maxCost
  }
  return out
}

function validateBudgetValue(name: string, value: number | null): void {
  if (value === null) return
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`Invalid ${name}`)
}

interface AdvisorStoredScope {
  version: string
  document: AdvisorConfigDocument
}

class AdvisorStore {
  readonly #path: string
  #user: AdvisorStoredScope = { version: '1', document: { advisors: [] } }
  #project: AdvisorStoredScope = { version: '1', document: { advisors: [] } }

  constructor(dshHome: string) {
    this.#path = join(dshHome, 'tarness-advisors.json')
    const raw = readJsonSync(this.#path)
    if (isRecord(raw)) {
      if (isRecord(raw.user) && typeof raw.user.version === 'string' && isRecord(raw.user.document)) {
        this.#user = { version: raw.user.version, document: normalizeAdvisorDocument(raw.user.document) }
      }
      if (isRecord(raw.project) && typeof raw.project.version === 'string' && isRecord(raw.project.document)) {
        this.#project = { version: raw.project.version, document: normalizeAdvisorDocument(raw.project.document) }
      }
    }
  }

  #view(scope: 'user' | 'project'): AdvisorConfigView {
    const stored = scope === 'user' ? this.#user : this.#project
    return {
      scope,
      version: stored.version,
      document: cloneValue(stored.document),
      warnings: [],
      active: stored.document.advisors.filter(item => item.enabled !== false).length,
    }
  }

  get(scope: 'user' | 'project'): AdvisorConfigView {
    return this.#view(scope)
  }

  async save(scope: 'user' | 'project', document: AdvisorConfigDocument): Promise<AdvisorConfigView> {
    if (!isRecord(document) || !Array.isArray(document.advisors)) throw new Error('Invalid advisor document')
    const normalized = normalizeAdvisorDocument(document)
    const next: AdvisorStoredScope = {
      version: createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0, 12),
      document: normalized,
    }
    if (scope === 'user') this.#user = next
    else this.#project = next
    await writeJson(this.#path, { user: this.#user, project: this.#project })
    return this.#view(scope)
  }
}

function normalizeAdvisorDocument(input: Record<string, unknown>): AdvisorConfigDocument {
  const rawAdvisors = Array.isArray(input.advisors) ? input.advisors : []
  const advisors = rawAdvisors.filter(isRecord).map(row => {
    const out: Record<string, unknown> = {}
    if (typeof row.name === 'string' && row.name.trim().length > 0) out.name = row.name.trim()
    if (typeof row.model === 'string') out.model = row.model
    if (Array.isArray(row.tools)) out.tools = row.tools.filter((tool): tool is string => typeof tool === 'string')
    if (typeof row.instructions === 'string') out.instructions = row.instructions
    if (typeof row.enabled === 'boolean') out.enabled = row.enabled
    if (typeof row.maxNotesPerUpdate === 'number' && Number.isFinite(row.maxNotesPerUpdate)) out.maxNotesPerUpdate = row.maxNotesPerUpdate
    if (row.reviewMode === 'turn' || row.reviewMode === 'agent-end') out.reviewMode = row.reviewMode
    if (typeof row.reviewInterval === 'number' && Number.isFinite(row.reviewInterval)) out.reviewInterval = row.reviewInterval
    if (row.syncBacklog === 'off' || row.syncBacklog === '1' || row.syncBacklog === '3' || row.syncBacklog === '5' || row.syncBacklog === 'strict') out.syncBacklog = row.syncBacklog
    if (row.scope === 'main' || row.scope === 'subagent' || row.scope === 'all') out.scope = row.scope
    if (typeof row.includeReasoning === 'boolean') out.includeReasoning = row.includeReasoning
    if (typeof out.name !== 'string') out.name = 'advisor'
    return out
  })
  const document: Record<string, unknown> = { advisors }
  if (typeof input.instructions === 'string') document.instructions = input.instructions
  if (typeof input.maxNotesPerUpdate === 'number' && Number.isFinite(input.maxNotesPerUpdate)) document.maxNotesPerUpdate = input.maxNotesPerUpdate
  return document as unknown as AdvisorConfigDocument
}

interface StoredSecret {
  id: string
  createdAt: number
  updatedAt: number
  value: string
}

class SecretsStore {
  readonly #path: string
  #entries: StoredSecret[] = []
  #optedIn = new Set<string>()

  constructor(dshHome: string) {
    this.#path = join(dshHome, 'tarness-named-secrets.json')
    const raw = readJsonSync(this.#path)
    if (isRecord(raw) && Array.isArray(raw.entries)) {
      this.#entries = raw.entries.flatMap(entry => {
        if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.value !== 'string') return []
        const createdAt = asNumber(entry.createdAt) ?? Date.now()
        const updatedAt = asNumber(entry.updatedAt) ?? createdAt
        return [{ id: entry.id, createdAt, updatedAt, value: entry.value }]
      })
    }
  }

  listMeta(sessionId: string, optIn?: boolean): { optedIn: boolean; vaultAvailable: boolean; entries: Array<{ id: string; createdAt: number; updatedAt: number }> } {
    if (optIn === true) this.#optedIn.add(sessionId)
    else if (optIn === false) this.#optedIn.delete(sessionId)
    const optedIn = this.#optedIn.has(sessionId)
    return {
      optedIn,
      vaultAvailable: true,
      entries: optedIn ? this.#entries.map(({ id, createdAt, updatedAt }) => ({ id, createdAt, updatedAt })) : [],
    }
  }

  async register(input: { id?: string; value?: string }): Promise<{ atom: { kind: 'secret'; id: string }; saved: boolean }> {
    const id = (input.id ?? '').trim().slice(0, 64) || `secret-${randomUUID().slice(0, 8)}`
    if (typeof input.value !== 'string' || input.value.length === 0) return { atom: { kind: 'secret', id }, saved: false }
    const now = Date.now()
    const existing = this.#entries.find(entry => entry.id === id)
    if (existing) {
      existing.value = input.value
      existing.updatedAt = now
    } else {
      this.#entries.push({ id, createdAt: now, updatedAt: now, value: input.value })
    }
    await writeJson(this.#path, { entries: this.#entries })
    return { atom: { kind: 'secret', id }, saved: true }
  }

  async remove(id: string): Promise<{ removed: boolean }> {
    const before = this.#entries.length
    this.#entries = this.#entries.filter(entry => entry.id !== id)
    if (this.#entries.length === before) return { removed: false }
    await writeJson(this.#path, { entries: this.#entries })
    return { removed: true }
  }
}

/* -------------------------------------------------------------------------- */
/* Dictation                                                                   */
/* -------------------------------------------------------------------------- */

function dictationConfiguration(
  enabled: boolean,
  language: string,
  submitTrigger: string,
): DictationConfiguration {
  const trigger = submitTrigger === 'release' || submitTrigger === 'release-complete' || submitTrigger === 'say-submit' ? submitTrigger : 'never'
  return {
    protocolVersion: 2,
    configurationId: 'dsh-runtime-dictation',
    available: enabled,
    enabled,
    model: 'local-dictation',
    language,
    submitTrigger: trigger,
    mode: 'streaming',
    languageSupport: 'supported',
    cloud: false,
    credentials: 'local',
    downloadRequired: false,
    ...(enabled ? {} : { blockedReason: 'disabled' as const }),
    sources: { enabled: 'runtime', language: 'runtime', submitTrigger: 'runtime' },
  }
}

/* -------------------------------------------------------------------------- */
/* Model availability                                                          */
/* -------------------------------------------------------------------------- */

interface ParsedModel {
  provider: string
  model: string
  name: string
  api: string
  reasoning?: boolean
  image?: boolean
  contextWindow?: number
  thinking?: RuntimeModelThinking
}

interface ModelSnapshot {
  snapshotId: string
  version: string
  expiresAt: number
  models: RuntimeAvailableModel[]
}

function parseScalar(raw: string): string {
  const trimmed = raw.trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/** Read providers/models from the profile models.yml plus role selectors in config.yml. */
export function parseModelsConfig(dshHome: string, fallbackProvider: string, fallbackModel: string): ParsedModel[] {
  const models = new Map<string, ParsedModel>()
  const add = (provider: string, model: string, name: string, api: string, extras?: Partial<ParsedModel>): void => {
    if (!provider || !model) return
    const selector = `${provider}/${model}`
    if (models.has(selector)) return
    models.set(selector, { provider, model, name: name || model, api: api || 'openai-completions', ...(extras ?? {}) })
  }

  let providersText = ''
  try {
    providersText = readFileSync(join(dshHome, 'models.yml'), 'utf8')
  } catch {
    providersText = ''
  }
  parseModelsYaml(providersText, add)

  let configText = ''
  try {
    configText = readFileSync(join(dshHome, 'config.yml'), 'utf8')
  } catch {
    configText = ''
  }
  for (const selector of parseRoleSelectors(configText)) {
    const index = selector.indexOf('/')
    if (index <= 0 || index >= selector.length - 1) continue
    const provider = selector.slice(0, index)
    const model = selector.slice(index + 1)
    // A role is a reference, not a provider registration. Stale references
    // must not resurrect a deleted provider in the picker.
    if (provider === 'deepseek-official') add(provider, model, model, 'openai-completions')
  }

  if (fallbackProvider === 'deepseek-official') add(fallbackProvider, fallbackModel, fallbackModel, 'openai-completions')
  const disabled = disabledProviderIds(configText)
  return [...models.values()].filter(model => !disabled.has(model.provider))
}

const RUNTIME_MODEL_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
const THINKING_MODES = ['effort', 'budget', 'google-level', 'anthropic-adaptive', 'anthropic-budget-effort'] as const

function parseThinkingMetadata(raw: unknown): RuntimeModelThinking | undefined {
  let record: Record<string, unknown> | undefined
  let rawEfforts: unknown[]
  if (Array.isArray(raw)) {
    rawEfforts = raw
  } else if (isRecord(raw)) {
    record = raw
    rawEfforts = Array.isArray(raw.efforts)
      ? raw.efforts
      : Array.isArray(raw.levels)
        ? raw.levels
        : []
  } else {
    return undefined
  }
  const wanted = new Set(rawEfforts.filter((item): item is string => typeof item === 'string'))
  const efforts = RUNTIME_MODEL_EFFORTS.filter(level => wanted.has(level)) as RuntimeModelEffort[]
  if (efforts.length === 0) return undefined
  const modeRaw = typeof record?.mode === 'string' ? record.mode : 'effort'
  const mode = (THINKING_MODES as readonly string[]).includes(modeRaw)
    ? modeRaw as RuntimeModelThinking['mode']
    : 'effort'
  const defaultRaw = typeof record?.defaultLevel === 'string' ? record.defaultLevel : undefined
  const effortMap: Partial<Record<RuntimeModelEffort, string>> = {}
  if (isRecord(record?.effortMap)) {
    for (const [key, value] of Object.entries(record.effortMap)) {
      if (typeof value === 'string' && (efforts as readonly string[]).includes(key)) {
        effortMap[key as RuntimeModelEffort] = value
      }
    }
  }
  return {
    mode,
    efforts,
    ...(defaultRaw !== undefined && (efforts as readonly string[]).includes(defaultRaw) ? { defaultLevel: defaultRaw as RuntimeModelEffort } : {}),
    ...(Object.keys(effortMap).length > 0 ? { effortMap } : {}),
    ...(record?.requiresEffort === true ? { requiresEffort: true } : {}),
    ...(typeof record?.supportsDisplay === 'boolean' ? { supportsDisplay: record.supportsDisplay } : {}),
    ...(record?.unverified === true ? { unverified: true } : {}),
  }
}

function parseModelsYaml(text: string, add: (provider: string, model: string, name: string, api: string, extras?: Partial<ParsedModel>) => void): void {
  if (text.trim().length === 0) return
  let root: unknown
  try {
    root = parseYaml(text)
  } catch {
    return
  }
  if (!isRecord(root) || !isRecord(root.providers)) return
  for (const [providerId, providerRaw] of Object.entries(root.providers)) {
    if (!isRecord(providerRaw)) continue
    const providerApi = typeof providerRaw.api === 'string' && providerRaw.api.length > 0 ? providerRaw.api : 'openai-completions'
    const models = Array.isArray(providerRaw.models) ? providerRaw.models : []
    for (const rawModel of models) {
      if (typeof rawModel === 'string') {
        if (rawModel.length > 0) add(providerId, rawModel, rawModel, providerApi)
        continue
      }
      if (!isRecord(rawModel)) continue
      const id = typeof rawModel.id === 'string' ? rawModel.id : ''
      if (id.length === 0) continue
      const name = typeof rawModel.name === 'string' && rawModel.name.length > 0 ? rawModel.name : id
      const api = typeof rawModel.api === 'string' && rawModel.api.length > 0 ? rawModel.api : providerApi
      const thinking = parseThinkingMetadata(rawModel.thinking ?? rawModel.thinkingConfig)
      const reasoning = typeof rawModel.reasoning === 'boolean' ? rawModel.reasoning : thinking !== undefined
      const rawInput = Array.isArray(rawModel.input) ? rawModel.input : []
      const image = rawModel.image === true || rawInput.includes('image')
      const rawContext = rawModel.contextWindow ?? rawModel.context_window
      const contextWindow = typeof rawContext === 'number' && Number.isFinite(rawContext) ? rawContext : undefined
      add(providerId, id, name, api, {
        reasoning,
        ...(image ? { image: true } : {}),
        ...(contextWindow === undefined ? {} : { contextWindow }),
        ...(thinking === undefined ? {} : { thinking }),
      })
    }
  }
}

function parseRoleSelectors(text: string): string[] {
  const selectors: string[] = []
  let inRoles = false
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    if (!inRoles) {
      if (indent === 0 && /^modelRoles\s*:/u.test(trimmed)) inRoles = true
      continue
    }
    if (indent === 0) {
      inRoles = false
      if (/^modelRoles\s*:/u.test(trimmed)) inRoles = true
      continue
    }
    const candidates: string[] = []
    const colon = /:\s*(.+)$/u.exec(trimmed)
    if (colon !== null) candidates.push(parseScalar(colon[1] ?? ''))
    if (trimmed.startsWith('-')) candidates.push(parseScalar(trimmed.slice(1)))
    for (const candidate of candidates) {
      const selector = parseScalar(candidate)
      if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:/-]+$/u.test(selector)) selectors.push(selector)
    }
  }
  return selectors
}

function toAvailableModel(model: ParsedModel): RuntimeAvailableModel {
  return {
    id: model.model,
    source: 'registry',
    provider: model.provider,
    model: model.model,
    selector: `${model.provider}/${model.model}`,
    name: model.name,
    api: model.api,
    kind: 'chat',
    image: model.image === true,
    reasoning: model.reasoning === true,
    tools: true,
    ...(model.thinking === undefined ? {} : { thinking: model.thinking.efforts, thinkingConfig: model.thinking }),
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
  } as RuntimeAvailableModel
}

class ModelAvailabilityProvider {
  readonly #dshHome: string
  readonly #fallbackProvider: string
  readonly #fallbackModel: string
  readonly #snapshots = new Map<string, ModelSnapshot>()
  #generation = 0
  #lastFingerprint = ''

  constructor(dshHome: string, fallbackProvider: string, fallbackModel: string) {
    this.#dshHome = dshHome
    this.#fallbackProvider = fallbackProvider
    this.#fallbackModel = fallbackModel
  }

  #buildVersion(): string {
    let fingerprint = ''
    for (const name of ['models.yml', 'config.yml']) {
      try {
        fingerprint += `${name}:${readFileSync(join(this.#dshHome, name), 'utf8')}\n`
      } catch {
        fingerprint += `${name}:missing\n`
      }
    }
    this.#lastFingerprint = createHash('sha256').update(fingerprint).digest('hex').slice(0, 16)
    return `dsh-${this.#generation}-${this.#lastFingerprint}`
  }

  #newSnapshot(): ModelSnapshot {
    const models = parseModelsConfig(this.#dshHome, this.#fallbackProvider, this.#fallbackModel).map(toAvailableModel)
    const snapshot: ModelSnapshot = {
      snapshotId: randomUUID(),
      version: this.#buildVersion(),
      expiresAt: Date.now() + 5 * 60_000,
      models,
    }
    this.#snapshots.set(snapshot.snapshotId, snapshot)
    return snapshot
  }

  #snapshotFor(snapshotId?: string): ModelSnapshot {
    if (snapshotId !== undefined) {
      const existing = this.#snapshots.get(snapshotId)
      if (existing !== undefined && existing.expiresAt > Date.now()) return existing
    }
    return this.#newSnapshot()
  }

  read(input: { sessionId: string; cursor?: string; providers?: string[]; limit?: number }): ModelAvailablePage {
    let snapshotId: string | undefined
    let offset = 0
    if (typeof input.cursor === 'string' && input.cursor.length > 0) {
      const [encodedSnapshot, rawOffset] = input.cursor.split(':')
      if (encodedSnapshot !== undefined) snapshotId = encodedSnapshot
      const parsed = Number(rawOffset)
      if (Number.isSafeInteger(parsed) && parsed >= 0) offset = parsed
    }
    const snapshot = this.#snapshotFor(snapshotId)
    const providerFilter = Array.isArray(input.providers) && input.providers.length > 0 ? new Set(input.providers) : undefined
    const all = providerFilter === undefined ? snapshot.models : snapshot.models.filter(model => providerFilter.has(model.provider))
    const rawLimit = input.limit ?? 200
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.trunc(rawLimit))) : 200
    const models = all.slice(offset, offset + limit)
    const nextOffset = offset + models.length
    const truncated = nextOffset < all.length
    const cursor = `${snapshot.snapshotId}:${offset}`
    return {
      sessionId: input.sessionId,
      snapshotId: snapshot.snapshotId,
      version: snapshot.version,
      expiresAt: snapshot.expiresAt,
      cursor: input.cursor ?? cursor,
      ...(truncated ? { nextCursor: `${snapshot.snapshotId}:${nextOffset}` } : {}),
      total: all.length,
      truncated,
      models,
    }
  }

  release(input: { snapshotId: string }): { released: boolean } {
    return { released: this.#snapshots.delete(input.snapshotId) }
  }

  refresh(sessionId: string): { sessionId: string; refreshed: true } {
    this.#snapshots.clear()
    this.#generation += 1
    return { sessionId, refreshed: true }
  }
}

/* -------------------------------------------------------------------------- */
/* Bridge provider                                                             */
/* -------------------------------------------------------------------------- */

const APPROVAL_MODES: ReadonlyArray<ApprovalMode> = ['always-ask', 'always-ask-cached', 'write', 'yolo']

export interface DshRuntimeBridgeProviderOptions {
  readonly dshHome: string
  readonly route: { readonly provider: string; readonly model: string }
  readonly settings: DshRuntimeSettingsStore
  /** Apply an approval mode to the live kernel session (sandbox + approval preset). */
  readonly applyKernelPermission: (mode: ApprovalMode) => Promise<void>
}

export class DshRuntimeBridgeProvider implements BridgeRuntimeSettingsProvider {
  readonly #dshHome: string
  readonly #settings: DshRuntimeSettingsStore
  readonly #applyKernelPermission: (mode: ApprovalMode) => Promise<void>
  readonly #features: FeatureSettingsStore
  readonly #native: NativePreferencesStore
  readonly #prediction: PredictionStore
  readonly #budgets: BudgetStore
  readonly #advisors: AdvisorStore
  readonly #secrets: SecretsStore
  readonly #models: ModelAvailabilityProvider
  #forgottenApprovals = 0

  constructor(options: DshRuntimeBridgeProviderOptions) {
    this.#dshHome = options.dshHome
    this.#settings = options.settings
    this.#applyKernelPermission = options.applyKernelPermission
    this.#features = new FeatureSettingsStore(options.dshHome)
    this.#native = new NativePreferencesStore(options.dshHome)
    this.#prediction = new PredictionStore(options.dshHome)
    this.#budgets = new BudgetStore(options.dshHome)
    this.#advisors = new AdvisorStore(options.dshHome)
    this.#secrets = new SecretsStore(options.dshHome)
    this.#models = new ModelAvailabilityProvider(options.dshHome, options.route.provider, options.route.model)
  }

  async resolveRole(role: string): Promise<string | undefined> {
    const config = parseYaml(await readFile(join(this.#dshHome, 'config.yml'), 'utf8'))
    const roles = isRecord(config) ? config.modelRoles : undefined
    const exact = isRecord(roles) ? roles[role] : undefined
    const selection = Array.isArray(exact) ? exact[0] : exact
    return typeof selection === 'string' ? selection : undefined
  }

  serviceTiers(selector: string): readonly import('@tarness/studio-protocol').SessionTier[] {
    const slash = selector.indexOf('/')
    const provider = selector.slice(0, slash)
    const model = selector.slice(slash + 1)
    try {
      const doc = parseYaml(readFileSync(join(this.#dshHome, 'models.yml'), 'utf8'))
      const row = doc?.providers?.[provider]
      const url = new URL(row?.baseUrl ?? row?.baseURL)
      if (url.origin !== 'https://api.openai.com' || row.api !== 'openai-responses') return ['standard']
      const base = model.replace(/-\d{4}-\d{2}-\d{2}$/, '')
      const fast = ['gpt-5.6-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-6.1-sol',
        'gpt-6.1-terra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.3-astra']
      if (base === 'gpt-6.1-sol') return ['standard', 'slow', 'priority', 'ultrafast']
      if (['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra'].includes(base)) return ['standard', 'priority', 'ultrafast']
      if (fast.includes(base)) return ['standard', 'priority']
      return ['standard']
    } catch { return ['standard'] }
  }

  snapshot(): {
    readonly values: Partial<StudioRuntimeSettingsSnapshot>
    readonly activation?: StudioRuntimeSettingsActivation
    readonly approvalMode?: ApprovalMode
    readonly compactionSpeculation?: StudioCompactionSpeculation
  } {
    const settings = this.#settings.snapshot()
    return {
      ...settings,
      approvalMode: this.#settings.approvalModeValue(),
      compactionSpeculation: 'idle',
    }
  }

  get(input: { readonly keys?: ReadonlyArray<string>; readonly checkHindsight?: boolean }): StudioRuntimeSettingsGetResult {
    return this.#settings.get(input)
  }

  set(input: { readonly key: string; readonly value: unknown; readonly persist?: boolean }): Promise<StudioRuntimeSettingsSetResult> {
    return this.#settings.set(input)
  }

  async applyApprovalMode(mode: ApprovalMode): Promise<void> {
    if (!APPROVAL_MODES.includes(mode)) throw new Error(`Unsupported approval mode: ${mode}`)
    await this.#applyKernelPermission(mode)
  }

  async invoke(operation: StudioOperation): Promise<unknown> {
    switch (operation.kind) {
      case 'permissions.mode.set': {
        if (!APPROVAL_MODES.includes(operation.mode)) throw new Error(`Unsupported approval mode: ${String(operation.mode)}`)
        const mode = await this.#settings.setApprovalMode(operation.mode, operation.persist !== false)
        return { mode }
      }
      case 'approvals.forget':
        this.#forgottenApprovals += 1
        return { forgotten: this.#forgottenApprovals, cleared: true }
      case 'preferences.features.get':
        return this.#features.list(operation.sessionId)
      case 'preferences.features.set':
        return this.#features.set(operation.sessionId, operation.key, operation.value, operation.scope)
      case 'preferences.features.clearOverride':
        return this.#features.clearOverride(operation.sessionId, operation.key)
      case 'preferences.native.get':
        return this.#native.list(operation.sessionId)
      case 'preferences.native.set':
        return this.#native.set(operation.sessionId, operation.key, operation.value, operation.scope)
      case 'preferences.native.clearOverride':
        return this.#native.clearOverride(operation.sessionId, operation.key)
      case 'prediction.status':
        return this.#prediction.status(operation.sessionId)
      case 'prediction.configure':
        return this.#prediction.configure(operation.sessionId, operation.method, operation.scope)
      case 'prediction.clearOverride':
        return this.#prediction.clearOverride(operation.sessionId)
      case 'dictation.inspect': {
        const enabled = this.#features.effective(operation.sessionId, 'stt.enabled') === true
        const language = asString(this.#features.effective(operation.sessionId, 'stt.language'), 'zh')
        const submitTrigger = asString(this.#features.effective(operation.sessionId, 'stt.submitTrigger'), 'never')
        return dictationConfiguration(enabled, language, submitTrigger)
      }
      case 'session.budget.get':
        return this.#budgets.get(operation.sessionId)
      case 'session.budget.set':
        return this.#budgets.set(operation.sessionId, operation.warnCost, operation.maxCost, operation.scope)
      case 'session.budget.clearOverride':
        return this.#budgets.clearOverride(operation.sessionId)
      case 'advisors.config.get':
        return this.#advisors.get(operation.scope)
      case 'advisors.config.save':
        return this.#advisors.save(operation.scope, operation.document)
      case 'secrets.listMeta':
        return this.#secrets.listMeta(operation.sessionId, operation.optIn)
      case 'secrets.register':
        return this.#secrets.register({ ...(operation.name === undefined ? {} : { id: operation.name }), ...(operation.value === undefined ? {} : { value: operation.value }) })
      case 'secrets.remove':
        return this.#secrets.remove(operation.id)
      case 'models.available.read':
        return this.#models.read({
          sessionId: operation.sessionId,
          ...(operation.cursor === undefined ? {} : { cursor: operation.cursor }),
          ...(operation.providers === undefined ? {} : { providers: [...operation.providers] }),
          ...(operation.limit === undefined ? {} : { limit: operation.limit }),
        })
      case 'models.available.release':
        return this.#models.release({ snapshotId: operation.snapshotId })
      case 'models.available.refresh':
        return this.#models.refresh(operation.sessionId)
      default:
        throw new Error(`dsh runtime does not implement operation: ${operation.kind}`)
    }
  }
}