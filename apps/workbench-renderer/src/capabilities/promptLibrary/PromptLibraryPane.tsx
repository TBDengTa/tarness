import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import { Icon } from '../../icons'
import { AttributionDialog } from './AttributionDialog'
import { PromptCard } from './PromptCard'
import { PromptDetailDrawer } from './PromptDetailDrawer'
import {
  PROMPT_ENTRIES,
  PROMPT_LIBRARY_META,
  PROMPT_LIBRARY_SOURCES,
  loadPromptContent,
} from './data'
import {
  PAGE_SIZE,
  categoryIcon,
  copyText,
  filterPrompts,
  pageNumbers,
  paginate,
} from './logic'
import { usePromptLibraryStorage } from './storage'
import type { PromptEntry, QuickFilter } from './types'
import './promptLibrary.css'

export interface PromptLibraryPaneProps {
  readonly onInsert?: ((text: string) => void) | undefined
  readonly visible?: boolean | undefined
}

export function PromptLibraryPane({ onInsert, visible = true }: PromptLibraryPaneProps) {
  const { resolvedLanguage } = useI18n()
  const zh = resolvedLanguage === 'zh'
  const storage = usePromptLibraryStorage()
  const { favoriteIds, favoriteSet, recentIds, toggleFavorite, markRecent, clearRecent } = storage

  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [source, setSource] = useState('all')
  const [quick, setQuick] = useState<QuickFilter>('all')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<PromptEntry>()
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [attributionOpen, setAttributionOpen] = useState(false)
  const [flash, setFlash] = useState('')
  const [busy, setBusy] = useState<{ readonly id: string; readonly action: 'copy' | 'insert' }>()
  const loadToken = useRef(0)
  const flashTimer = useRef<number | undefined>(undefined)
  const gridRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    return () => {
      if (flashTimer.current !== undefined) window.clearTimeout(flashTimer.current)
      loadToken.current++
    }
  }, [])

  const showFlash = useCallback((message: string) => {
    if (flashTimer.current !== undefined) window.clearTimeout(flashTimer.current)
    setFlash(message)
    flashTimer.current = window.setTimeout(() => setFlash(''), 2400)
  }, [])

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of PROMPT_ENTRIES) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1)
    return counts
  }, [])

  const filtered = useMemo(
    () =>
      filterPrompts(PROMPT_ENTRIES, {
        query,
        category,
        source,
        quick,
        favorites: favoriteSet,
        recentIds,
      }),
    [query, category, source, quick, favoriteSet, recentIds],
  )

  const pageData = useMemo(() => paginate(filtered, page, PAGE_SIZE), [filtered, page])

  useEffect(() => {
    if (page !== pageData.page) setPage(pageData.page)
  }, [page, pageData.page])

  const hasActiveFilters = query.trim().length > 0 || category !== 'all' || source !== 'all' || quick !== 'all'

  const resetFilters = useCallback(() => {
    setQuery('')
    setCategory('all')
    setSource('all')
    setQuick('all')
    setPage(1)
  }, [])

  const goToPage = useCallback((next: number) => {
    const target = Math.min(Math.max(1, next), pageData.pageCount)
    setPage(target)
    window.requestAnimationFrame(() => {
      gridRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    })
  }, [pageData.pageCount])

  const loadDetail = useCallback(async (entry: PromptEntry) => {
    const token = ++loadToken.current
    setContent('')
    setError('')
    setLoading(true)
    try {
      const text = await loadPromptContent(entry)
      if (token !== loadToken.current) return
      setContent(text)
      setLoading(false)
    } catch (cause) {
      if (token !== loadToken.current) return
      setError(cause instanceof Error ? cause.message : String(cause))
      setLoading(false)
    }
  }, [])

  const openDetail = useCallback((entry: PromptEntry) => {
    setSelected(entry)
    markRecent(entry.id)
    void loadDetail(entry)
  }, [loadDetail, markRecent])

  const retryDetail = useCallback(() => {
    if (selected) void loadDetail(selected)
  }, [loadDetail, selected])

  const closeDetail = useCallback(() => {
    loadToken.current++
    setSelected(undefined)
    setContent('')
    setError('')
    setLoading(false)
  }, [])

  const handleCopyText = useCallback(async (text: string) => {
    const ok = await copyText(text)
    showFlash(ok ? (zh ? '已复制提示词' : 'Prompt copied') : zh ? '复制失败，请手动复制' : 'Copy failed')
    return ok
  }, [showFlash, zh])

  const handleCardCopy = useCallback(async (entry: PromptEntry) => {
    if (busy) return
    setBusy({ id: entry.id, action: 'copy' })
    try {
      const text = await loadPromptContent(entry)
      const ok = await copyText(text)
      if (ok) {
        markRecent(entry.id)
        showFlash(zh ? `已复制「${entry.title.length > 16 ? `${entry.title.slice(0, 16)}…` : entry.title}」` : 'Prompt copied')
      } else {
        showFlash(zh ? '复制失败，请打开详情手动复制' : 'Copy failed')
      }
    } catch {
      showFlash(zh ? '加载提示词失败，请打开详情重试' : 'Failed to load prompt')
    } finally {
      setBusy(undefined)
    }
  }, [busy, markRecent, showFlash, zh])

  const handleCardInsert = useCallback(async (entry: PromptEntry) => {
    if (busy) return
    if (!onInsert) {
      showFlash(zh ? '当前环境不支持插入，可打开详情复制' : 'Inserting is unavailable; copy instead')
      return
    }
    setBusy({ id: entry.id, action: 'insert' })
    try {
      const text = await loadPromptContent(entry)
      onInsert(text)
      markRecent(entry.id)
      showFlash(zh ? '已插入主对话' : 'Inserted into chat')
    } catch {
      showFlash(zh ? '加载提示词失败，请打开详情重试' : 'Failed to load prompt')
    } finally {
      setBusy(undefined)
    }
  }, [busy, markRecent, onInsert, showFlash, zh])

  const handleDrawerInsert = useCallback((text: string, entry: PromptEntry) => {
    if (!onInsert) return
    onInsert(text)
    markRecent(entry.id)
    closeDetail()
    showFlash(zh ? '已插入主对话' : 'Inserted into chat')
  }, [closeDetail, markRecent, onInsert, showFlash, zh])

  const handleQuickChange = useCallback((next: QuickFilter) => {
    setQuick(next)
    setPage(1)
  }, [])

  const emptyState = useMemo(() => {
    if (quick === 'favorite' && favoriteIds.length === 0) {
      return {
        title: zh ? '还没有收藏提示词' : 'No favorites yet',
        body: zh ? '点击卡片右上角的星标，把常用提示词收进收藏。' : 'Star a prompt card to keep it here.',
      }
    }
    if (quick === 'recent' && recentIds.length === 0) {
      return {
        title: zh ? '还没有最近使用记录' : 'No recent prompts yet',
        body: zh ? '打开、复制或插入任意提示词后，会自动出现在这里。' : 'Opened, copied or inserted prompts show up here.',
      }
    }
    return {
      title: zh ? '没有找到匹配的提示词' : 'No matching prompts',
      body: zh ? '试试更换关键词，或清除分类、来源与收藏筛选。' : 'Try another keyword or clear the active filters.',
    }
  }, [favoriteIds.length, quick, recentIds.length, zh])

  const totalPages = pageData.pageCount

  if (!visible) return null

  return (
    <div className="pl-root">
      <section className="pl-hero">
        <div className="pl-hero-orb" aria-hidden="true" />
        <div className="pl-hero-main">
          <span className="pl-hero-icon" aria-hidden="true">
            <Icon name="sparkles" />
          </span>
          <div className="pl-hero-copy">
            <h3>{zh ? '提示词库' : 'Prompt Library'}</h3>
            <p>
              {zh
                ? '精选设计、动效、编程与效率提示词，离线可用，一键复制或插入主对话。'
                : 'Curated design, motion, coding and productivity prompts — offline, copy or insert into chat.'}
            </p>
            <div className="pl-hero-stats">
              <span className="pl-stat-chip">
                <Icon name="book" extra="sm" />
                {zh ? `${PROMPT_LIBRARY_META.total} 条提示词` : `${PROMPT_LIBRARY_META.total} prompts`}
              </span>
              <span className="pl-stat-chip">
                <Icon name="layers" extra="sm" />
                {zh ? `${PROMPT_LIBRARY_SOURCES.length} 个开源来源` : `${PROMPT_LIBRARY_SOURCES.length} open sources`}
              </span>
              <span className="pl-stat-chip">
                <Icon name="zap" extra="sm" />
                {zh ? '离线可用' : 'Offline ready'}
              </span>
            </div>
          </div>
        </div>
        <button type="button" className="btn outline pl-attribution-btn" onClick={() => setAttributionOpen(true)}>
          <Icon name="shield" extra="sm" />
          {zh ? '来源与许可' : 'Sources & licenses'}
        </button>
      </section>

      <div className="pl-toolbar">
        <label className="pl-search">
          <Icon name="search" extra="sm" />
          <input
            type="search"
            value={query}
            aria-label={zh ? '搜索提示词库' : 'Search prompt library'}
            placeholder={zh ? '搜索标题、场景、标签或来源…' : 'Search title, scenario, tag or source…'}
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(1)
            }}
          />
          {query && (
            <button
              type="button"
              className="pl-search-clear"
              aria-label={zh ? '清空搜索' : 'Clear search'}
              onClick={() => {
                setQuery('')
                setPage(1)
              }}
            >
              <Icon name="x" extra="sm" />
            </button>
          )}
        </label>

        <label className="pl-select">
          <Icon name="filter" extra="sm" />
          <span className="sr-only">{zh ? '按来源筛选' : 'Filter by source'}</span>
          <select
            value={source}
            aria-label={zh ? '按来源筛选' : 'Filter by source'}
            onChange={(event) => {
              setSource(event.target.value)
              setPage(1)
            }}
          >
            <option value="all">{zh ? `全部来源（${PROMPT_ENTRIES.length}）` : `All sources (${PROMPT_ENTRIES.length})`}</option>
            {PROMPT_LIBRARY_SOURCES.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}（{item.count}）
              </option>
            ))}
          </select>
          <Icon name="chevron-d" extra="sm" />
        </label>

        <div className="pl-quick-tabs" role="group" aria-label={zh ? '快速筛选' : 'Quick filters'}>
          <button type="button" aria-pressed={quick === 'all'} onClick={() => handleQuickChange('all')}>
            <Icon name="layers" extra="sm" />
            {zh ? '全部' : 'All'}
          </button>
          <button type="button" aria-pressed={quick === 'favorite'} onClick={() => handleQuickChange('favorite')}>
            <Icon name="star" extra="sm" />
            {zh ? '我的收藏' : 'Favorites'}
            <span>{favoriteIds.length}</span>
          </button>
          <button type="button" aria-pressed={quick === 'recent'} onClick={() => handleQuickChange('recent')}>
            <Icon name="clock" extra="sm" />
            {zh ? '最近使用' : 'Recent'}
            <span>{recentIds.length}</span>
          </button>
        </div>
      </div>

      <div className="pl-category-rail" role="group" aria-label={zh ? '提示词分类' : 'Prompt categories'}>
        <button
          type="button"
          className={category === 'all' ? 'active' : ''}
          aria-pressed={category === 'all'}
          onClick={() => {
            setCategory('all')
            setPage(1)
          }}
        >
          <Icon name="sparkles" extra="sm" />
          {zh ? '全部分类' : 'All categories'}
          <span>{PROMPT_ENTRIES.length}</span>
        </button>
        {PROMPT_LIBRARY_META.categories.map(name => (
          <button
            key={name}
            type="button"
            className={category === name ? 'active' : ''}
            aria-pressed={category === name}
            onClick={() => {
              setCategory(name)
              setPage(1)
            }}
          >
            <Icon name={categoryIcon(name)} extra="sm" />
            {name}
            <span>{categoryCounts.get(name) ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="pl-results-bar">
        <span className="pl-results-count">
          {zh
            ? `共 ${filtered.length} 条${filtered.length > 0 ? ` · 显示第 ${pageData.start}–${pageData.end} 条` : ''}`
            : `${filtered.length} prompts${filtered.length > 0 ? ` · showing ${pageData.start}–${pageData.end}` : ''}`}
        </span>
        <span className="spacer" />
        {hasActiveFilters && (
          <button type="button" className="pl-link-btn" onClick={resetFilters}>
            <Icon name="x" extra="sm" />
            {zh ? '清除筛选' : 'Clear filters'}
          </button>
        )}
        {quick === 'recent' && recentIds.length > 0 && (
          <button type="button" className="pl-link-btn" onClick={clearRecent}>
            <Icon name="trash" extra="sm" />
            {zh ? '清空最近使用' : 'Clear recent'}
          </button>
        )}
      </div>

      <div ref={gridRef} className="pl-grid-wrap">
        {pageData.items.length > 0 ? (
          <div className="pl-grid">
            {pageData.items.map(entry => (
              <PromptCard
                key={entry.id}
                entry={entry}
                zh={zh}
                favorite={favoriteSet.has(entry.id)}
                busy={busy?.id === entry.id ? busy.action : undefined}
                onOpen={openDetail}
                onToggleFavorite={toggleFavorite}
                onCopy={item => void handleCardCopy(item)}
                onInsert={item => void handleCardInsert(item)}
              />
            ))}
          </div>
        ) : (
          <div className="pl-empty">
            <span className="pl-empty-icon" aria-hidden="true">
              <Icon name="search" />
            </span>
            <strong>{emptyState.title}</strong>
            <p>{emptyState.body}</p>
            {hasActiveFilters && (
              <button type="button" className="btn outline" onClick={resetFilters}>
                <Icon name="refresh" extra="sm" />
                {zh ? '清除筛选，查看全部提示词' : 'Clear filters and show all'}
              </button>
            )}
          </div>
        )}
      </div>

      {totalPages > 1 && (
        <nav className="pl-pagination" aria-label={zh ? '提示词分页' : 'Prompt pagination'}>
          <button
            type="button"
            className="pl-page-btn"
            disabled={pageData.page <= 1}
            aria-label={zh ? '上一页' : 'Previous page'}
            onClick={() => goToPage(pageData.page - 1)}
          >
            <Icon name="chevron-l" extra="sm" />
            <span>{zh ? '上一页' : 'Prev'}</span>
          </button>
          <div className="pl-page-numbers">
            {pageNumbers(pageData.page, totalPages).map((value, index) =>
              value === 'ellipsis' ? (
                <span key={`e-${index}`} className="pl-page-ellipsis" aria-hidden="true">…</span>
              ) : (
                <button
                  key={value}
                  type="button"
                  className={`pl-page-btn pl-page-number${value === pageData.page ? ' active' : ''}`}
                  aria-label={zh ? `第 ${value} 页` : `Page ${value}`}
                  aria-current={value === pageData.page ? 'page' : undefined}
                  onClick={() => goToPage(value)}
                >
                  {value}
                </button>
              ),
            )}
          </div>
          <button
            type="button"
            className="pl-page-btn"
            disabled={pageData.page >= totalPages}
            aria-label={zh ? '下一页' : 'Next page'}
            onClick={() => goToPage(pageData.page + 1)}
          >
            <span>{zh ? '下一页' : 'Next'}</span>
            <Icon name="chevron-r" extra="sm" />
          </button>
          <span className="pl-page-info">
            {zh ? `第 ${pageData.page} / ${totalPages} 页` : `Page ${pageData.page} of ${totalPages}`}
          </span>
        </nav>
      )}

      <PromptDetailDrawer
        entry={selected}
        content={content}
        loading={loading}
        error={error}
        zh={zh}
        favorite={selected ? favoriteSet.has(selected.id) : false}
        canInsert={!!onInsert}
        onClose={closeDetail}
        onRetry={retryDetail}
        onToggleFavorite={toggleFavorite}
        onCopy={text => void handleCopyText(text)}
        onInsert={handleDrawerInsert}
      />

      <AttributionDialog open={attributionOpen} zh={zh} onClose={() => setAttributionOpen(false)} />

      {flash && (
        <div className="pl-toast" role="status" aria-live="polite">
          <Icon name="check" extra="sm" />
          {flash}
        </div>
      )}
    </div>
  )
}
