/**
 * Tarness 原生“画布 Agent 与插件”面板。
 *
 * OMP 工作台是唯一配置源：面板通过主进程适配器读取同一份 MCP / 技能 / 插件 /
 * 子代理清单，启停直接写回 OMP 配置，画布页面不再保留独立配置页。
 */

import { useCallback, useEffect, useState } from 'react'

import type { CanvasAgentPanelTab } from '../../../workbench/src/canvas-service-shared'
import type { CanvasAgentMutation, CanvasAgentSnapshot } from '../../../workbench/src/canvas-agent-sync'
import { Icon } from '../icons'
import { CanvasAgentChat } from './CanvasAgentChat'
import { syncCanvasAgentChat } from './canvasAgentChatStore'
import './canvas.css'

type TabId = CanvasAgentPanelTab

const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'agent', label: 'Agent' },
  { id: 'mcp', label: 'MCP' },
  { id: 'plugins', label: '插件' },
  { id: 'skills', label: '技能' },
  { id: 'agents', label: 'Agents' },
]

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export interface CanvasAgentPanelProps {
  open: boolean
  initialTab?: CanvasAgentPanelTab
  onClose: () => void
  onOpenModelConfig?: () => void
  /** modal：沿用原有弹窗；side：停靠在画布右侧的常驻面板，不遮挡画布、不带模态遮罩。 */
  variant?: 'modal' | 'side'
}

