import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CanvasProjectSummary, CanvasWindowOpenMode } from '../../../workbench/src/canvas-service-shared'
import { Icon } from '../icons'
import { MenuItem } from '../menus'
import { useI18n } from '../i18n'

export function CanvasProjectMenu({ onPick, newWindow }: {
  onPick: (mode: CanvasWindowOpenMode) => void
  newWindow?: boolean
}) {
  const zh = useI18n().resolvedLanguage === 'zh'
  const label = newWindow ? (zh ? '在新窗口中打开已有画布' : 'Open canvas in new window') : (zh ? '选择已有画布' : 'Open existing canvas')
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState<DOMRect>()
  const [rows, setRows] = useState<readonly CanvasProjectSummary[] | null>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const keyboard = useRef(false)
  const stay = () => clearTimeout(timer.current)
  const leave = () => { stay(); timer.current = setTimeout(() => setAnchor(undefined), 180) }
  const open = (focus: boolean) => {
    stay()
    keyboard.current = focus
    if (!anchor) {
      setRows(undefined)
      setAnchor(button.current?.getBoundingClientRect())
    }
  }
  useEffect(() => () => stay(), [])
  useEffect(() => {
    if (!anchor) return
    let active = true
    const api = globalThis.ompStudioCanvas
    if (api?.listProjects) {
      void api.listProjects().then(items => { if (active) setRows(items) })
        .catch(() => { if (active) setRows(null) })
    } else setRows(null)
    return () => { active = false }
  }, [anchor])
  useEffect(() => {
    if (anchor && keyboard.current && rows !== undefined) menu.current?.querySelector('button')?.focus()
  }, [anchor, rows])
  const doc = button.current?.ownerDocument
  const view = doc?.defaultView
  const width = Math.min(292, (view?.innerWidth ?? 320) - 16)
  return <div onMouseEnter={() => open(false)} onMouseLeave={leave}>
    <button ref={button} type="button" role="menuitem" className="menu-item" aria-haspopup="menu" aria-expanded={!!anchor}
      onClick={event => { event.stopPropagation(); open(event.detail === 0) }}
      onKeyDown={event => {
        if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); open(true) }
      }}>
      <Icon name="folder-open" extra="sm" /><span>{label}</span><span className="hint"><Icon name="chevron-r" extra="sm" /></span>
    </button>
    {anchor && doc && view && createPortal(<div ref={menu} className="menu title-menu-popover" role="menu" aria-label={label}
      onMouseEnter={stay} onMouseLeave={leave} onMouseDown={e => e.stopPropagation()}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft' || event.key === 'Escape') {
          event.stopPropagation(); setAnchor(undefined); button.current?.focus()
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault(); event.stopPropagation()
          const items = Array.from(event.currentTarget.querySelectorAll('button'))
          items[(items.indexOf(doc.activeElement as HTMLButtonElement) + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus()
        }
      }}
      style={{ position: 'fixed', zIndex: 10000, width, maxHeight: 'min(360px, 90vh)', overflowY: 'auto',
        top: Math.max(8, Math.min(anchor.top - 6, view.innerHeight - 370)),
        left: anchor.right + 10 + width < view.innerWidth ? anchor.right + 8 : Math.max(8, anchor.left - width - 8) }}>
      <div className="menu-label">{zh ? '画布项目' : 'Canvas projects'}</div>
      {rows === undefined ? <div className="menu-label">{zh ? '正在加载…' : 'Loading…'}</div>
        : rows === null ? <div className="menu-label">{zh ? '项目列表加载失败' : 'Could not load projects'}</div>
        : !rows.length ? <div className="menu-label">{zh ? '暂无画布' : 'No canvases yet'}</div>
        : rows.map(item => <MenuItem key={item.id} icon="canvas" title={item.title}
          hint={item.nodeCount + (zh ? ' 个节点' : ' nodes')} onClick={() => onPick(`project:${item.id}`)}>
          <span style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{item.title}</span>
        </MenuItem>)}
      <div className="menu-sep" />
      <MenuItem icon="folder-open" onClick={() => onPick('choose')}>{zh ? '打开画布库' : 'Open canvas library'}</MenuItem>
    </div>, doc.body)}
  </div>
}
