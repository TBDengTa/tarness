import { useEffect, useId, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../../icons'
import type { PromptEntry } from './types'
import { categoryIcon, extractVariables, formatWordCount, languageLabel, renderPrompt } from './logic'

export interface PromptDetailDrawerProps {
  readonly entry: PromptEntry | undefined
  readonly content: string
  readonly loading: boolean
  readonly error: string
  readonly zh: boolean
  readonly favorite: boolean
  readonly canInsert: boolean
  readonly onClose: () => void
  readonly onRetry: () => void
  readonly onToggleFavorite: (id: string) => void
  readonly onCopy: (text: string) => void
  readonly onInsert: (text: string, entry: PromptEntry) => void
}

function openLink(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function PromptDetailDrawer({
  entry,
  content,
  loading,
  error,
  zh,
  favorite,
  canInsert,
  onClose,
  onRetry,
  onToggleFavorite,
  onCopy,
  onInsert,
}: PromptDetailDrawerProps) {
  const titleId = useId()
  const [values, setValues] = useState<Record<string, string>>({})

  useEffect(() => {
    setValues({})
  }, [entry?.id])

  useEffect(() => {
    if (!entry) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [entry, onClose])

  const variables = useMemo(() => extractVariables(content), [content])
  const filledCount = variables.filter(token => values[token]?.trim()).length
  const rendered = useMemo(() => renderPrompt(content, values), [content, values])

  if (!entry) return null

  const sourceButton = zh ? '查看来源' : 'View source'
  const closeLabel = zh ? '关闭详情' : 'Close details'

  return createPortal(
    <div
      className="pl-drawer-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <aside
        className="pl-drawer"
        data-source={entry.source}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="pl-drawer-head">
          <div className="pl-drawer-topline">
            <span className="pl-source-badge">
              <span className="pl-source-dot" aria-hidden="true" />
              {entry.sourceName}
            </span>
            <span className="pl-category-pill">
              <Icon name={categoryIcon(entry.category)} extra="sm" />
              {entry.category}
            </span>
            <span className="spacer" />
            <button
              type="button"
              className={`pl-icon-btn pl-fav-btn${favorite ? ' active' : ''}`}
              aria-label={favorite ? (zh ? '取消收藏' : 'Remove from favorites') : zh ? '收藏' : 'Add to favorites'}
              aria-pressed={favorite}
              title={favorite ? (zh ? '取消收藏' : 'Remove from favorites') : zh ? '收藏' : 'Add to favorites'}
              onClick={() => onToggleFavorite(entry.id)}
            >
              <Icon name="star" extra="sm" />
            </button>
            <button type="button" className="pl-icon-btn" aria-label={closeLabel} title={closeLabel} onClick={onClose}>
              <Icon name="x" extra="sm" />
            </button>
          </div>
          <h2 id={titleId} className="pl-drawer-title">{entry.title}</h2>
          <p className="pl-drawer-summary">{entry.summary}</p>
          <div className="pl-drawer-meta">
            <span><b>{zh ? '作者' : 'Author'}</b>{entry.author}</span>
            <span><b>{zh ? '许可' : 'License'}</b>{entry.license}</span>
            <span><b>{zh ? '语言' : 'Language'}</b>{languageLabel(entry.language)}</span>
            <span><b>{zh ? '字数' : 'Length'}</b>{formatWordCount(entry.words)}</span>
            <button
              type="button"
              className="pl-link-btn"
              onClick={() => openLink(entry.sourceUrl)}
              title={entry.sourceUrl}
            >
              <Icon name="external" extra="sm" />
              {sourceButton}
            </button>
          </div>
        </header>

        <div className="pl-drawer-body">
          {loading ? (
            <div className="pl-drawer-state" role="status">
              <span className="pl-spinner" aria-hidden="true" />
              <span>{zh ? '正在加载提示词正文…' : 'Loading prompt…'}</span>
            </div>
          ) : error ? (
            <div className="pl-drawer-state pl-drawer-error" role="alert">
              <Icon name="alert-c" />
              <strong>{zh ? '提示词正文加载失败' : 'Could not load prompt'}</strong>
              <p>{error}</p>
              <button type="button" className="btn outline" onClick={onRetry}>
                <Icon name="refresh" extra="sm" />
                {zh ? '重试' : 'Retry'}
              </button>
            </div>
          ) : (
            <>
              {variables.length > 0 && (
                <section className="pl-vars">
                  <div className="pl-section-label">
                    <Icon name="sliders" extra="sm" />
                    <strong>{zh ? '填写变量（可选）' : 'Fill variables (optional)'}</strong>
                    <span>{zh ? `${filledCount} / ${variables.length} 已填写` : `${filledCount} / ${variables.length} filled`}</span>
                  </div>
                  <div className="pl-vars-grid">
                    {variables.map((token) => {
                      const label = token.replace(/^\{\{\s*|\s*\}\}$/g, '').replace(/^\[|\]$/g, '').trim()
                      return (
                        <label key={token} className="pl-var-field">
                          <span>{label || token}</span>
                          <input
                            type="text"
                            value={values[token] ?? ''}
                            placeholder={zh ? `填写${label || '变量'}` : `Value for ${label || 'variable'}`}
                            onChange={(event) => {
                              const next = event.target.value
                              setValues(current => ({ ...current, [token]: next }))
                            }}
                          />
                        </label>
                      )
                    })}
                  </div>
                  <p className="pl-vars-hint">
                    {zh ? '填写后下方预览与复制内容会同步更新；留空则保留占位符。' : 'The preview and copied text update live; empty fields keep their placeholder.'}
                  </p>
                </section>
              )}

              <section className="pl-prompt-section">
                <div className="pl-section-label">
                  <Icon name="doc" extra="sm" />
                  <strong>{zh ? '提示词正文' : 'Prompt'}</strong>
                  <span>
                    {variables.length > 0
                      ? zh ? `${filledCount === variables.length ? '全部变量已填写' : `已填写 ${filledCount} / ${variables.length} 个变量`}` : `${filledCount === variables.length ? 'All variables filled' : `${filledCount} / ${variables.length} filled`}`
                      : zh ? '官方原文' : 'Original text'}
                  </span>
                </div>
                <pre className="pl-prompt-text" data-testid="prompt-detail-content">{rendered}</pre>
              </section>
            </>
          )}
        </div>

        <footer className="pl-drawer-foot">
          <div className="pl-drawer-foot-meta">
            <span className="pl-lang-badge">{languageLabel(entry.language)}</span>
            {entry.tags.slice(0, 2).map(tag => (
              <span key={tag} className="pl-tag">{tag}</span>
            ))}
          </div>
          <span className="spacer" />
          <button
            type="button"
            className="btn outline"
            disabled={loading || !!error}
            onClick={() => onCopy(rendered)}
          >
            <Icon name="copy" extra="sm" />
            {zh ? '复制提示词' : 'Copy'}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={loading || !!error || !canInsert}
            title={!canInsert ? (zh ? '当前环境不支持插入主对话' : 'Inserting is unavailable here') : undefined}
            onClick={() => onInsert(rendered, entry)}
          >
            <Icon name="send" extra="sm" />
            {zh ? '插入主对话' : 'Insert into chat'}
          </button>
        </footer>
      </aside>
    </div>,
    document.body,
  )
}
