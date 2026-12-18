import { Icon } from '../../icons'
import type { PromptEntry } from './types'
import { categoryIcon, formatWordCount } from './logic'

export interface PromptCardProps {
  readonly entry: PromptEntry
  readonly zh: boolean
  readonly favorite: boolean
  readonly busy?: 'copy' | 'insert' | undefined
  readonly onOpen: (entry: PromptEntry) => void
  readonly onToggleFavorite: (id: string) => void
  readonly onCopy: (entry: PromptEntry) => void
  readonly onInsert: (entry: PromptEntry) => void
}

export function PromptCard({
  entry,
  zh,
  favorite,
  busy,
  onOpen,
  onToggleFavorite,
  onCopy,
  onInsert,
}: PromptCardProps) {
  const copyLabel = zh ? '复制提示词' : 'Copy prompt'
  const insertLabel = zh ? '插入到主对话' : 'Insert into chat'
  const favoriteLabel = favorite
    ? zh ? '取消收藏' : 'Remove from favorites'
    : zh ? '收藏' : 'Add to favorites'
  const palette = entry.colors.filter(color => /^#[0-9a-f]{3,8}$/i.test(color)).slice(0, 5)

  return (
    <article
      className="pl-card"
      data-source={entry.source}
      data-category={entry.category}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return
        onOpen(entry)
      }}
    >
      <div className="pl-card-glow" aria-hidden="true" />
      <header className="pl-card-top">
        <span className="pl-card-icon" aria-hidden="true">
          <Icon name={categoryIcon(entry.category)} extra="sm" />
        </span>
        <span className="pl-source-badge">
          <span className="pl-source-dot" aria-hidden="true" />
          {entry.sourceName}
        </span>
        <span className="pl-category-pill">{entry.category}</span>
        <button
          type="button"
          className={`pl-icon-btn pl-fav-btn${favorite ? ' active' : ''}`}
          aria-label={favoriteLabel}
          aria-pressed={favorite}
          title={favoriteLabel}
          onClick={() => onToggleFavorite(entry.id)}
        >
          <Icon name="star" extra="sm" />
        </button>
      </header>

      <button type="button" className="pl-card-title" onClick={() => onOpen(entry)} title={entry.title}>
        {entry.title}
      </button>
      <p className="pl-card-summary">{entry.summary}</p>

      <div className="pl-card-visual" aria-hidden="true">
        {palette.length > 0 ? (
          <span className="pl-palette">
            {palette.map(color => (
              <span key={color} className="pl-swatch" style={{ background: color }} />
            ))}
          </span>
        ) : (
          <span className="pl-card-rule" />
        )}
      </div>

      <div className="pl-card-tags">
        {entry.tags.slice(0, 3).map(tag => (
          <span key={tag} className="pl-tag">{tag}</span>
        ))}
        {entry.hasVariables && (
          <span className="pl-tag pl-tag-vars">{zh ? '含变量' : 'Variables'}</span>
        )}
      </div>

      <footer className="pl-card-foot">
        <div className="pl-card-meta">
          <span className="pl-card-author" title={entry.author}>{entry.author}</span>
          <span className="pl-meta-dot" aria-hidden="true">·</span>
          <span className="pl-card-license">{entry.license}</span>
          <span className="pl-meta-dot" aria-hidden="true">·</span>
          <span className="pl-card-words">{formatWordCount(entry.words)}</span>
        </div>
        <div className="pl-card-actions">
          <button
            type="button"
            className="pl-icon-btn"
            aria-label={copyLabel}
            title={copyLabel}
            disabled={busy !== undefined}
            onClick={() => onCopy(entry)}
          >
            <Icon name={busy === 'copy' ? 'check' : 'copy'} extra="sm" />
          </button>
          <button
            type="button"
            className="pl-icon-btn pl-insert-btn"
            aria-label={insertLabel}
            title={insertLabel}
            disabled={busy !== undefined}
            onClick={() => onInsert(entry)}
          >
            <Icon name={busy === 'insert' ? 'check' : 'send'} extra="sm" />
          </button>
        </div>
      </footer>
    </article>
  )
}
