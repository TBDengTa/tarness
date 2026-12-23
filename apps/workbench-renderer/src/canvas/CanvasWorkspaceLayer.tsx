import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { WindowFrame } from '../dock/WindowFrame'
import { WindowPinButton } from '../dock/DockMenus'
import { WindowSnapButton } from '../dock/SnapLayout'
import { WorkbenchWindows } from '../dock/windows'
import { snapCells, WindowSnapTracker, type WindowSnapTarget } from '../dock/snap'
import { beginPointerDrag } from '../dock/pointerDrag'
import { previewWindowLayout } from '../dock/windowProjection'
import { Icon } from '../icons'
import { canvasWindowState, type CanvasPin } from '../workbench/canvasWindowState'
import InfiniteCanvasPage from './InfiniteCanvasPage'

type Props = {
  manager?: WorkbenchWindows
  snapLayer?: HTMLElement | null
  workspace: string | undefined
  session: string | undefined
  page: string | undefined
  locked?: boolean
}

// Mount once per OMP workspace, independently of which conversation owns the toolbar.
export function CanvasWorkspaceLayer(props: Props) {
  const snapshot = useSyncExternalStore(canvasWindowState.subscribe, canvasWindowState.getSnapshot)
  const [fallback] = useState(() => new WorkbenchWindows())
  const manager = props.manager ?? fallback
  return <>
    {snapshot.placement === 'floating' && snapshot.pin && props.page !== 'canvas' &&
      <CanvasFrame {...props} manager={manager} id="canvas:main" pin={snapshot.pin} slot={0} />}
    {snapshot.windows.map(entry => entry.pin &&
      <CanvasFrame key={entry.id} {...props} manager={manager} id={entry.id} pin={entry.pin} slot={entry.slot + 1} />)}
  </>
}

