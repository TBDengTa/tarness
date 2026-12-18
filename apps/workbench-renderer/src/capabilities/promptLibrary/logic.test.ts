import { describe, expect, it } from 'vitest'
import { PROMPT_ENTRIES, PROMPT_LIBRARY_META, PROMPT_LIBRARY_SOURCES, loadPromptContent } from './data'
import { filterPrompts, extractVariables, pageNumbers, paginate, renderPrompt } from './logic'

describe('prompt library generated data', () => {
  it('contains unique, complete entries from all six sources', () => {
    expect(PROMPT_ENTRIES.length).toBeGreaterThan(1200)
    expect(PROMPT_LIBRARY_META.total).toBe(PROMPT_ENTRIES.length)
    expect(PROMPT_LIBRARY_SOURCES.map(source => source.id)).toEqual([
      'stylekit',
      'motionsites',
      'screenbench',
      'yao',
      'aishort',
      'prompts',
    ])
    const ids = new Set<string>()
    for (const entry of PROMPT_ENTRIES) {
      expect(ids.has(entry.id)).toBe(false)
      ids.add(entry.id)
      expect(entry.title.length).toBeGreaterThan(0)
      expect(entry.summary.length).toBeGreaterThan(0)
      expect(entry.category.length).toBeGreaterThan(0)
      expect(entry.author.length).toBeGreaterThan(0)
      expect(entry.license.length).toBeGreaterThan(0)
      expect(entry.sourceUrl).toMatch(/^https:\/\//)
      expect(entry.words).toBeGreaterThan(30)
    }
  })

  it('lazily loads non-empty prompt bodies for every source', async () => {
    for (const source of PROMPT_LIBRARY_SOURCES) {
      const entry = PROMPT_ENTRIES.find(item => item.source === source.id)
      expect(entry).toBeTruthy()
      const content = await loadPromptContent(entry!)
      expect(content.length).toBeGreaterThan(30)
    }
  })
})

describe('prompt library filtering and pagination', () => {
  const base = {
    query: '',
    category: 'all',
    source: 'all',
    quick: 'all' as const,
    favorites: new Set<string>(),
    recentIds: [] as string[],
  }

  it('filters by query, category, source, favorites and recent order', () => {
    expect(filterPrompts(PROMPT_ENTRIES, { ...base, source: 'stylekit' }).length).toBe(154)
    expect(filterPrompts(PROMPT_ENTRIES, { ...base, category: '编程与技术' }).length).toBeGreaterThan(100)
    expect(filterPrompts(PROMPT_ENTRIES, { ...base, query: 'Nano Banana' }).length).toBeGreaterThan(0)
    const first = PROMPT_ENTRIES[0]!
    const second = PROMPT_ENTRIES[1]!
    expect(
      filterPrompts(PROMPT_ENTRIES, { ...base, quick: 'favorite', favorites: new Set([first.id]) }).map(entry => entry.id),
    ).toEqual([first.id])
    expect(
      filterPrompts(PROMPT_ENTRIES, { ...base, quick: 'recent', recentIds: [second.id, first.id] }).map(entry => entry.id),
    ).toEqual([second.id, first.id])
  })

  it('paginates with clamping and compact page numbers', () => {
    const page = paginate(PROMPT_ENTRIES, 1, 12)
    expect(page.items).toHaveLength(12)
    expect(page.start).toBe(1)
    expect(page.end).toBe(12)
    expect(page.pageCount).toBe(Math.ceil(PROMPT_ENTRIES.length / 12))
    expect(paginate(PROMPT_ENTRIES, 999, 12).page).toBe(page.pageCount)
    expect(pageNumbers(1, 10)).toEqual([1, 2, 3, 4, 'ellipsis', 10])
    expect(pageNumbers(5, 10)).toEqual([1, 'ellipsis', 4, 5, 6, 'ellipsis', 10])
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3])
  })
})

describe('prompt placeholders', () => {
  it('extracts only real variables, not markdown links or Tailwind arbitrary values', () => {
    const source =
      '请为 {{topic}} 设计界面，面向 [目标用户]，使用 [[Tailwind]] 的 bg-[#fff] 和 w-[calc(100%-1rem)]，参考 [Guide](https://example.com)。'
    const vars = extractVariables(source)
    expect(vars).toContain('{{topic}}')
    expect(vars).toContain('[目标用户]')
    expect(vars).not.toContain('[Guide]')
    expect(vars).not.toContain('[#fff]')
    expect(vars).not.toContain('[calc(100%-1rem)]')
    expect(renderPrompt(source, { '{{topic}}': '咖啡店', '[目标用户]': '上班族' })).toContain('请为 咖啡店 设计界面，面向 上班族')
    expect(renderPrompt(source, { '{{topic}}': '  ' })).toContain('{{topic}}')
  })
})
