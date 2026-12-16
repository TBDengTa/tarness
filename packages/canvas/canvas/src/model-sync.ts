/**
 * 把 Tarness（OMP 模型配置）读模型映射成无限画布的渠道 / 模型配置。
 *
 * 上游画布通过 `GET/PUT /api/channels` 管理模型渠道；Tarness 是唯一配置源，
 * 所以这里只做结构转换，不读磁盘、不发请求。API key 只在主进程内存中流转，
 * 不进入日志、状态或渲染层。
 */

export type CanvasModelCapability = 'text' | 'image' | 'video' | 'audio'

export interface CanvasChannelModel {
  readonly name: string
  readonly capability: CanvasModelCapability
  readonly scriptId: string
}

export interface CanvasChannelGroup {
  readonly id: string
  readonly name: string
  readonly apiKey: string
  readonly models: readonly CanvasChannelModel[]
}

export interface CanvasChannel {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
  readonly groups: readonly CanvasChannelGroup[]
}

/** 结构兼容 `@tarness/client-contract` 的 ModelConfigReadModel，避免新增包依赖。 */
export interface CanvasModelConfigLike {
  readonly providers: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly api?: string
    readonly type?: string
    readonly configurationMode?: string
    readonly endpointUrl?: string
    readonly enabled?: boolean
    readonly status?: string
    readonly auth: {
      readonly type: string
      readonly hasSecret?: boolean
      readonly apiKey?: string
      readonly envName?: string
    }
    readonly models: ReadonlyArray<{
      readonly id?: string
      readonly name?: string
      readonly kind?: string
      readonly api?: string
      readonly baseUrl?: string
      readonly status?: string
    }>
    readonly headers?: Readonly<Record<string, string>>
  }>
}

export interface MapCanvasChannelsOptions {
  /** 主进程传入 `process.env`；测试传固定对象。 */
  readonly env?: Readonly<Record<string, string | undefined>>
}

export interface CanvasChannelMappingResult {
  readonly channels: readonly CanvasChannel[]
  readonly providerCount: number
  readonly modelCount: number
  /** 给人看的中文原因，不含密钥。 */
  readonly skipped: readonly string[]
}

const PLACEHOLDER_LOCAL_KEY = 'tarness-local'

function providerLabel(provider: { id: string; name?: string }): string {
  return (provider.name ?? provider.id).trim() || provider.id
}

function resolveApiKey(
  provider: CanvasModelConfigLike['providers'][number],
  options: MapCanvasChannelsOptions,
): { ok: true; apiKey: string } | { ok: false; reason: string } {
  const auth = provider.auth
  if (auth.type === 'none') return { ok: true, apiKey: PLACEHOLDER_LOCAL_KEY }
  if (auth.type === 'api-key') {
    const apiKey = auth.apiKey?.trim()
    if (apiKey) return { ok: true, apiKey }
    return { ok: false, reason: '未配置 API Key' }
  }
  if (auth.type === 'env') {
    const name = auth.envName?.trim()
    const apiKey = name ? options.env?.[name]?.trim() : undefined
    if (apiKey) return { ok: true, apiKey }
    return { ok: false, reason: name ? `环境变量 ${name} 未设置` : '未指定环境变量名' }
  }
  if (auth.type === 'oauth') return { ok: false, reason: 'OAuth 登录凭据不能直接映射为画布 HTTP 渠道' }
  if (auth.type === 'command') return { ok: false, reason: '动态命令凭据不能直接映射为画布 HTTP 渠道' }
  return { ok: false, reason: `不支持的认证方式：${auth.type || '未知'}` }
}