export function CanvasAgentPanel({ open, initialTab = 'agent', onClose, onOpenModelConfig, variant = 'modal' }: CanvasAgentPanelProps) {
  const api = globalThis.ompStudioCanvas
  const initial: TabId = initialTab
  const [tab, setTab] = useState<TabId>(initial)
  const [snapshot, setSnapshot] = useState<CanvasAgentSnapshot | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [busyKey, setBusyKey] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (open) {
      setTab(initial)
      setError(undefined)
      setNotice(undefined)
    }
  }, [open, initial])

  const refresh = useCallback(async () => {
    if (!api?.getAgentState) return
    setLoading(true)
    setError(undefined)
    try {
      const next = await api.getAgentState()
      if (next) setSnapshot(next)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    if (!open || tab === 'agent') return
    void refresh()
  }, [open, tab, refresh])

  useEffect(() => {
    if (!open || variant !== 'modal') return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose, variant])

  const mutate = useCallback(async (key: string, input: CanvasAgentMutation) => {
    if (!api?.mutateAgent || busyKey !== undefined) return
    setBusyKey(key)
    setError(undefined)
    setNotice(undefined)
    try {
      const result = await api.mutateAgent(input)
      if (result) {
        setSnapshot(result.snapshot)
        if (result.message) setNotice(result.message)
      }
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusyKey(undefined)
    }
  }, [api, busyKey])

  if (!open) return null

  const renderRows = () => {
    if (snapshot === undefined) {
      return <div className="canvas-agent-empty">{loading ? '正在读取工作台配置…' : '暂无配置数据'}</div>
    }
    if (tab === 'mcp') {
      if (snapshot.mcp.length === 0) return <div className="canvas-agent-empty">工作台里还没有 MCP 服务器。</div>
      return snapshot.mcp.map((server) => {
        const key = `mcp:${server.name}`
        const managed = server.name === 'tarness-canvas'
        return (
          <div className="canvas-agent-row" key={key}>
            <div className="canvas-agent-row-main">
              <strong>{server.name}{managed ? <span className="canvas-agent-tag">Tarness 托管</span> : null}</strong>
              <span>{server.transport} · {server.sourceLabel || server.scope}{server.instructions === true ? ' · 已启用使用说明' : ''}</span>
            </div>
            <button
              type="button"
              className={`btn small ${server.enabled ? 'outline' : 'primary'}`}
              disabled={busyKey !== undefined}
              onClick={() => void mutate(key, { kind: 'mcp', name: server.name, enabled: !server.enabled, scope: server.scope === 'project' ? 'project' : 'user' })}
            >
              {server.enabled ? '停用' : '启用'}
            </button>
          </div>
        )
      })
    }
    if (tab === 'plugins') {
      if (snapshot.plugins.length === 0) return <div className="canvas-agent-empty">工作台里还没有安装插件。可在“能力中心 → 插件”安装，画布会同步使用。</div>
      return snapshot.plugins.map((plugin) => {
        const key = `plugin:${plugin.name}`
        return (
          <div className="canvas-agent-row" key={key}>
            <div className="canvas-agent-row-main">
              <strong>{plugin.name}<span className="canvas-agent-version">{plugin.version}</span></strong>
              <span>{plugin.srcLabel} · {plugin.tools} 个工具{plugin.status === 'error' ? ' · 需要检查清单' : ''}</span>
            </div>
            <button
              type="button"
              className={`btn small ${plugin.enabled ? 'outline' : 'primary'}`}
              disabled={busyKey !== undefined}
              onClick={() => void mutate(key, { kind: 'plugin', name: plugin.name, enabled: !plugin.enabled })}
            >
              {plugin.enabled ? '停用' : '启用'}
            </button>
          </div>
        )
      })
    }
    if (tab === 'skills') {
      if (snapshot.skills.length === 0) return <div className="canvas-agent-empty">工作台里还没有可用技能。</div>
      return snapshot.skills.map((skill) => {
        const key = `skill:${skill.name}`
        return (
          <div className="canvas-agent-row" key={key}>
            <div className="canvas-agent-row-main">
              <strong>{skill.name}<span className="canvas-agent-tag">{skill.scope === 'builtin' ? '内置' : skill.scope === 'workspace' ? '项目' : '用户'}</span></strong>
              <span>{skill.desc || skill.sourceLabel || '—'}</span>
            </div>
            {skill.toggleable ? (
              <button
                type="button"
                className={`btn small ${skill.enabled ? 'outline' : 'primary'}`}
                disabled={busyKey !== undefined}
                onClick={() => void mutate(key, { kind: 'skill', name: skill.name, enabled: !skill.enabled })}
              >
                {skill.enabled ? '停用' : '启用'}
              </button>
            ) : <span className="canvas-agent-tag">只读</span>}
          </div>
        )
      })
    }
    if (snapshot.agents.length === 0) return <div className="canvas-agent-empty">工作台里还没有子代理定义。</div>
    return snapshot.agents.map((agent) => {
      const key = `agent:${agent.name}`
      const enabled = !agent.disabled
      return (
        <div className="canvas-agent-row" key={key}>
          <div className="canvas-agent-row-main">
            <strong>{agent.name}<span className="canvas-agent-tag">{agent.sourceLabel || '内置'}</span>{agent.model && agent.model.length > 0 ? <span className="canvas-agent-tag">{agent.model.join(' / ')}</span> : null}</strong>
            <span>{agent.description || '—'}</span>
          </div>
          <button
            type="button"
            className={`btn small ${enabled ? 'outline' : 'primary'}`}
            disabled={busyKey !== undefined}
            onClick={() => void mutate(key, { kind: 'agent', name: agent.name, enabled: !enabled })}
          >
            {enabled ? '停用' : '启用'}
          </button>
        </div>
      )
    })
  }

  const titleId = variant === 'side' ? 'canvasAgentSideTitle' : 'canvasAgentTitle'
  const isAgentTab = tab === 'agent'
  const content = (
    <>
      <div className="modal-head canvas-agent-head" id={titleId}>
        <div className="canvas-agent-heading">
          <strong>画布 Agent 与插件</strong>
          <span>{isAgentTab ? '直接对话并操作当前画布 · 与能力中心共用模型配置' : '与能力中心共用同一份配置 · 改动在下一个会话生效'}</span>
        </div>
        <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="canvas-agent-toolbar">
        <div className="canvas-agent-tabs" role="tablist" aria-label="画布 Agent 与插件分类">
          {TABS.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`canvas-agent-tab${tab === item.id ? ' is-active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="canvas-agent-tools">
          <button
            type="button"
            className="btn small outline"
            disabled={!isAgentTab && loading}
            onClick={() => {
              if (isAgentTab) void syncCanvasAgentChat()
              else void refresh()
            }}
          >
            {!isAgentTab && loading ? '刷新中…' : '刷新'}
          </button>
          {tab === 'skills' ? (
            <button type="button" className="btn small outline" onClick={() => { void api?.revealSkillRoot?.('user') }}>打开技能目录</button>
          ) : null}
          {onOpenModelConfig ? (
            <button type="button" className="btn small outline" onClick={() => { onClose(); onOpenModelConfig() }}>模型配置</button>
          ) : null}
        </div>
      </div>
      {isAgentTab ? (
        <div className="canvas-agent-chat-panel" role="tabpanel" aria-label="画布 Agent 对话">
          <CanvasAgentChat onOpenModelConfig={onOpenModelConfig} />
        </div>
      ) : (
        <>
          {snapshot?.unavailableReason ? <div className="canvas-agent-note" role="note">{snapshot.unavailableReason}</div> : null}
          {snapshot && snapshot.warnings.length > 0 ? (
            <div className="canvas-agent-note" role="note">{snapshot.warnings.slice(0, 3).join('；')}</div>
          ) : null}
          {error ? <div className="canvas-agent-error" role="alert"><Icon name="alert" extra="sm" />{error}</div> : null}
          {notice ? <div className="canvas-agent-note" role="status">{notice}</div> : null}
          <div className="canvas-agent-list" role="tabpanel">
            {renderRows()}
          </div>
          <div className="canvas-agent-foot">
            <span>当前画布 MCP：tarness-canvas（仅在画布服务运行时登记到 Runtime）</span>
            <button type="button" className="btn small outline" onClick={onClose}>完成</button>
          </div>
        </>
      )}
    </>
  )

  if (variant === 'side') {
    return (
      <aside
        id="canvasRightPanel"
        className="canvas-right-panel canvas-agent-side"
        aria-labelledby={titleId}
      >
        {content}
      </aside>
    )
  }

  return (
    <div className="modal-backdrop canvas-agent-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="modal canvas-agent-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={event => event.stopPropagation()}
      >
        {content}
      </section>
    </div>
  )
}
