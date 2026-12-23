import { useEffect, useState } from 'react'
import { Select } from '../ui/Select'

export function CanvasLink({ session, zh }: { session: string; zh: boolean }) {
  const api = globalThis.ompStudioCanvas
  const [data, setData] = useState<{selected: string; rows: {id: string; title: string}[]}>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!api?.targets) return
    let active = true
    const refresh = () => void api.targets!(session).then(result => {
      if (active && result) { setData(result); setError(false) }
    }).catch(() => { if (active) setError(true) })
    refresh()
    const timer = setInterval(refresh, 2200)
    return () => { active = false; clearInterval(timer) }
  }, [api, session])
  if (!api?.targets || !data || (!data.rows.length && !data.selected)) return null
  return <Select aria-label={zh ? '连接画布 MCP' : 'Connect canvas MCP'}
    style={{ maxWidth: 148, height: 26, border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface)', color: data.selected ? 'var(--accent)' : 'var(--text-2)', fontSize: 12, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    onPointerDown={event => event.stopPropagation()} value={data.selected}
    onChange={event => { void api.targets!(session, event.target.value).then(result => { setData(result); setError(false) }).catch(() => setError(true)) }}>
    <option value="">{error ? 'MCP !' : data.selected ? (zh ? '断开画布' : 'Disconnect') : (zh ? '连接画布 MCP' : 'Connect canvas MCP')}</option>
    {data.selected && !data.rows.some(row => row.id === data.selected) && <option disabled value={data.selected}>{zh ? '画布已关闭' : 'Canvas closed'}</option>}
    {data.rows.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
  </Select>
}
