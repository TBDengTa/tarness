import { useEffect, useId } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from '../../icons'
import { PROMPT_LIBRARY_META, PROMPT_LIBRARY_SOURCES } from './data'

const SOURCE_ICONS: Readonly<Record<string, IconName>> = {
  stylekit: 'palette',
  motionsites: 'layers',
  screenbench: 'phone',
  yao: 'book',
  aishort: 'file',
  prompts: 'message',
}

function openLink(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function AttributionDialog({
  open,
  zh,
  onClose,
}: {
  readonly open: boolean
  readonly zh: boolean
  readonly onClose: () => void
}) {
  const titleId = useId()

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="pl-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="pl-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="pl-modal-head">
          <div>
            <span className="pl-modal-kicker">{zh ? '数据来源' : 'Sources'}</span>
            <h2 id={titleId}>{zh ? '来源与许可说明' : 'Sources and licenses'}</h2>
            <p>
              {zh
                ? `提示词库内置 ${PROMPT_LIBRARY_META.total} 条离线内容，均来自公开免费且许可清晰的开源项目。`
                : `${PROMPT_LIBRARY_META.total} offline prompts from open, freely licensed projects.`}
            </p>
          </div>
          <button
            type="button"
            className="pl-icon-btn"
            aria-label={zh ? '关闭来源说明' : 'Close sources'}
            title={zh ? '关闭' : 'Close'}
            onClick={onClose}
          >
            <Icon name="x" extra="sm" />
          </button>
        </header>

        <div className="pl-modal-body">
          <div className="pl-source-list">
            {PROMPT_LIBRARY_SOURCES.map(source => (
              <article key={source.id} className="pl-source-row" data-source={source.id}>
                <span className="pl-source-icon" aria-hidden="true">
                  <Icon name={SOURCE_ICONS[source.id] ?? 'sparkles'} />
                </span>
                <div className="pl-source-info">
                  <div className="pl-source-heading">
                    <strong>{source.name}</strong>
                    <span className="pl-source-count">{source.count} {zh ? '条' : 'prompts'}</span>
                    <span className="pl-source-license">{source.license}</span>
                  </div>
                  <p>{source.description}</p>
                  <div className="pl-source-links">
                    <span>{zh ? '作者' : 'Author'}：{source.author}</span>
                    <button type="button" className="pl-link-btn" onClick={() => openLink(source.homepage)}>
                      <Icon name="external" extra="sm" />
                      {zh ? '访问主页' : 'Homepage'}
                    </button>
                    <button type="button" className="pl-link-btn" onClick={() => openLink(source.licenseUrl)}>
                      <Icon name="shield" extra="sm" />
                      {zh ? '查看许可' : 'License'}
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
          <div className="pl-modal-note">
            <Icon name="info" extra="sm" />
            <p>
              {zh
                ? '仅收录许可明确且公开免费的条目：排除 MotionSites Premium 与 ScreenBench Pro 等付费内容；提示词原文版权归原作者所有，界面标注了作者、许可与来源链接。数据由 scripts/sync-prompt-library.mjs 生成并随应用离线打包。'
                : 'Only freely available, clearly licensed entries are bundled. Paid/premium items are excluded; original prompts remain attributed to their authors and licenses.'}
            </p>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  )
}
