import type { IconName } from '../../icons'
import type { PromptEntry, PromptFilters } from './types'

export const PAGE_SIZE = 12

export interface PromptPage {
  readonly page: number
  readonly pageCount: number
  readonly start: number
  readonly end: number
  readonly items: readonly PromptEntry[]
}

export function filterPrompts(entries: readonly PromptEntry[], filters: PromptFilters): readonly PromptEntry[] {
  const query = filters.query.trim().toLowerCase()
  const recentIndex = new Map(filters.recentIds.map((id, index) => [id, index]))
  const filtered = entries.filter((entry) => {
    if (filters.category !== 'all' && entry.category !== filters.category) return false
    if (filters.source !== 'all' && entry.source !== filters.source) return false
    if (filters.quick === 'favorite' && !filters.favorites.has(entry.id)) return false
    if (filters.quick === 'recent' && !recentIndex.has(entry.id)) return false
    if (!query) return true
    const haystack = [
      entry.title,
      entry.summary,
      entry.category,
      entry.sourceName,
      entry.author,
      entry.license,
      ...entry.tags,
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(query)
  })
  if (filters.quick === 'recent') {
    return [...filtered].sort((a, b) => (recentIndex.get(a.id) ?? 0) - (recentIndex.get(b.id) ?? 0))
  }
  return filtered
}

export function paginate(items: readonly PromptEntry[], page: number, pageSize = PAGE_SIZE): PromptPage {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pageCount)
  const start = (current - 1) * pageSize
  const slice = items.slice(start, start + pageSize)
  return {
    page: current,
    pageCount,
    start: items.length ? start + 1 : 0,
    end: start + slice.length,
    items: slice,
  }
}

export function pageNumbers(page: number, pageCount: number): Array<number | 'ellipsis'> {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, index) => index + 1)
  const result: Array<number | 'ellipsis'> = [1]
  const from = page <= 3 ? 2 : page >= pageCount - 2 ? pageCount - 3 : page - 1
  const to = page <= 3 ? 4 : page >= pageCount - 2 ? pageCount - 1 : page + 1
  if (from > 2) result.push('ellipsis')
  for (let index = from; index <= to; index++) result.push(index)
  if (to < pageCount - 1) result.push('ellipsis')
  result.push(pageCount)
  return result
}

/**
 * Extract fill-in placeholders from a prompt.
 *
 * We deliberately avoid scanning every `[...]` because design prompts are full
 * of markdown links and Tailwind arbitrary values such as `[#fff]`. Only
 * `{{variable}}` plus bracket placeholders that contain Chinese/word characters
 * are treated as variables.
 */
export function extractVariables(content: string): readonly string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const add = (token: string) => {
    const clean = token.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    found.push(clean)
  }
  for (const match of content.matchAll(/\{\{\s*[^{}\n]{1,40}\s*\}\}/g)) add(match[0])
  for (const match of content.matchAll(/\[([^\]\n()[\]/\\#]{1,20})\](?!\()/g)) {
    const label = (match[1] ?? '').trim()
    if (!/[\u4e00-\u9fffA-Za-z0-9_]/.test(label)) continue
    if (label.includes('=') || /^(?:x|y|top|bottom|\d+(?:px|rem|em|%|vw|vh)?)$/i.test(label)) continue
    if (/[\u4e00-\u9fff]/.test(label) || /^[A-Za-z][A-Za-z0-9 _-]{1,19}$/.test(label)) add(match[0])
  }
  return found
}

export function renderPrompt(content: string, values: Readonly<Record<string, string>>): string {
  return content.replace(/\{\{\s*[^{}\n]{1,40}\s*\}\}|\[([^\]\n()[\]/\\#]{1,20})\](?!\()/g, (token, label?: string) => {
    if (!(token in values)) return token
    if (label !== undefined && !/[\u4e00-\u9fffA-Za-z0-9_]/.test(label)) return token
    const value = values[token]?.trim()
    return value ? value : token
  })
}

export function formatWordCount(words: number): string {
  if (words >= 10000) return `${(words / 1000).toFixed(0)}k 字`
  if (words >= 1000) return `${(words / 1000).toFixed(1)}k 字`
  return `${words} 字`
}

export const CATEGORY_ICONS: Readonly<Record<string, IconName>> = {
  '网页与 UI 设计': 'layout',
  '动效与 3D': 'layers',
  '移动端与多屏': 'phone',
  '提示词工程': 'sparkles',
  '写作与内容': 'type',
  '营销与增长': 'chart',
  '效率与职场': 'clock',
  '学习与教育': 'book',
  '编程与技术': 'code',
  '角色扮演': 'user',
  '生活与健康': 'pulse',
}

export function categoryIcon(category: string): IconName {
  return CATEGORY_ICONS[category] ?? 'file'
}

export function languageLabel(language: string): string {
  if (language === 'zh') return '中文'
  return '英文原文'
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall back below */
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    textarea.remove()
    return ok
  } catch {
    return false
  }
}
