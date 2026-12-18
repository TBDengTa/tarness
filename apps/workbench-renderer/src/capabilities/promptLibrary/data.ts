import { LIBRARY_ENTRIES, LIBRARY_META } from './generated/index'
import type { PromptEntry, PromptSourceInfo } from './types'

export const PROMPT_LIBRARY_META = LIBRARY_META as unknown as {
  readonly version: number
  readonly generatedAt: string
  readonly total: number
  readonly categories: readonly string[]
  readonly sources: readonly PromptSourceInfo[]
}

export const PROMPT_LIBRARY_SOURCES: readonly PromptSourceInfo[] = PROMPT_LIBRARY_META.sources

export const PROMPT_ENTRIES: readonly PromptEntry[] = LIBRARY_ENTRIES as unknown as readonly PromptEntry[]

export const PROMPT_ENTRY_MAP: ReadonlyMap<string, PromptEntry> = new Map(
  PROMPT_ENTRIES.map(entry => [entry.id, entry]),
)

type ShardLoader = () => Promise<{ default: ReadonlyArray<{ readonly id: string; readonly content: string }> }>

const SHARD_LOADERS: Readonly<Record<string, ShardLoader>> = {
  stylekit: () => import('./generated/sources/stylekit'),
  motionsites: () => import('./generated/sources/motionsites'),
  screenbench: () => import('./generated/sources/screenbench'),
  yao: () => import('./generated/sources/yao'),
  aishort: () => import('./generated/sources/aishort'),
  prompts: () => import('./generated/sources/prompts'),
}

const shardCache = new Map<string, Map<string, string>>()

async function loadShard(source: string): Promise<Map<string, string>> {
  const cached = shardCache.get(source)
  if (cached) return cached
  const loader = SHARD_LOADERS[source]
  if (!loader) throw new Error(`未知的提示词来源：${source}`)
  const mod = await loader()
  const map = new Map(mod.default.map(row => [row.id, row.content]))
  shardCache.set(source, map)
  return map
}

export async function loadPromptContent(entry: Pick<PromptEntry, 'id' | 'source'>): Promise<string> {
  const shard = await loadShard(entry.source)
  const content = shard.get(entry.id)
  if (!content) throw new Error(`未找到提示词正文：${entry.id}`)
  return content
}

export function sourceById(sourceId: string): PromptSourceInfo | undefined {
  return PROMPT_LIBRARY_SOURCES.find(source => source.id === sourceId)
}