function normalizeBaseUrl(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!/^https?:\/\//i.test(trimmed)) return undefined
  try {
    const url = new URL(trimmed)
    return url.toString().replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

function inferCapability(kind: string | undefined, modelName: string): CanvasModelCapability | null {
  switch (kind) {
    case 'image': return 'image'
    case 'video': return 'video'
    case 'tts': return 'audio'
    case 'stt':
    case 'embedding':
    case 'rerank':
    case 'search':
      return null
    case 'chat':
    case 'tiny':
    case 'judge':
      return 'text'
  }
  const lower = modelName.toLowerCase()
  if (/(?:^|[^a-z])(?:tts|speech|audio)(?:[^a-z]|$)/.test(lower)) return 'audio'
  if (/(?:^|[^a-z])(?:video|veo|sora|kling|seedance|runway|hailuo|wan\d)(?:[^a-z]|$)/.test(lower)) return 'video'
  if (/(?:image|dall-e|imagen|flux|midjourney|stable-diffusion|sdxl|sd3|seedream|nano-banana|gpt-image|qwen-image|recraft)/.test(lower)) return 'image'
  return 'text'
}

function chooseScriptId(api: string, capability: CanvasModelCapability, modelName: string): string {
  const normalized = api.toLowerCase()
  const model = modelName.toLowerCase()
  const isGoogle = /google|gemini|vertex/.test(`${normalized} ${model}`)
  const isAnthropic = /anthropic|claude/.test(normalized)
  if (capability === 'text') {
    if (isAnthropic) return 'anthropic-text'
    if (isGoogle) return 'gemini-text'
    if (/openai-(?:codex-)?responses|azure-openai-responses/.test(normalized)) return 'openai-text'
    return 'openai-chat-text'
  }
  if (capability === 'image') {
    if (isGoogle) return 'gemini-image'
    return 'openai-image'
  }
  if (capability === 'video') {
    if (isGoogle) return 'gemini-video'
    return 'openai-video'
  }
  if (capability === 'audio') {
    if (/chat-audio|audio-chat/.test(normalized)) return 'openai-chat-audio'
    return 'openai-audio'
  }
  return 'openai-audio'
}

function normalizeModelName(value: string): string {
  return value.trim()
}

/** 映射成画布 `/api/channels` 的 channels 载荷。 */
export function mapModelConfigToCanvasChannels(
  config: CanvasModelConfigLike,
  options: MapCanvasChannelsOptions = {},
): CanvasChannelMappingResult {
  const channels: CanvasChannel[] = []
  const skipped: string[] = []
  let modelCount = 0

  for (const provider of config.providers ?? []) {
    const label = providerLabel(provider)
    if (provider.enabled === false) {
      skipped.push(`${label}：渠道已停用`)
      continue
    }
    if (provider.configurationMode === 'managed') {
      skipped.push(`${label}：托管登录渠道不支持同步到画布`)
      continue
    }
    const baseUrl = normalizeBaseUrl(provider.endpointUrl)
    if (baseUrl === undefined) {
      skipped.push(`${label}：缺少可用的 HTTP 接口地址`)
      continue
    }
    const key = resolveApiKey(provider, options)
    if (!key.ok) {
      skipped.push(`${label}：${key.reason}`)
      continue
    }
    const models: CanvasChannelModel[] = []
    const seen = new Set<string>()
    for (const model of provider.models ?? []) {
      const rawName = normalizeModelName(model.id || model.name || '')
      if (!rawName || seen.has(rawName)) continue
      const capability = inferCapability(model.kind, rawName)
      if (capability === null) continue
      const modelApi = model.api || provider.api || provider.type || ''
      const scriptId = chooseScriptId(modelApi, capability, rawName)
      models.push({ name: rawName, capability, scriptId })
      seen.add(rawName)
    }
    if (models.length === 0) {
      skipped.push(`${label}：没有可映射到画布的模型（支持文本/图像/视频/音频）`)
      continue
    }
    const providerId = provider.id.trim() || `provider-${channels.length}`
    const id = `tarness-${providerId}`
    channels.push({
      id,
      name: label,
      baseUrl,
      groups: [{
        id: `${id}-default`,
        name: label,
        apiKey: key.apiKey,
        models,
      }],
    })
    modelCount += models.length
  }

  return { channels, providerCount: channels.length, modelCount, skipped }
}

/** 画布 `/api/channels` 响应在公开读模型里会清空 apiKey，这里只读取 needs。 */
export function countPublicChannelModels(value: unknown): number {
  if (typeof value !== 'object' || value === null) return 0
  const channels = (value as { channels?: unknown }).channels
  if (!Array.isArray(channels)) return 0
  let total = 0
  for (const channel of channels) {
    if (typeof channel !== 'object' || channel === null) continue
    const groups = (channel as { groups?: unknown }).groups
    if (!Array.isArray(groups)) continue
    for (const group of groups) {
      if (typeof group !== 'object' || group === null) continue
      const models = (group as { models?: unknown }).models
      if (Array.isArray(models)) total += models.length
    }
  }
  return total
}