function CanvasFrame({ id, slot, pin, workspace, session, page, manager, snapLayer, locked = false }:
  Props & { id: string; slot: number; pin: CanvasPin; manager: WorkbenchWindows }) {
  const zh = useI18n().resolvedLanguage === 'zh'
  const primary = id === 'canvas:main'
  const mode = pin.mode === 'app' ? 'application' : pin.mode
  const layout = useSyncExternalStore(manager.subscribe, manager.getSnapshot)
  const record = manager.get(id)
  const cell = manager.cell(id)
  // A shared split can contain conversations from several projects. Focus only
  // selects the MCP session. Keep the tab available while the tile is minimized.
  const inSplit = cell !== undefined || !!(record?.minimized && record.restoreSnap)
  const shown = pin.mode === 'workspace'
    ? workspace === pin.project || (!page && inSplit)
    : pin.mode === 'app' || !page
  const [link, setLink] = useState<{ session: string; connected: boolean; title: string }>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const api = globalThis.ompStudioCanvas
    if (!session || !api?.targets) return
    let live = true
    const refresh = () => void api.targets!(session).then(result => {
      if (!live) return
      const row = result?.rows.find(item => item.id === id)
      setLink(row ? { session, title: row.title, connected: result.selected === id } : undefined)
    }).catch(() => { if (live) setLink(undefined) })
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => { live = false; clearInterval(timer) }
  }, [session, id])
  const linked = session && link?.session === session && link.connected

  const title = link?.title ?? (zh ? '无限画布' : 'Infinite Canvas')
  useLayoutEffect(() => {
    const area = manager.geometry.workbench
    const offset = 24 * (slot % 5)
    manager.register({
      id, title, content: { kind: 'canvas', documentId: id, shown },
      placement: 'float', pin: mode, maximized: false, minimized: false,
      rect: { x: 65 + offset, y: 60 + offset, width: Math.min(940, area.width * .6), height: Math.min(740, area.height * .7) },
      minimum: { width: 360, height: 240 }
    })
    return () => manager.remove(id)
  }, [manager, id])
  useLayoutEffect(() => {
    manager.patch(id, { title, pin: mode, content: { kind: 'canvas', documentId: id, shown } })
  }, [manager, id, title, mode, shown])

  if (!record) return null
  const area = manager.geometry.workbench
  const mini = record.minimized
  const max = record.maximized && !mini
  const snapped = cell !== undefined && layout.snap && !max && !mini && !page
  const width = Math.min(area.width, mini ? 320 : max ? area.width : Math.max(360, record.rect.width))
  const height = Math.min(area.height, mini ? 36 : max ? area.height : Math.max(240, record.rect.height))
  const clamp = (n: number, limit: number) => Math.max(0, Math.min(limit, n))
  const rect = snapped ? snapCells(layout.snap!.template, layout.snap!.tree, manager.size())[cell!]! : {
    x: clamp(record.rect.x, area.width - width), y: clamp(record.rect.y, area.height - height), width, height
  }
  const maximize = () => mini ? manager.activate(id) : manager.maximize(id)
  const frame = <WindowFrame title={title} icon="canvas" tint="orange" windowId={id}
    rect={rect} bounds={snapped ? { ...manager.size(), x: 0, y: 0 } : area}
    minWidth={360} minHeight={240} visible={shown} maximized={max} locked={locked}
    resizable={!snapped && !mini} onRectChange={next => manager.patch(id, { rect: next })}
    frameProps={{ className: 'dock-conversation-window canvas-app-float' + (snapped ? ' is-snapped' : ''),
      style: { display: shown ? 'flex' : 'none', position: snapped ? 'absolute' : 'fixed' } }}
    titleExtra={mode !== 'none' ? <span className="dock-pin-status"><Icon name="pin" extra="sm" /></span> : null}
    onTitleDrag={event => {
      if (locked || event.button !== 0 || (event.target as Element).closest('button,select,input')) return
      const element = event.currentTarget.parentElement!
      const start = element.getBoundingClientRect()
      const grab = { x: event.clientX - start.x, y: event.clientY - start.y }
      const tracker = new WindowSnapTracker()
      let target: WindowSnapTarget | null = null
      let next = record.rect
      let undo = () => {}
      const previous = element.style.cssText
      const restore = () => { undo(); element.style.cssText = previous }
      beginPointerDrag(event, {
        onMove(point, suspended) {
          undo()
          const box = manager.geometry.canvas
          target = suspended ? null : tracker.hit(point.x, point.y, box, layout.snap, !!manager.mainConversation(id))
          next = { ...record.rect, x: clamp(point.x - area.x - Math.min(grab.x, width - 20), area.width - width),
            y: clamp(point.y - area.y - grab.y, area.height - height) }
          let preview = { ...next, x: next.x + area.x, y: next.y + area.y, width, height }
          if (target && 'template' in target) {
            const projected = manager.project(id, target)
            undo = previewWindowLayout(manager, projected, id, document)
            const tile = snapCells(target.template, projected.snap!.tree, manager.size(projected.snap))[target.cell]!
            preview = { ...tile, x: box.x + tile.x, y: box.y + tile.y }
          } else if (target) preview = area
          Object.assign(element.style, { position: 'fixed', left: preview.x+'px', top: preview.y+'px',
            width: preview.width+'px', height: preview.height+'px', opacity: '.75' })
        },
        onCancel: restore,
        onDrop() {
          restore()
          if (target && 'template' in target) manager.snap(id, target)
          else if (target) manager.maximize(id)
          else manager.float(id, next)
          manager.activate(id)
          window.dispatchEvent(new Event('resize'))
        }
      })
    }}
    onControl={action => action === 'maximize' || mini ? maximize() : manager.minimize(id)}
    onClose={() => primary ? canvasWindowState.close() : canvasWindowState.closeWindow(id)}
    maximizeButton={<WindowSnapButton manager={manager} window={record} locked={locked} onMaximize={maximize} />}
    controls={<>
      {session && link?.session === session && !page &&
        <button type="button" className="dock-icon-button" aria-pressed={!!linked}
          aria-label={zh ? (linked ? '断开 MCP' : '连接 MCP') : (linked ? 'Disconnect' : 'Connect')}
          data-tip={zh ? (linked ? '断开当前对话的画布 MCP' : '连接当前对话的画布 MCP') : 'Canvas MCP'}
          style={{ color: failed ? 'var(--red)' : linked ? 'var(--accent)' : 'var(--text-2)' }}
          onClick={() => {
            void globalThis.ompStudioCanvas?.targets?.(session, linked ? '' : id).then(result => {
              setFailed(false)
              setLink({ ...link, connected: result.selected === id })
            }).catch(() => setFailed(true))
          }}><Icon name="plug" extra="sm" /></button>}
      <WindowPinButton mode={mode} workspaceAvailable={!!workspace} onChange={value => {
        if (value === 'window' || value === 'topmost') {
          if (primary) { canvasWindowState.pinNative(); canvasWindowState.setTopmost(value === 'topmost') }
          else canvasWindowState.setWindowTopmost(id, value === 'topmost')
        } else canvasWindowState.float(id, value === 'application' ? 'app' : value, workspace)
      }} />
    </>}>
    <div className="canvas-native-stage" style={{ display: mini ? 'none' : 'flex', margin: '0 4px 4px' }}>
      <InfiniteCanvasPage commandTarget={primary ? undefined : id} />
    </div>
  </WindowFrame>
  return snapped ? snapLayer ? createPortal(frame, snapLayer) : null : createPortal(frame, document.body)
}
