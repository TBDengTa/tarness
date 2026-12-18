export type PromptKind = 'design' | 'motion' | 'mobile' | 'productivity' | 'role' | 'prompt'

export interface PromptSourceInfo {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly author: string
  readonly license: string
  readonly licenseUrl: string
  readonly homepage: string
  readonly count: number
  readonly kind: string
}

export interface PromptEntry {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly category: string
  readonly tags: readonly string[]
  readonly source: string
  readonly sourceName: string
  readonly author: string
  readonly license: string
  readonly licenseUrl: string
  readonly sourceUrl: string
  readonly language: string
  readonly kind: string
  readonly colors: readonly string[]
  readonly words: number
  readonly hasVariables: boolean
}

export type QuickFilter = 'all' | 'favorite' | 'recent'

export interface PromptFilters {
  readonly query: string
  readonly category: string
  readonly source: string
  readonly quick: QuickFilter
  readonly favorites: ReadonlySet<string>
  readonly recentIds: readonly string[]
}
