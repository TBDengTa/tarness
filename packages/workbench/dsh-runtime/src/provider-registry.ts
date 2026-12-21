/**
 * Register the providers a desktop profile keeps in `models.yml` with the dsh
 * `llm-pi-ai` adapter.
 *
 * The desktop edits `models.yml` for the model catalogue UI, but the dsh kernel
 * only serves routes that a Cordis profile (or provider row) declares. This
 * module turns the custom OpenAI/Anthropic/Gemini-compatible entries of
 * `models.yml` into `@tarness/dsh-llm-pi-ai/provider` rows and collects the API
 * keys to inject into the kernel child process. Keys never enter the generated
 * patch: rows reference them through `apiKeyEnv`.
 */
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { envNameForProviderId, isModelEnvConfigName, providerApiBase } from '@tarness/client-contract'
import { parse, stringify } from 'yaml'

export function disabledProviderIds(config: string): Set<string> {
  try {
    const ids = asRecord(parse(config))?.disabledProviders
    return new Set(Array.isArray(ids) ? ids.filter((value): value is string => typeof value === 'string') : [])
  } catch {
    throw new Error('Invalid config.yml: check provider settings')
  }
}

export const RUNTIME_PROVIDERS_PATCH_FILE = 'tarness-runtime-providers.patch.yml'

const SUPPORTED_APIS = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
])

const MODEL_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

interface RawRecord {
  readonly [key: string]: unknown
}

interface ParsedThinking {
  readonly efforts: ReadonlyArray<string>
  readonly defaultLevel?: string
  readonly effortMap?: Readonly<Record<string, string>>
  readonly requiresEffort?: boolean
}

export interface RuntimeProviderRegistration {
  readonly patchPath: string
  readonly env: Readonly<Record<string, string>>
  readonly routeKeys: ReadonlyArray<string>
}

function asRecord(value: unknown): RawRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RawRecord : undefined
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function parseThinking(raw: unknown): ParsedThinking | undefined {
  const record = asRecord(raw)
  if (record === undefined) {
    if (!Array.isArray(raw)) return undefined
    const wanted = new Set(raw.filter((item): item is string => typeof item === 'string'))
    const efforts = MODEL_EFFORTS.filter(effort => wanted.has(effort))
    return efforts.length > 0 ? { efforts } : undefined
  }
  const source = Array.isArray(record.efforts) ? record.efforts : []
  const wanted = new Set(source.filter((item): item is string => typeof item === 'string'))
  const efforts = MODEL_EFFORTS.filter(effort => wanted.has(effort))
  if (efforts.length === 0) return undefined
  const defaultLevel = textOf(record.defaultLevel)
  const effortMapRecord = asRecord(record.effortMap)
  const effortMap = effortMapRecord === undefined
    ? undefined
    : Object.fromEntries(Object.entries(effortMapRecord).flatMap(([key, value]) =>
      typeof value === 'string' && value.length > 0 ? [[key, value]] : []))
  return {
    efforts,
    ...(defaultLevel !== undefined && efforts.some(effort => effort === defaultLevel) ? { defaultLevel } : {}),
    ...(effortMap !== undefined && Object.keys(effortMap).length > 0 ? { effortMap } : {}),
    ...(record.requiresEffort === true ? { requiresEffort: true } : {}),
  }
}

function reasoningEffortsFor(rawModel: RawRecord, thinking: ParsedThinking | undefined): unknown {
  const isReasoning = rawModel.reasoning === true || thinking !== undefined
  if (!isReasoning) return false
  const requested = thinking?.efforts ?? [...MODEL_EFFORTS]
  const levels: Record<string, string | null> = {}
  if (thinking?.requiresEffort !== true) levels.off = null
  for (const effort of requested) {
    levels[effort] = thinking?.effortMap?.[effort] ?? effort
  }
  return levels
}

function inputFor(rawModel: RawRecord): ReadonlyArray<string> | undefined {
  const rawInput = Array.isArray(rawModel.input)
    ? rawModel.input.filter((item): item is string => typeof item === 'string')
    : undefined
  const image = rawModel.image === true || rawInput?.includes('image') === true
  if (!image) return undefined
  return ['text', 'image']
}

function modelProfileFor(rawModel: unknown): RawRecord | undefined {
  if (typeof rawModel === 'string') {
    return rawModel.trim().length > 0 ? { id: rawModel.trim(), harness: 'native', reasoningEfforts: false } : undefined
  }
  const record = asRecord(rawModel)
  if (record === undefined) return undefined
  const id = textOf(record.id)
  if (id === undefined) return undefined
  const thinking = parseThinking(record.thinking ?? record.thinkingConfig)
  const name = textOf(record.name)
  const contextWindow = positiveNumber(record.contextWindow ?? record.context_window)
  const maxTokens = positiveNumber(record.maxTokens ?? record.max_tokens)
  const input = inputFor(record)
  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(input === undefined ? {} : { input }),
    // An explicitly configured API model takes precedence over CLI brand rules.
    harness: textOf(record.harness) ?? 'native',
    reasoningEfforts: reasoningEffortsFor(record, thinking),
  }
}

/** Env var that carries one route's API key to the kernel process. */
export function providerKeyEnvName(providerId: string): string {
  return `TARNESS_LLM_KEY_${Buffer.from(providerId).toString('hex')}`
}

/**
 * Build and write the provider patch for every serviceable route in
 * `<dshHome>/models.yml`.
 */
export async function writeRuntimeProvidersPatch(dshHome: string): Promise<RuntimeProviderRegistration> {
  let source = ''
  try {
    source = await readFile(join(dshHome, 'models.yml'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot read models.yml')
    source = ''
  }
  const entries: Array<Record<string, unknown>> = []
  const env: Record<string, string> = {}
  const routeKeys: string[] = []

  let root: unknown
  try {
    root = source.trim().length > 0 ? parse(source) : {}
  } catch {
    throw new Error('Invalid models.yml: check provider settings')
  }
  const config = await readFile(join(dshHome, 'config.yml'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  const disabled = disabledProviderIds(config)
  const providers = asRecord(asRecord(root)?.providers) ?? {}
  for (const [rawId, rawProvider] of Object.entries(providers)) {
    const id = rawId.trim()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) continue
    if (disabled.has(id)) continue
    const provider = asRecord(rawProvider)
    if (provider === undefined || provider.enabled === false || provider.disabled === true) continue
    const wire = textOf(provider.api) ?? 'openai-completions'
    const api = wire === 'openrouter' ? 'openai-completions' : wire
    if (!SUPPORTED_APIS.has(api)) continue
    const baseURL = textOf(provider.baseUrl ?? provider.baseURL ?? provider.endpointUrl)
    if (baseURL === undefined) continue
    const rawModels = Array.isArray(provider.models) ? provider.models : []
    const models = rawModels
      .map(modelProfileFor)
      .filter((model): model is RawRecord => model !== undefined)
    if (models.length === 0) continue

    let apiKeyEnv = textOf(provider.apiKeyEnv)
    const apiKey = textOf(provider.apiKey)
    if (provider.auth === 'none') {
      // pi-ai's OpenAI client requires a nonempty token even for a local
      // server without auth. Never let it discover a real ambient API key.
      apiKeyEnv = providerKeyEnvName(id)
      env[apiKeyEnv] = 'tarness-local-no-auth'
    } else if (apiKey?.startsWith('!')) {
      continue
    } else if (apiKey !== undefined && isModelEnvConfigName(apiKey)) {
      apiKeyEnv = apiKey
    } else if (apiKey !== undefined) {
      apiKeyEnv = providerKeyEnvName(id)
      env[apiKeyEnv] = apiKey
    } else if (!apiKeyEnv && process.env[envNameForProviderId(id)]) {
      apiKeyEnv = envNameForProviderId(id)
    }
    const displayName = textOf(provider.name) ?? id
    entries.push({
      insert: [
        {
          id: `tarness-provider-${id}`,
          name: '@tarness/dsh-llm-pi-ai/provider',
          config: {
            provider: id,
            displayName,
            api,
            baseURL: providerApiBase(baseURL, api),
            ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
            models,
          },
        },
      ],
    })
    routeKeys.push(id)
  }

  const patchPath = join(dshHome, RUNTIME_PROVIDERS_PATCH_FILE)
  const content = entries.length === 0 ? '[]\n' : stringify(entries, { lineWidth: 0, blockQuote: false })
  // Multiple desktop sessions may start together. A kernel must see a
  // complete configuration even when another launch refreshes the file.
  const temporary = patchPath + '.' + randomUUID()
  try {
    await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, patchPath)
  } finally {
    await rm(temporary, { force: true })
  }
  return { patchPath, env, routeKeys }
}