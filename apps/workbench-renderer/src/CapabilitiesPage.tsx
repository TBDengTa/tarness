import { WorkspaceTabs, WorkspacePanel } from './workspaces/Workspace'
import { DisassemblerPane } from './capabilities/DisassemblerPane'
import { SkillsharePane } from './skillshare/SkillsharePane'
import { loadLearnedSkills, loadRuntimeSkills, runtimeSkillToPreview, useRuntimeSkillsRefresh } from './skills/runtimeSkills'
import { ForgetSkillDialog } from './skills/ForgetSkillDialog'
import { ManagedSkillProvenance } from './skills/ManagedSkillProvenance'
import { ResourcesPane } from './capabilities/ResourcesPane'
import { CapabilityCreateDialog, type CapabilityCreateKind } from './capabilities/CapabilitiesCreateDialogs'
import { DesignModePane } from './design/DesignModePane'
import './capabilities/capabilityCards.css'
import { McpRuntimePane, PromptTemplatesPane } from './capabilities/RuntimeCatalogPanes'
import { getPreviewPluginMarket } from './preview/pluginMarketPreview'
import { PromptLibraryPane } from './capabilities/promptLibrary/PromptLibraryPane'
import './capabilities/capabilitySurface.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type {
  ClientBootstrap,
  ConfigWriteResult,
  McpCatalogEntry,
  McpServerRecord,
  McpTestResult,
  PluginMarketEntry,
  PluginMarketReadModel,
  PluginMarketSource,
  StudioClient,
} from '@tarness/client-contract'
import type { OperatorCommandManifest } from '@tarness/studio-protocol'
import { Icon, type IconName } from './icons'
import { ToastHost } from './ToastHost'
import { tabPaneClass, tabPaneRole, useOverlappingTabs } from './pageTransition'
import { SlidingTabs } from './SlidingTabs'
import { useI18n, type TranslationParams } from './i18n'
import { fileManagerName } from './platformCopy'
import {
  createPreviewMcp,
  createPreviewMcpCatalog,
  createPreviewSlashCommands,
  type PreviewMcp,
  type PreviewSlash,
} from './capabilitiesPreview'
import {
  mergeSlashCatalogWithManifest,
  lookupSlashCommand,
  slashNeedsArgs,
  type StudioSlashCommand,
} from './composer/commands'
import { pluginToPreview, skillToPreview } from './extensibilityMap'
import { hostErrorMessage, waitReceipt } from './hostError'
import {
  createPreviewDrawerItems,
  withUniqueDrawerKeys,
  type PluginPreview,
  type SkillPreview,
} from './skillsPreview'
import { usePreviewMode } from './preview/PreviewContext'

import { takeCapIntent as takeIntent, type CapTab } from './pageIntents'
export { CAP_INTENT_KEY, setCapIntent, type CapTab } from './pageIntents'

/** Translation function signature shared by module-scope display builders. */
type TFunc = (key: string, params?: TranslationParams) => string
type LocalizedMessage = string | { key: string; params?: TranslationParams }

const MCP_STATUS_KEYS: Record<PreviewMcp['status'], string> = {
  connected: 'capabilities.statusConnected',
  reconnecting: 'capabilities.statusReconnecting',
  disabled: 'capabilities.statusDisabled',
  error: 'capabilities.statusFailed',
}

const TABS: ReadonlyArray<readonly [CapTab, IconName]> = [
  ['skills', 'book'],
  ['plugins', 'package'],
  ['mcp', 'plug'],
  ['slash', 'slash'],
  ['disassembler', 'code'],
  ['resources', 'file'],
  ['design', 'pencil'],
]

const TAB_LABELS: Record<CapTab, string> = {
  skills: 'capabilities.skillsTab',
  plugins: 'capabilities.pluginsTab',
  mcp: 'capabilities.mcpTab',
  slash: 'capabilities.slashTab',
  disassembler: 'capabilities.disassemblerTab',
  resources: 'capabilities.resourcesTab',
  design: 'capabilities.designTab',
}

type McpLogView = {
  readonly name: string
  readonly lines: readonly string[]
  readonly emptyReason?: string
}

function slashToPreview(t: TFunc, command: StudioSlashCommand): PreviewSlash {
  return {
    name: `/${command.name}`,
    desc: command.description,
    src: command.source === undefined || command.source === 'builtin' ? t('capabilities.scopeBuiltin') : command.source,
    args: command.hint ?? '',
    ok: command.availability === 'available',
  }
}

function slashBareName(name: string): string {
  return name.startsWith('/') ? name.slice(1) : name
}

function previewSkills(zh: boolean): SkillPreview[] {
  return createPreviewDrawerItems(zh).filter((item): item is SkillPreview => item.kind === 'skill')
}

function previewPlugins(zh: boolean): PluginPreview[] {
  return createPreviewDrawerItems(zh).filter((item): item is PluginPreview => item.kind === 'plugin')
}

function scopeOf(t: TFunc, skill: SkillPreview): { cls: 'global' | 'builtin' | 'project'; label: string } {
  if (skill.scope === 'global') return { cls: 'global', label: t('capabilities.scopeGlobal') }
  if (skill.scope === 'builtin') return { cls: 'builtin', label: t('capabilities.scopeBuiltin') }
  if (skill.scope === 'runtime') return { cls: 'builtin', label: t('skills.scopeRuntime') }
  if (skill.scope === 'learned') return { cls: 'global', label: t('skills.scopeLearned') }
  return { cls: 'project', label: t('capabilities.scopeProject') }
}

function Switch({ on, label, onToggle, disabled }: { on: boolean; label: string; onToggle: () => void; disabled?: boolean }) {
  const { t } = useI18n()
  return (
    <button
      type="button"
      className={`switch${on ? ' on' : ''}`}
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      data-tip={disabled ? t('common.writing') : undefined}
      onClick={onToggle}
    />
  )
}

function Disabled({ className, tip, children }: { className: string; tip: string; children: ReactNode }) {
  return (
    <button type="button" className={className} disabled data-tip={tip}>
      {children}
    </button>
  )
}

function Stepper({ loaded, session, configuredOnly }: { loaded: boolean; session: boolean; configuredOnly?: boolean }) {
  const { t } = useI18n()
  const seg = (on: boolean, label: string) => (
    <span className={`cap-step ${on ? 'on' : 'off'}`}>
      <Icon name={on ? 'check' : 'x'} extra="xs" />
      <span>{label}</span>
    </span>
  )
  return (
    <span className="cap-stepper" role="group" aria-label={t('capabilities.stepperAria')}>
      {seg(true, t('capabilities.configured'))}
      {seg(configuredOnly ? false : loaded, configuredOnly ? t('capabilities.loadedUnknown') : t('capabilities.loaded'))}
      {seg(configuredOnly ? false : session, configuredOnly ? t('capabilities.sessionUnknown') : t('capabilities.sessionAvailable'))}
    </span>
  )
}


function Summary({
  total,
  stats,
}: {
  total: number
  stats: Array<{ cls: string; n: number; label: string }>
}) {
  const { t } = useI18n()
  return (
    <div className="cap-summary">
      <span className="cap-sum-stat">
        <Icon name="layers" extra="xs" />
        <strong>{t('capabilities.items', { count: total })}</strong>
      </span>
      {stats.filter(stat => stat.n > 0).map(stat => (
        <span key={stat.label} className="cap-sum-stat">
          <span className={`dot ${stat.cls}`} />
          <strong>{stat.n}</strong>
          <span className="muted">{stat.label}</span>
        </span>
      ))}
    </div>
  )
}


function paginationNumbers(page: number, totalPages: number): number[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1)
  const start = Math.max(1, Math.min(page - 2, totalPages - 4))
  return Array.from({ length: 5 }, (_, index) => start + index)
}

function formatMcpSourceLabel(label: string | undefined, t: (k: string) => string): string {
  if (!label) return ''
  if (label === '用户' || label === 'User') return t('subagents.scopeUser')
  if (label === '项目' || label === 'Project') return t('subagents.scopeProject')
  if (label === 'Tarness' || label === '内置') return t('skills.scopeBuiltin')
  return label
}

export function CapabilitiesPage({
  client,
  sessionId,
  browserSessionId,
  runtimeAvailable = false,
  capabilities,
  onInsertPrompt,
  onRunSlash,
  onRevealBrowserPage,
  onOpenBrowser,
}: {
  client: StudioClient
  sessionId?: string | undefined
  browserSessionId?: string | undefined
  runtimeAvailable?: boolean
  capabilities?: ClientBootstrap['capabilityManifest'] | undefined
  onInsertPrompt?: (text: string) => void
  onRunSlash?: (command: StudioSlashCommand, args: string) => Promise<boolean>
  onRevealBrowserPage?: (sessionId: string, pageId: string) => void
  onOpenBrowser?: () => void
}) {
  const { t, resolvedLanguage } = useI18n()
  const { preview, marks } = usePreviewMode()
  const zh = resolvedLanguage === 'zh'
  const [skillsView, setSkillsView] = useState<'local' | 'learned' | 'registry'>('local')
  const [mcpView,setMcpView] = useState<'config'|'catalog'|'runtime'>('config')
  const [pluginsView, setPluginsView] = useState<'installed' | 'market'>('installed')
  const [commandsView,setCommandsView] = useState<'commands'|'library'|'templates'>('library')
  const supports = (id:string) => capabilities?.capabilities.some(row=>row.id===id&&row.grade!=='unavailable') === true
  const canReadLearned = runtimeAvailable && supports('skills.managed.list')
  const canForget = preview || (runtimeAvailable && !!sessionId && supports('skills.managed.delete'))
  const [tab, setTab] = useState<CapTab>('skills')
  const [realSkills, setRealSkills] = useState<SkillPreview[]>([])
  const [realLearnedSkills, setRealLearnedSkills] = useState<SkillPreview[]>([])
  const [previewSkillOverrides, setPreviewSkillOverrides] = useState<Record<string, boolean | null>>({})
  const [forgetting, setForgetting] = useState<string>()
  const demoSkills = useMemo(() => preview ? previewSkills(zh).flatMap((skill) => {
    const override = previewSkillOverrides[skill.name]
    return override === null ? [] : [{ ...skill, enabled: override ?? skill.enabled }]
  }) : [], [preview, previewSkillOverrides, zh])
  const skills = preview ? demoSkills : realSkills
  const learnedSkills = preview ? demoSkills.filter(skill => skill.learned) : realLearnedSkills
  const [realPlugins, setRealPlugins] = useState<PluginPreview[]>([])
  const [previewPluginOverrides, setPreviewPluginOverrides] = useState<Record<string, boolean>>({})
  const plugins = useMemo(() => preview ? previewPlugins(zh).map((plugin) => {
    const override = previewPluginOverrides[plugin.name]
    return override === undefined ? plugin : { ...plugin, enabled: override }
  }) : realPlugins, [preview, previewPluginOverrides, realPlugins, zh])
  const [previewMcpOverrides, setPreviewMcpOverrides] = useState<Record<string, Partial<Pick<PreviewMcp, 'status' | 'instructions'>>>>({})
  const mcp = useMemo(() => preview ? createPreviewMcp(zh).map(server => ({ ...server, ...previewMcpOverrides[server.name] })) : [], [preview, previewMcpOverrides, zh])
  const [mcpServers, setMcpServers] = useState<McpServerRecord[]>([])
  const [mcpCatalog, setMcpCatalog] = useState<McpCatalogEntry[]>([])
  const [catalogOpen, setCatalogOpen] = useState<string | null>(null)
  const [catalogForms, setCatalogForms] = useState<Record<string, Record<string, string>>>({})
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null)
  const [market, setMarket] = useState<PluginMarketReadModel | null>(null)
  const [marketPlugins, setMarketPlugins] = useState<PluginMarketEntry[]>([])
  const [marketQuery, setMarketQuery] = useState('')
  const [marketCategory, setMarketCategory] = useState('all')
  const [marketCategories, setMarketCategories] = useState<Array<{ id: string; count?: number }>>([])
  const [pluginSource, setPluginSource] = useState<PluginMarketSource>(() => {
    try {
      return localStorage.getItem('tarness.plugin-market.source') === 'clawhub' ? 'clawhub' : 'dsh'
    } catch {
      return 'dsh'
    }
  })
  const [mcpConfigQuery, setMcpConfigQuery] = useState('')
  const [mcpCatalogQuery, setMcpCatalogQuery] = useState('')
  const [marketPage, setMarketPage] = useState(1)
  const pluginMarketCursors = useRef<Record<number, string | undefined>>({ 1: undefined })
  const [skillPage, setSkillPage] = useState(1)
  const [marketLoading, setMarketLoading] = useState(false)
  const [pluginInstallBusy, setPluginInstallBusy] = useState<string | null>(null)
  const marketQueryEpoch = useRef(0)
  const tRef = useRef(t)
  tRef.current = t
  const [commandManifest, setCommandManifest] = useState<OperatorCommandManifest | undefined>()
  const [loadError, setLoadError] = useState<LocalizedMessage | null>(null)
  const loadErrorText = loadError && (typeof loadError === 'string' ? loadError : t(loadError.key, loadError.params))
  const [highlight, setHighlight] = useState<string | null>(null)
  const [flash, setFlash] = useState<LocalizedMessage | null>(null)
  const [pluginBusy, setPluginBusy] = useState<ReadonlySet<string>>(new Set())
  const [skillBusy, setSkillBusy] = useState<ReadonlySet<string>>(new Set())
  const [mcpBusy, setMcpBusy] = useState<ReadonlySet<string>>(new Set())
  const [mcpTesting, setMcpTesting] = useState<ReadonlySet<string>>(new Set())
  const [mcpLogs, setMcpLogs] = useState<McpLogView | null>(null)
  const [createDialog, setCreateDialog] = useState<CapabilityCreateKind | null>(null)
  const itemRefs = useRef(new Map<string, HTMLElement>())
  const tabIndex = TABS.findIndex(([id]) => id === tab)
  const { incoming, outgoing, dir, live, stageRef } = useOverlappingTabs(tab, tabIndex)

  /** Tooltips / hints for placeholder controls; resolved at render time. */
  const CONTRACT = {
    create: t('capabilities.createNotImplemented'),
    view: t('capabilities.viewNotImplemented'),
    remove: t('capabilities.removeNotImplemented'),
    plugin: t('capabilities.pluginNotImplemented'),
    builtinDir: t('capabilities.builtinNoDir'),
    shadowed: t('capabilities.shadowedTip'),
    slashComposer: t('composer.paramPlaceholder'),
  }

  const slashCatalog = useMemo(
    () => (preview ? [] : mergeSlashCatalogWithManifest(commandManifest, zh)),
    [commandManifest, preview, zh],
  )
  const slash = useMemo(
    () => (preview ? createPreviewSlashCommands(zh) : slashCatalog.map(command => slashToPreview(t, command))),
    [preview, slashCatalog, t, zh],
  )

  const refreshEpoch = useRef(0)
  const refresh = useCallback(async () => {
    const epoch = ++refreshEpoch.current
    if (preview) {
      setRealPlugins([])
      setMcpServers([])
      setCommandManifest(undefined)
      setLoadError(null)
      return
    }
    const [skillsResult, mcpResult, manifestResult] = await Promise.allSettled([
      client.query('skills.get', {}),
      client.query('mcp.get', {}),
      client.query('commands.getManifest', {}),
    ])
    if (epoch !== refreshEpoch.current) return
    let identityError: LocalizedMessage | null = null
    let nextSkills: SkillPreview[] = []
    let nextLearned: SkillPreview[] = []
    let nextPlugins: PluginPreview[] = []
    if (skillsResult.status === 'fulfilled') {
      const inventory = skillsResult.value
      try {
        nextLearned = await loadLearnedSkills(client, inventory, canReadLearned && skillsView === 'learned' ? sessionId : undefined)
      } catch (error) {
        identityError = hostErrorMessage(error, '') || { key: 'skills.learnedReadFailed' }
      }
      if (sessionId) {
        try {
          const identities = await loadRuntimeSkills(client, sessionId)
          if (epoch !== refreshEpoch.current) return
          nextSkills = identities.map(skill => runtimeSkillToPreview(skill, inventory))
        } catch (error) {
          if (epoch !== refreshEpoch.current) return
          nextSkills = []
          identityError = hostErrorMessage(error, '') || { key: 'skills.runtimeUnavailable' }
        }
      } else nextSkills = skillsResult.value.skills.map(skillToPreview)
      nextPlugins = skillsResult.value.plugins.map(pluginToPreview)
    }
    if (epoch !== refreshEpoch.current) return
    setRealSkills(nextSkills)
    setRealLearnedSkills(nextLearned)
    setRealPlugins(nextPlugins)
    if (mcpResult.status === 'fulfilled') {
      setMcpServers([...mcpResult.value.servers])
      setMcpCatalog([...(mcpResult.value.catalog ?? [])])
    } else {
      setMcpServers([])
      setMcpCatalog([])
    }
    setCommandManifest(manifestResult.status === 'fulfilled' ? manifestResult.value : undefined)
    const loadError = skillsResult.status === 'rejected'
      ? hostErrorMessage(skillsResult.reason, '') || { key: 'skills.readFailed' }
      : mcpResult.status === 'rejected'
        ? hostErrorMessage(mcpResult.reason, '') || { key: 'capabilities.mcpReadFailed' }
        : skillsResult.value.unavailableReason ?? mcpResult.value.unavailableReason ?? null
    setLoadError(identityError ?? loadError)
  }, [canReadLearned, client, preview, sessionId, skillsView])
  useRuntimeSkillsRefresh(client, refresh)

  useEffect(() => {
    void refresh()
    return () => { refreshEpoch.current += 1 }
  }, [refresh])

  const counts: Record<CapTab, number> = {
    disassembler: 0,
    resources: 0,
    design: 0,
    skills: skills.length,
    plugins: plugins.length,
    mcp: preview ? mcp.length : mcpServers.length,
    slash: slash.length,
  }

  useEffect(() => {
    const intent = takeIntent()
    if (!intent) return
    if (intent.tab) setTab(intent.tab)
    if (intent.name) setHighlight(intent.name)
  }, [])

  useEffect(() => {
    if (!highlight || incoming !== tab) return
    const el = itemRefs.current.get(highlight)
    if (!el) return
    el.focus()
    el.scrollIntoView({ block: 'nearest' })
  }, [tab, incoming, highlight])

  const bindItem = (name: string) => (node: HTMLElement | null) => {
    if (node) itemRefs.current.set(name, node)
    else itemRefs.current.delete(name)
  }

  const toast = (text: LocalizedMessage) => {
    setFlash(text)
  }

  const withMcpBusy = async (name: string, run: () => Promise<void>, testing = false) => {
    setMcpBusy(current => new Set(current).add(name))
    if (testing) setMcpTesting(current => new Set(current).add(name))
    try {
      await run()
    } finally {
      setMcpBusy((current) => {
        const nextSet = new Set(current)
        nextSet.delete(name)
        return nextSet
      })
      if (testing) {
        setMcpTesting((current) => {
          const nextSet = new Set(current)
          nextSet.delete(name)
          return nextSet
        })
      }
    }
  }

  const revealSkill = async (skill: SkillPreview) => {
    if (preview) {
      if (marks) toast(t('capabilities.demoOpenedDir'))
      return
    }
    try {
      const handle = await client.command('skills.reveal', { name: skill.name, ...(skill.managedScope && { scope: skill.managedScope }) })
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
      toast(receipt.message ?? t('capabilities.openedSkillDir', { name: skill.name, fileManager: fileManagerName(t) }))
    } catch (error) {
      toast(hostErrorMessage(error, t('capabilities.openDirFailed')))
    }
  }

  const revealSkillRoot = async () => {
    if (preview) {
      if (marks) toast(t('capabilities.demoOpenedDir'))
      return
    }
    try {
      const handle = await client.command('skills.revealRoot', { scope: 'user' })
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
      toast(receipt.message ?? t('capabilities.openedUserSkillDir'))
    } catch (error) {
      toast(hostErrorMessage(error, t('capabilities.openDirFailed')))
    }
  }

  const loadPluginMarket = useCallback(async (
    page: number,
    reset: boolean,
    query: string,
    source: PluginMarketSource = 'dsh',
    cursor?: string,
    category = 'all',
  ) => {
    const epoch = ++marketQueryEpoch.current
    setMarketLoading(true)
    try {
      if (preview) {
        const result = getPreviewPluginMarket(source, query, category)
        if (epoch !== marketQueryEpoch.current) return
        setMarket(result)
        setMarketPage(page)
        setMarketPlugins([...result.plugins])
        if (source === 'dsh') {
          setMarketCategories(result.categories?.map(facet => ({ id: facet.id, count: facet.count })) ?? [])
        } else if (category === 'all') {
          setMarketCategories([...new Set(result.plugins.map(plugin => plugin.category).filter((value): value is string => typeof value === 'string' && value.length > 0))].map(id => ({ id })))
        }
        return
      }
      const result = await client.query('plugins.market.list', {
        ...(query.trim().length > 0 ? { query: query.trim() } : {}),
        ...(category !== 'all' ? { category } : {}),
        page,
        pageSize: 12,
        source,
        ...(cursor === undefined ? {} : { cursor }),
      })
      if (epoch !== marketQueryEpoch.current) return
      setMarket(result)
      setMarketPage(page)
      setMarketPlugins([...result.plugins])
      if (source === 'dsh') {
        setMarketCategories(result.categories?.map(facet => ({ id: facet.id, count: facet.count })) ?? [])
      } else if (category === 'all') {
        setMarketCategories([...new Set(result.plugins.map(plugin => plugin.category).filter((value): value is string => typeof value === 'string' && value.length > 0))].map(id => ({ id })))
      }
      if (result.nextCursor !== undefined) pluginMarketCursors.current[page + 1] = result.nextCursor
    } catch (error) {
      if (epoch !== marketQueryEpoch.current) return
      setMarket(null)
      if (reset) setMarketPlugins([])
      toast(hostErrorMessage(error, tRef.current('capabilities.pluginMarketLoadFailed')))
    } finally {
      if (epoch === marketQueryEpoch.current) setMarketLoading(false)
    }
  }, [client, preview])

  useEffect(() => {
    if (pluginsView !== 'market') return
    const timer = window.setTimeout(() => {
      void loadPluginMarket(1, true, marketQuery, pluginSource, undefined, marketCategory)
    }, preview || marketQuery.length === 0 ? 0 : 300)
    return () => window.clearTimeout(timer)
  }, [loadPluginMarket, marketQuery, marketCategory, pluginsView, preview, pluginSource])

  const installCatalogMcp = async (entry: McpCatalogEntry) => {
    if (preview || catalogBusy !== null) return
    setCatalogBusy(entry.id)
    try {
      const handle = await client.command('mcp.install', { id: entry.id, values: catalogForms[entry.id] ?? {} })
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
      toast(receipt.message ?? t('capabilities.mcpInstalledToast', { name: entry.label }))
      setCatalogOpen(null)
      setCatalogForms((current) => {
        const next = { ...current }
        delete next[entry.id]
        return next
      })
      await refresh()
    } catch (error) {
      toast(hostErrorMessage(error, t('capabilities.mcpInstallFailed')))
    } finally {
      setCatalogBusy(null)
    }
  }

  const installMarketPlugin = async (plugin: PluginMarketEntry) => {
    if (pluginInstallBusy !== null) return
    const source = plugin.source ?? pluginSource
    if (preview) {
      if (marks) toast(`演示：已安装插件 ${plugin.title ?? plugin.name}`)
      setMarketPlugins(current => current.map(item => item.name === plugin.name ? { ...item, installed: true } : item))
      return
    }
    setPluginInstallBusy(plugin.name)
    try {
      const handle = await client.command('plugins.install', {
        name: plugin.name,
        ...(plugin.version === undefined ? {} : { version: plugin.version }),
        source,
      })
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
      if (receipt.applied === false) {
        toast(receipt.message ?? t('capabilities.pluginMarketInstallFailed'))
      } else {
        toast(receipt.message ?? t('capabilities.pluginMarketInstalledToast', { name: plugin.title ?? plugin.name }))
        await loadPluginMarket(marketPage, false, marketQuery, pluginSource, pluginMarketCursors.current[marketPage], marketCategory)
        await refresh()
      }
    } catch (error) {
      toast(hostErrorMessage(error, t('capabilities.pluginMarketInstallFailed')))
    } finally {
      setPluginInstallBusy(null)
    }
  }

  const refreshMcp = async (item: McpServerRecord | PreviewMcp) => {
    if (preview) {
      if (marks) toast(t('capabilities.demoRefreshed'))
      return
    }
    if ('status' in item && item.status === 'shadowed') return
    await withMcpBusy(item.name, async () => {
      try {
        const handle = await client.command('mcp.refresh', { name: item.name })
        const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
        toast(receipt.message ?? t('capabilities.refreshedConfig'))
        await refresh()
      } catch (error) {
        toast(hostErrorMessage(error, t('capabilities.refreshFailed')))
      }
    })
  }

  const testMcp = async (item: McpServerRecord | PreviewMcp) => {
    if (preview) {
      const tools = 'tools' in item && typeof item.tools === 'number' ? item.tools : 0
      if (marks) toast(t('capabilities.demoConnected', { count: tools }))
      return
    }
    if ('status' in item && item.status === 'shadowed') return
    await withMcpBusy(item.name, async () => {
      try {
        const handle = await client.command('mcp.test', {
          name: item.name,
          ...('scope' in item ? { scope: item.scope } : {}),
        })
        const result = await waitReceipt<McpTestResult>(client, handle.requestId)
        toast(result.ok ? (result.detail || t('capabilities.connectedTools', { count: result.toolCount ?? 0 })) : result.detail)
        await refresh()
      } catch (error) {
        toast(hostErrorMessage(error, t('capabilities.testConnectionFailed')))
      }
    }, true)
  }

  const openMcpLogs = async (item: McpServerRecord | PreviewMcp) => {
    if (preview) {
      setMcpLogs({ name: item.name, lines: [] })
      return
    }
    try {
      const result = await client.query('mcp.logs.get', { name: item.name })
      setMcpLogs({
        name: result.name,
        lines: result.lines,
        ...(result.emptyReason === undefined ? {} : { emptyReason: result.emptyReason }),
      })
    } catch (error) {
      toast(hostErrorMessage(error, t('capabilities.readLogsFailed')))
    }
  }

  const runSlash = async (row: PreviewSlash) => {
    if (preview) {
      if (marks) toast(t('capabilities.demoRanSlash', { name: row.name }))
      return
    }
    const command = lookupSlashCommand(slashBareName(row.name), slashCatalog, zh)
    if (command === undefined || onRunSlash === undefined) return
    if (slashNeedsArgs(command, '')) return
    try {
      await onRunSlash(command, '')
    } catch (error) {
      toast(hostErrorMessage(error, t('capabilities.runSlashFailed', { name: row.name })))
    }
  }

  /**
   * Whole-skill toggle (`skills.setEnabled`): preview mode only mutates
   * local state; real mode rewrites the SKILL.md frontmatter through the
   * Host and re-reads `skills.get` after the receipt.
   */
  const toggleSkill = async (skill: SkillPreview) => {
    if (preview) {
      setPreviewSkillOverrides(current => ({ ...current, [skill.name]: !skill.enabled }))
      return
    }
    const next = !skill.enabled
    setSkillBusy(current => new Set(current).add(skill.name))
    try {
      const handle = await client.command('skills.setEnabled', { name: skill.name, enabled: next, ...(skill.managedScope && { scope: skill.managedScope }) })
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
      toast(receipt.message ?? (next ? t('common.enabled') : t('common.disabled')))
      await refresh()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('capabilities.skillToggleFailed'))
    } finally {
      setSkillBusy((current) => {
        const nextSet = new Set(current)
        nextSet.delete(skill.name)
        return nextSet
      })
    }
  }

  /**
   * Whole-package plugin toggle (`plugins.setEnabled`): preview mode only
   * mutates local state; real mode writes the OMP-native files through the
   * Host and re-reads `skills.get` after the receipt so the list reflects
   * the disk immediately.
   */
  const togglePlugin = async (plugin: PluginPreview) => {
    if (preview) {
      setPreviewPluginOverrides(current => ({ ...current, [plugin.name]: !(plugin.enabled ?? plugin.status === 'loaded') }))
      return
    }
    const next = !(plugin.enabled ?? plugin.status === 'loaded')
    setPluginBusy(current => new Set(current).add(plugin.name))
    try {
      const handle = await client.command('plugins.setEnabled', { name: plugin.name, enabled: next })
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
      toast(receipt.message ?? (next ? t('common.enabled') : t('common.disabled')))
      await refresh()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('capabilities.pluginToggleFailed'))
    } finally {
      setPluginBusy((current) => {
        const nextSet = new Set(current)
        nextSet.delete(plugin.name)
        return nextSet
      })
    }
  }

  const toggleMcpServer = async (server: McpServerRecord) => {
    if (preview) return
    const next = !server.enabled
    setMcpBusy(current => new Set(current).add(server.name))
    try {
      const handle = await client.command('mcp.setEnabled', {
        name: server.name,
        enabled: next,
        scope: server.scope,
      })
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
      toast(receipt.message ?? (next ? t('common.enabled') : t('common.disabled')))
      await refresh()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('capabilities.mcpToggleFailed'))
    } finally {
      setMcpBusy((current) => {
        const nextSet = new Set(current)
        nextSet.delete(server.name)
        return nextSet
      })
    }
  }

  const toggleMcpInstructions = async (server: McpServerRecord) => {
    if (preview || !server.instructionsWritable) return
    await withMcpBusy(server.name, async () => {
      try {
        const handle = await client.command('mcp.setInstructions', { name:server.name,scope:server.scope,enabled:server.instructions === false })
        const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId)
        toast(receipt.message ?? { key: 'capabilities.mcpInstructionsUpdated' })
        await refresh()
      } catch (error) { toast(hostErrorMessage(error, '') || { key: 'capabilities.mcpInstructionsFailed' }) }
    })
  }

  const renderSkills = (learnedOnly = false) => {
    const rows = learnedOnly ? learnedSkills : skills
    const fail = skills.filter(skill => Boolean(skill.error)).length
    const disabled = skills.filter(skill => skill.enabled === false).length
    const ok = preview ? skills.filter(skill => skill.session).length : skills.length - fail - disabled
    const allSkillRows = withUniqueDrawerKeys(rows)
    const skillPageSize = 12
    const skillTotalPages = Math.max(1, Math.ceil(allSkillRows.length / skillPageSize))
    const safeSkillPage = Math.min(skillPage, skillTotalPages)
    const pagedSkillRows = learnedOnly ? allSkillRows : allSkillRows.slice((safeSkillPage - 1) * skillPageSize, safeSkillPage * skillPageSize)
    return (
      <>

        {!learnedOnly ? <Summary
          total={skills.length}
          stats={[
            { cls: 'green', n: ok, label: preview ? t('capabilities.available') : t('capabilities.configured') },
            { cls: 'gray', n: disabled, label: t('common.disabled') },
            { cls: 'red', n: fail, label: t('common.failed') },
          ]}
        /> : null}
        {learnedOnly && rows.length === 0 ? <p className="empty" role="status">{t('skills.learnedEmpty')}</p> : null}
        <div className="cap-card-grid">
          {pagedSkillRows.map(({ item: skill, key }) => {
            const scope = scopeOf(t, skill)
            const tone = skill.error ? 'amber' : preview ? (skill.session ? 'purple' : 'gray') : 'purple'
            const sourcePath = skill.path && skill.path !== skill.src ? skill.path : ''
            return (
              <div
                key={key}
                className={`cap-item cap-skills${skill.error ? ' has-error' : ''}`}
                data-name={skill.name}
                tabIndex={highlight === skill.name ? 0 : -1}
                ref={bindItem(skill.name)}
              >
                <div className="cap-item-summary">
                  <span className={`a-ic ${tone}`}><Icon name={learnedOnly ? 'sparkles' : 'book'} extra="lg" /></span>
                  <div className="cap-item-main">
                    <div className="cap-item-name-row">
                      <span className="cap-item-name">{skill.name}</span>
                      {learnedOnly ? <span className="chip xs cap-learned-chip"><Icon name="sparkles" extra="xs" />{t('skills.learned')}</span>
                        : <span className={`cap-scope ${scope.cls}`}>{scope.label}</span>}
                      {skill.src ? <span className="chip outline xs">{skill.src}</span> : null}
                    </div>
                    {!learnedOnly ? <Stepper loaded={skill.loaded} session={skill.session} configuredOnly={!preview && !sessionId} /> : null}
                  </div>
                  <div className="cap-item-actions">
                    {learnedOnly ? <button type="button" className="btn small outline danger" disabled={!canForget}
                      aria-label={t('skills.forgetAria', { name: skill.name })}
                      data-tip={!canForget ? t('skills.forgetUnavailable') : undefined}
                      onClick={() => setForgetting(skill.name)}>
                      <Icon name="trash" extra="sm" />{t('skills.forget')}
                    </button> : <>{preview ? (
                      <Switch
                        on={skill.enabled}
                        label={t('capabilities.toggleSkillAria', { name: skill.name })}
                        onToggle={() => void toggleSkill(skill)}
                      />
                    ) : skill.scope === 'builtin' || (sessionId && !skill.managedScope) ? (
                      <Disabled className="switch" tip={sessionId && !skill.managedScope ? (zh ? 'Runtime 身份不支持按名称修改' : 'Runtime identities cannot be changed by name') : t('capabilities.scopeBuiltin')}>
                        <span className="sr-only">{t('capabilities.toggleSkillAria', { name: skill.name })}</span>
                      </Disabled>
                    ) : (
                      <Switch
                        on={skill.enabled}
                        label={t('capabilities.toggleSkillAria', { name: skill.name })}
                        disabled={skillBusy.has(skill.name)}
                        onToggle={() => void toggleSkill(skill)}
                      />
                    )}
                    <Disabled className="btn small outline" tip={CONTRACT.view}>{t('capabilities.viewDetails')}</Disabled>
                    {skill.scope === 'builtin' || (sessionId && !skill.managedScope) ? (
                      <Disabled className="icon-btn small" tip={CONTRACT.builtinDir}><Icon name="folder-open" extra="sm" /></Disabled>
                    ) : (
                      <button
                        type="button"
                        className="icon-btn small"
                        data-tip={t('capabilities.openSourceDir')}
                        aria-label={t('capabilities.openSourceDirAria', { name: skill.name })}
                        onClick={() => void revealSkill(skill)}
                      >
                        <Icon name="folder-open" extra="sm" />
                      </button>
                    )}
                    <Disabled className="icon-btn small danger" tip={CONTRACT.remove}><Icon name="trash" extra="sm" /></Disabled>
                    </>}
                  </div>
                </div>
                <div className="cap-item-body">
                  <p className="cap-item-desc">{skill.desc}{skill.conflict ? ` · ${t('skills.nameConflict')}` : ''}</p>
                  {sourcePath ? <span className="cap-source" data-tip={sourcePath}>{sourcePath}</span> : null}
                  {learnedOnly && skill.provenance ? <ManagedSkillProvenance provenance={skill.provenance} /> : null}
                </div>
                {skill.error ? (
                  <div className="cap-error">
                    <Icon name="alert-c" extra="xs" />
                    <span>{skill.error}</span>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
        {!learnedOnly && skillTotalPages > 1 ? (
          <div className="cap-pagination" role="navigation" aria-label={zh ? '技能分页' : 'Skill pages'}>
            <button type="button" disabled={safeSkillPage <= 1} onClick={() => setSkillPage(safeSkillPage - 1)}>{zh ? '上一页' : 'Previous'}</button>
            {paginationNumbers(safeSkillPage, skillTotalPages).map(n => (
              <button key={n} type="button" className={n === safeSkillPage ? 'active' : ''} onClick={() => setSkillPage(n)}>{n}</button>
            ))}
            <button type="button" disabled={safeSkillPage >= skillTotalPages} onClick={() => setSkillPage(safeSkillPage + 1)}>{zh ? '下一页' : 'Next'}</button>
            <span className="cap-pagination-info">{zh ? `第 ${safeSkillPage} / ${skillTotalPages} 页` : `Page ${safeSkillPage} / ${skillTotalPages}`}</span>
          </div>
        ) : null}
      </>
    )
  }

  const renderPlugins = () => {
    const fail = plugins.filter(plugin => plugin.err || plugin.status === 'error').length
    const off = plugins.filter(plugin => plugin.enabled === false).length
    const ok = plugins.length - fail - off
    return (
      <section className="cap-surface" aria-label={t('capabilities.pluginsInstalledView')}>
        <header className="cap-surface-hero cap-surface-hero-simple">
          <div className="cap-surface-hero-copy">
            <div className="cap-surface-title-row">
              <h3>{t('capabilities.pluginsInstalledView')}</h3>
              <span className="cap-surface-badge dsh">{zh ? '本机' : 'Local'}</span>
            </div>
            <p className="cap-surface-desc">
              {zh ? '查看当前配置目录中已安装的内置与外部插件，管理启用状态并检查加载结果。' : 'Review built-in and external plugins in the active profile, toggle them, and inspect load results.'}
            </p>
          </div>
        </header>
        <div className="cap-surface-summary">
          <span className="cap-surface-summary-item"><strong>{plugins.length}</strong>{zh ? '个插件' : 'plugins'}</span>
          <span className="cap-surface-summary-item green"><span className="cap-surface-summary-dot" /><strong>{ok}</strong>{t('capabilities.statusEnabled')}</span>
          <span className="cap-surface-summary-item"><span className="cap-surface-summary-dot" /><strong>{off}</strong>{t('capabilities.statusDisabled')}</span>
          <span className="cap-surface-summary-item red"><span className="cap-surface-summary-dot" /><strong>{fail}</strong>{t('capabilities.statusFailed')}</span>
        </div>
        {plugins.length === 0 ? (
          <div className="cap-surface-empty">
            <strong>{zh ? '尚未安装插件' : 'No plugins installed'}</strong>
            <p>{zh ? '切换到「插件市场」从 DSH 市场或 ClawHub 浏览并安装。' : 'Switch to Plugin market to browse and install from DSH Market or ClawHub.'}</p>
          </div>
        ) : null}
        <div className="cap-surface-grid">
          {withUniqueDrawerKeys(plugins).map(({ item: plugin, key }) => {
            const err = Boolean(plugin.err)
            const enabled = plugin.enabled ?? plugin.status === 'loaded'
            const chip = err
              ? { text: t('capabilities.statusLoadFailed'), cls: 'warn' }
              : enabled
                ? { text: t('capabilities.statusLoaded'), cls: 'good' }
                : { text: t('capabilities.statusDisabled'), cls: '' }
            const provides = [
              { label: t('capabilities.toolsProvided'), count: plugin.tools, items: plugin.toolItems ?? [] },
              { label: t('capabilities.commandsProvided'), count: plugin.commands, items: plugin.commandItems ?? [] },
              { label: t('capabilities.hooksProvided'), count: plugin.hooks, items: plugin.hookItems ?? [] },
              {
                label: t('capabilities.uiProvided'),
                count: plugin.uiItems?.length ?? (plugin.ui ? 1 : 0),
                items: plugin.uiItems ?? (plugin.ui ? [t('capabilities.provideUi')] : []),
              },
            ]
            return (
              <article
                key={key}
                className="cap-surface-card"
                data-name={plugin.name}
                tabIndex={highlight === plugin.name ? 0 : -1}
                ref={bindItem(plugin.name)}
              >
                <div className="cap-surface-card-head">
                  <div className="cap-surface-card-title">
                    <strong title={plugin.name}>{plugin.name}</strong>
                    <span>{plugin.src}</span>
                  </div>
                  <span className={`cap-surface-tag ${chip.cls}`}>{chip.text}</span>
                </div>
                <p className="cap-surface-card-desc">
                  {plugin.description ?? (plugin.src === '内置'
                    ? (zh ? 'Tarness 内置能力插件，随桌面运行时自动加载。' : 'Built-in Tarness capability plugin loaded with the desktop runtime.')
                    : (zh ? '已安装的能力插件。' : 'Installed capability plugin.'))}
                </p>
                <div className="cap-surface-provides">
                  {provides.map(row => (
                    <div className="cap-surface-provide" key={row.label}>
                      <div className="cap-surface-provide-head">
                        <span>{row.label}</span>
                        <span className="cap-surface-provide-count">{row.count}</span>
                      </div>
                      <div className="cap-surface-provide-items">
                        {row.items.length > 0
                          ? row.items.slice(0, 4).map(item => <span className="cap-surface-provide-item" key={item}>{item}</span>)
                          : <span className="cap-surface-provide-item">{t('common.none')}</span>}
                      </div>
                    </div>
                  ))}
                </div>
                {plugin.err ? <p className="cap-surface-card-error">{plugin.err}</p> : null}
                <div className="cap-surface-card-foot">
                  <span className="cap-surface-card-stat">{plugin.src}</span>
                  <div className="cap-surface-card-actions">
                    <Switch
                      on={enabled}
                      label={t('capabilities.togglePluginAria', { name: plugin.name })}
                      disabled={pluginBusy.has(plugin.name)}
                      onToggle={() => void togglePlugin(plugin)}
                    />
                    <Disabled className="btn small outline" tip={CONTRACT.plugin}>{err ? t('capabilities.viewError') : t('capabilities.details')}</Disabled>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      </section>
    )
  }

  const renderPluginMarket = () => {
    const total = market?.total
    const pageSize = market?.pageSize ?? 12
    const totalKind = market?.totalKind ?? 'unknown'
    const loadedCount = marketPlugins.length
    const numberedPagination = pluginSource === 'dsh' && totalKind === 'exact'
    const totalPages = numberedPagination && typeof total === 'number' ? Math.max(1, Math.ceil(total / pageSize)) : 1
    const pageNumbers = numberedPagination ? paginationNumbers(marketPage, totalPages) : []
    const hasNext = numberedPagination ? marketPage < totalPages : market?.nextCursor !== undefined
    const searchCapped = totalKind === 'capped'
    const showPagination = !searchCapped && (numberedPagination ? totalPages > 1 : marketPage > 1 || hasNext)
    const resultHeadParts: string[] = []
    if (searchCapped) {
      resultHeadParts.push(zh ? `显示前 ${loadedCount} 条匹配结果` : `Showing top ${loadedCount} matches`)
      if (market?.searchCapped) resultHeadParts.push(zh ? '搜索最多 100 条' : 'Search limited to 100')
    } else if (totalKind === 'exact' && typeof total === 'number') {
      resultHeadParts.push(t('capabilities.pluginMarketTotal', { count: total }))
    } else {
      resultHeadParts.push(zh ? `已加载 ${loadedCount} 个插件` : `Loaded ${loadedCount} plugins`)
      if (market?.nextCursor !== undefined) resultHeadParts.push(zh ? '还有更多' : 'more available')
    }
    if (numberedPagination) {
      if (totalPages > 1) resultHeadParts.push(zh ? `第 ${marketPage}/${totalPages} 页` : `Page ${marketPage}/${totalPages}`)
    } else if (!searchCapped) {
      resultHeadParts.push(zh ? `第 ${marketPage} 页` : `Page ${marketPage}`)
    }
    if (market?.source) resultHeadParts.push(t('capabilities.pluginMarketSource', { source: market.source }))
    const sourceName = (source: PluginMarketSource) => (source === 'dsh' ? (zh ? 'DSH 市场' : 'DSH Market') : 'ClawHub')
    const switchPluginSource = (next: PluginMarketSource) => {
      if (next === pluginSource) return
      try {
        localStorage.setItem('tarness.plugin-market.source', next)
      } catch {
        // Storage is optional.
      }
      pluginMarketCursors.current = { 1: undefined }
      setPluginSource(next)
      setMarketQuery('')
      setMarketCategory('all')
      setMarketCategories([])
      setMarketPage(1)
      setMarket(null)
      setMarketPlugins([])
    }
    const goToMarketPage = (page: number, cursor?: string) => {
      void loadPluginMarket(page, true, marketQuery, pluginSource, cursor, marketCategory)
    }
    const heroDescription = pluginSource === 'dsh'
      ? (zh ? '浏览完整 DSH 插件市场索引，支持 npm 与固定提交的 Git 插件；兼容性以条目声明和安装校验为准。' : 'Browse the full DSH plugin index, including npm packages and Git plugins pinned to a commit; compatibility follows declared engines and install validation.')
      : (zh ? '浏览 ClawHub 的 OpenClaw 插件目录；安装时仍会校验 DSH 挂载清单，不兼容的插件会给出明确提示。' : 'Browse OpenClaw plugins from ClawHub. Installation still verifies the DSH bundle manifest and explains incompatible packages clearly.')
    const sourceLabel = (source: PluginMarketSource) => sourceName(source)
    const sourceHelp = (source: PluginMarketSource) => source === 'dsh' ? (zh ? '内置索引' : 'Built in') : (zh ? 'OpenClaw 插件' : 'OpenClaw plugins')
    return (
      <section className="cap-surface" aria-label={t('capabilities.pluginMarketTitle')}>
        <header className="cap-surface-hero">
          <div className="cap-surface-hero-copy">
            <div className="cap-surface-title-row">
              <h3>{t('capabilities.pluginMarketTitle')}</h3>
              <span className={`cap-surface-badge ${pluginSource}`}>{sourceName(pluginSource)}</span>
              {preview ? <span className="cap-surface-tag">{zh ? '演示' : 'Demo'}</span> : null}
            </div>
            <p className="cap-surface-desc">{heroDescription}</p>
          </div>
          <div className="cap-surface-source-switch" role="tablist" aria-label={zh ? '插件市场来源' : 'Plugin market source'}>
            <button
              type="button"
              role="tab"
              aria-selected={pluginSource === 'dsh'}
              className={`cap-surface-source-option${pluginSource === 'dsh' ? ' active' : ''}`}
              onClick={() => switchPluginSource('dsh')}
            >
              <span className="cap-surface-source-title">DSH 市场</span>
              <span className="cap-surface-source-hint">{zh ? '内置索引' : 'Built in'}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={pluginSource === 'clawhub'}
              className={`cap-surface-source-option${pluginSource === 'clawhub' ? ' active' : ''}`}
              onClick={() => switchPluginSource('clawhub')}
            >
              <span className="cap-surface-source-title">ClawHub</span>
              <span className="cap-surface-source-hint">{zh ? 'OpenClaw 插件' : 'OpenClaw plugins'}</span>
            </button>
          </div>
          <div className="cap-surface-hero-status">
            <span className={`cap-surface-status-dot ${market?.unavailableReason === undefined ? 'online' : 'offline'}`} aria-hidden="true" />
            <span className="cap-surface-status-text">{pluginSource === 'dsh' ? (zh ? 'DSH 索引' : 'DSH index') : market?.source ?? 'clawhub.ai'}</span>
            <button
              type="button"
              className="btn small outline"
              disabled={marketLoading}
              onClick={() => goToMarketPage(marketPage, pluginMarketCursors.current[marketPage])}
            >
              {zh ? '刷新' : 'Refresh'}
            </button>
          </div>
        </header>

        <div className="cap-surface-browse">
          <div className="cap-surface-searchbar">
            <input
              className="input cap-surface-search-input"
              type="search"
              value={marketQuery}
              onChange={(event) => {
                setMarketQuery(event.target.value)
                setMarketPage(1)
                pluginMarketCursors.current = { 1: undefined }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') goToMarketPage(1)
              }}
              placeholder={t('capabilities.pluginMarketSearch')}
              aria-label={t('capabilities.pluginMarketSearch')}
            />
            <button type="button" className="btn small primary" disabled={marketLoading} onClick={() => goToMarketPage(1)}>
              {zh ? '搜索' : 'Search'}
            </button>
            <button
              type="button"
              className="btn small outline"
              disabled={marketLoading}
              onClick={() => {
                setMarketQuery('')
                setMarketCategory('all')
                setMarketPage(1)
                pluginMarketCursors.current = { 1: undefined }
                void loadPluginMarket(1, true, '', pluginSource, undefined, 'all')
              }}
            >
              {zh ? '浏览全部' : 'Browse all'}
            </button>
          </div>

          {marketCategories.length > 0 ? (
            <div className="cap-surface-category-row" role="group" aria-label={zh ? '插件分类' : 'Plugin categories'}>
              <button
                type="button"
                className={`cap-surface-category-chip${marketCategory === 'all' ? ' active' : ''}`}
                onClick={() => {
                  setMarketCategory('all')
                  setMarketPage(1)
                  pluginMarketCursors.current = { 1: undefined }
                }}
              >
                {zh ? '全部' : 'All'}
              </button>
              {marketCategories.map(category => (
                <button
                  key={category.id}
                  type="button"
                  className={`cap-surface-category-chip${marketCategory === category.id ? ' active' : ''}`}
                  onClick={() => {
                    setMarketCategory(category.id)
                    setMarketPage(1)
                    pluginMarketCursors.current = { 1: undefined }
                  }}
                >
                  {category.id}{typeof category.count === 'number' ? ` (${category.count})` : ''}
                </button>
              ))}
            </div>
          ) : null}

          {market?.source || market ? (
            <div className="cap-surface-result-head">
              <span className="cap-surface-result-count">
                {resultHeadParts.join(' · ')}
              </span>
            </div>
          ) : null}

          {market?.unavailableReason ? (
            <div className="cap-surface-error-banner" role="alert">
              <span>{market.unavailableReason}</span>
              <button type="button" className="btn small outline" disabled={marketLoading} onClick={() => goToMarketPage(1)}>
                {zh ? '重新加载' : 'Retry'}
              </button>
            </div>
          ) : null}

          {marketLoading && marketPlugins.length === 0 ? (
            <div className="cap-surface-loading" role="status">
              <span className="cap-surface-spinner" aria-hidden="true" />
              <span>{t('capabilities.pluginMarketLoading')}</span>
            </div>
          ) : null}

          {!marketLoading && marketPlugins.length === 0 && market?.unavailableReason === undefined ? (
            <div className="cap-surface-empty" role="status">
              <strong>{t('capabilities.pluginMarketEmpty')}</strong>
              <p>{zh ? '换个关键词或分类试试，或切换到另一个插件市场来源。' : 'Try another keyword or category, or switch to the other plugin market source.'}</p>
              {marketQuery || marketCategory !== 'all' ? (
                <button
                  type="button"
                  className="btn small outline"
                  onClick={() => {
                    setMarketQuery('')
                    setMarketCategory('all')
                    setMarketPage(1)
                    pluginMarketCursors.current = { 1: undefined }
                  }}
                >
                  {zh ? '清空筛选' : 'Clear filters'}
                </button>
              ) : null}
            </div>
          ) : null}

          {marketPlugins.length > 0 ? (
            <div className="cap-surface-grid">
              {marketPlugins.map((plugin) => {
                const pluginSourceForEntry = plugin.source ?? pluginSource
                const metaParts = [
                  plugin.author ? (plugin.author.startsWith('@') ? plugin.author : `@${plugin.author}`) : undefined,
                  plugin.category,
                  plugin.version ? `v${plugin.version}` : undefined,
                ].filter((value): value is string => typeof value === 'string' && value.length > 0)
                return (
                  <article className="cap-surface-card" key={`${pluginSourceForEntry}:${plugin.name}`} data-name={plugin.name}>
                    <div className="cap-surface-card-head">
                      <div className="cap-surface-card-title">
                        <strong title={plugin.name}>{plugin.title ?? plugin.name}</strong>
                        <span>{metaParts.join(' · ') || plugin.name}</span>
                      </div>
                      <span className={`cap-surface-source-tag ${pluginSourceForEntry}`}>{sourceLabel(pluginSourceForEntry)}</span>
                    </div>
                    <p className="cap-surface-card-desc">{plugin.description ?? (zh ? '暂无简介' : 'No description')}</p>
                    <div className="cap-surface-card-tags">
                      {plugin.title && plugin.title !== plugin.name ? <span className="cap-surface-tag">{plugin.name}</span> : null}
                      <span className="cap-surface-tag">
                        {plugin.sourceKind === 'git' ? (zh ? 'Git · 固定提交' : 'Git · pinned commit') : 'npm'}
                      </span>
                      {plugin.family ? (
                        <span className="cap-surface-tag">
                          {plugin.family === 'code-plugin' ? (zh ? '代码插件' : 'Code plugin') : (zh ? '组合插件' : 'Bundle plugin')}
                        </span>
                      ) : null}
                      {plugin.dshCompatible === false ? <span className="cap-surface-tag">{zh ? '未声明 dsh 兼容' : 'No dsh engine declared'}</span> : null}
                      {plugin.official ? <span className="cap-surface-tag good">{zh ? '官方' : 'Official'}</span> : null}
                      {plugin.labels.includes('install-verified') ? <span className="cap-surface-tag good">{zh ? '已验证安装' : 'install-verified'}</span> : null}
                      {plugin.installed ? <span className="cap-surface-tag good">{t('capabilities.pluginMarketInstalled')}</span> : null}
                    </div>
                    <div className="cap-surface-card-foot">
                      <span className="cap-surface-card-stat">
                        {plugin.installable === false
                          ? (plugin.installUnavailableReason ?? (zh ? '当前不可安装' : 'Unavailable to install'))
                          : typeof plugin.downloads === 'number'
                            ? `${plugin.downloads.toLocaleString()} ${zh ? '次下载' : 'downloads'}`
                            : sourceHelp(pluginSourceForEntry)}
                      </span>
                      {plugin.installed ? null : (
                        <button
                          type="button"
                          className="btn small primary"
                          disabled={pluginInstallBusy !== null || plugin.installable === false}
                          title={plugin.installUnavailableReason}
                          onClick={() => void installMarketPlugin(plugin)}
                        >
                          {pluginInstallBusy === plugin.name
                            ? t('capabilities.pluginMarketInstalling')
                            : plugin.installable === false
                              ? (zh ? '不可安装' : 'Unavailable')
                              : t('capabilities.pluginMarketInstall')}
                        </button>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          ) : null}

          {showPagination ? (
            <div className="cap-surface-pagination" role="navigation" aria-label={zh ? '插件市场分页' : 'Plugin market pages'}>
              <button
                type="button"
                className="cap-surface-page-btn"
                disabled={marketLoading || marketPage <= 1}
                onClick={() => goToMarketPage(marketPage - 1, pluginMarketCursors.current[marketPage - 1])}
              >
                {zh ? '上一页' : 'Previous'}
              </button>
              {numberedPagination ? pageNumbers.map(pageNumber => (
                <button
                  key={pageNumber}
                  type="button"
                  className={`cap-surface-page-btn${pageNumber === marketPage ? ' active' : ''}`}
                  disabled={marketLoading}
                  onClick={() => goToMarketPage(pageNumber, pluginMarketCursors.current[pageNumber])}
                >
                  {pageNumber}
                </button>
              )) : null}
              <button
                type="button"
                className="cap-surface-page-btn"
                disabled={marketLoading || !hasNext}
                onClick={() => goToMarketPage(marketPage + 1, market?.nextCursor ?? pluginMarketCursors.current[marketPage + 1])}
              >
                {zh ? '下一页' : 'Next'}
              </button>
              <span className="cap-surface-pagination-info">{zh ? `第 ${marketPage} 页` : `Page ${marketPage}`}</span>
            </div>
          ) : null}
        </div>
      </section>
    )
  }

  const renderMcpCatalog = () => {
    const visibleCatalog = preview ? createPreviewMcpCatalog(zh) : mcpCatalog
    const installedCount = visibleCatalog.filter(entry => entry.installed).length
    const keyword = mcpCatalogQuery.trim().toLocaleLowerCase()
    const filteredCatalog = visibleCatalog.filter((entry) => {
      if (keyword.length === 0) return true
      return [entry.label, entry.description, entry.category, entry.packageName, entry.requirement]
        .filter((value): value is string => typeof value === 'string')
        .join(' ')
        .toLocaleLowerCase()
        .includes(keyword)
    })
    return (
      <section className="cap-surface" aria-label={t('capabilities.mcpCatalogView')}>
        <header className="cap-surface-hero cap-surface-hero-simple">
          <div className="cap-surface-hero-copy">
            <div className="cap-surface-title-row">
              <h3>{t('capabilities.mcpCatalogView')}</h3>
              <span className="cap-surface-badge dsh">{zh ? '官方目录' : 'Official catalog'}</span>
            </div>
            <p className="cap-surface-desc">
              {zh ? '从精选目录选择 MCP 服务器并一键安装到当前配置目录，安装后按需填写连接参数。' : 'Pick a curated MCP server and install it into the active profile; fill in connection fields when needed.'}
            </p>
          </div>
        </header>
        <div className="cap-surface-summary">
          <span className="cap-surface-summary-item"><strong>{visibleCatalog.length}</strong>{zh ? '个目录条目' : 'catalog entries'}</span>
          <span className="cap-surface-summary-item green"><span className="cap-surface-summary-dot" /><strong>{installedCount}</strong>{t('capabilities.mcpCatalogInstalled')}</span>
        </div>
        <div className="cap-surface-searchbar">
          <input
            className="input cap-surface-search-input"
            type="search"
            value={mcpCatalogQuery}
            onChange={event => setMcpCatalogQuery(event.target.value)}
            placeholder={zh ? '搜索 MCP 服务、分类或包名…' : 'Search MCP servers, categories or packages…'}
            aria-label={zh ? '搜索 MCP 目录' : 'Search MCP catalog'}
          />
          {mcpCatalogQuery ? (
            <button type="button" className="btn small outline" onClick={() => setMcpCatalogQuery('')}>
              {zh ? '清空' : 'Clear'}
            </button>
          ) : null}
        </div>
        {visibleCatalog.length === 0 ? (
          <div className="cap-surface-empty">
            <strong>{t('capabilities.mcpCatalogEmpty')}</strong>
          </div>
        ) : filteredCatalog.length === 0 ? (
          <div className="cap-surface-empty">
            <strong>{zh ? '没有匹配的 MCP 服务' : 'No matching MCP servers'}</strong>
            <p>{zh ? '换个关键词试试，或清空搜索查看全部目录。' : 'Try another keyword or clear the search to see the whole catalog.'}</p>
            <button type="button" className="btn small outline" onClick={() => setMcpCatalogQuery('')}>{zh ? '清空搜索' : 'Clear search'}</button>
          </div>
        ) : (
          <div className="cap-surface-grid">
            {filteredCatalog.map((entry) => {
              const open = catalogOpen === entry.id
              const busy = catalogBusy === entry.id
              const values = catalogForms[entry.id] ?? {}
              const canConfirm = entry.fields.every(field => !field.required || (values[field.key] ?? field.defaultValue ?? '').trim().length > 0)
              return (
                <article key={entry.id} className="cap-surface-card" data-name={entry.id}>
                  <div className="cap-surface-card-head">
                    <div className="cap-surface-card-title">
                      <strong title={entry.label}>{entry.label}</strong>
                      <span>{entry.packageName}</span>
                    </div>
                    {entry.installed
                      ? <span className="cap-surface-tag good">{t('capabilities.mcpCatalogInstalled')}</span>
                      : <span className="cap-surface-tag">{entry.category}</span>}
                  </div>
                  <p className="cap-surface-card-desc">{entry.description}</p>
                  <div className="cap-surface-card-tags">
                    <span className="cap-surface-tag">{entry.category}</span>
                    {entry.requirement ? <span className="cap-surface-tag">{entry.requirement}</span> : null}
                  </div>
                  {open && entry.fields.length > 0 ? (
                    <div className="cap-market-fields">
                      {entry.fields.map(field => (
                        <label key={field.key} className="cap-market-field">
                          <span>{field.label}{field.required ? ' *' : ''}</span>
                          <input
                            className="input"
                            type={field.secret ? 'password' : 'text'}
                            value={values[field.key] ?? ''}
                            placeholder={field.placeholder ?? field.defaultValue ?? ''}
                            autoComplete="off"
                            onChange={event => setCatalogForms(current => ({
                              ...current,
                              [entry.id]: { ...(current[entry.id] ?? {}), [field.key]: event.target.value },
                            }))}
                          />
                        </label>
                      ))}
                    </div>
                  ) : null}
                  <div className="cap-surface-card-foot">
                    <span className="cap-surface-card-stat">
                      {entry.fields.length > 0 ? (zh ? `${entry.fields.length} 项配置` : `${entry.fields.length} fields`) : (zh ? '无需额外配置' : 'No extra config')}
                    </span>
                    <div className="cap-surface-card-actions">
                      {entry.installed ? null : open ? (
                        <>
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={busy || !canConfirm}
                            onClick={() => void installCatalogMcp(entry)}
                          >
                            {busy ? t('capabilities.mcpInstalling') : t('capabilities.mcpCatalogConfirm')}
                          </button>
                          <button type="button" className="btn small outline" disabled={busy} onClick={() => setCatalogOpen(null)}>
                            {zh ? '取消' : 'Cancel'}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn small primary"
                          onClick={() => {
                            setCatalogOpen(entry.id)
                            setCatalogForms(current => ({ ...current, [entry.id]: current[entry.id] ?? {} }))
                          }}
                        >
                          {t('capabilities.mcpCatalogAdd')}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>
    )
  }

  const renderMcp = () => {
    const keyword = mcpConfigQuery.trim().toLocaleLowerCase()
    const mcpHero = (
      <header className="cap-surface-hero cap-surface-hero-simple">
        <div className="cap-surface-hero-copy">
          <div className="cap-surface-title-row">
            <h3>{zh ? 'MCP 服务器' : 'MCP servers'}</h3>
            <span className="cap-surface-badge dsh">MCP</span>
          </div>
          <p className="cap-surface-desc">
            {zh ? '管理本地与项目 MCP 服务器配置，测试连接、查看日志并切换启用状态。' : 'Manage local and project MCP server configurations, test connections, inspect logs, and toggle servers.'}
          </p>
        </div>
      </header>
    )
    const mcpSearch = (
      <div className="cap-surface-searchbar">
        <input
          className="input cap-surface-search-input"
          type="search"
          value={mcpConfigQuery}
          onChange={event => setMcpConfigQuery(event.target.value)}
          placeholder={zh ? '搜索服务器名称、传输方式或来源…' : 'Search server names, transports or sources…'}
          aria-label={zh ? '搜索 MCP 服务器' : 'Search MCP servers'}
        />
        {mcpConfigQuery ? (
          <button type="button" className="btn small outline" onClick={() => setMcpConfigQuery('')}>
            {zh ? '清空' : 'Clear'}
          </button>
        ) : null}
      </div>
    )

    if (preview) {
      const ok = mcp.filter(item => item.status === 'connected').length
      const fail = mcp.filter(item => item.status === 'error').length
      const off = mcp.length - ok - fail
      const filtered = mcp.filter(item => `${item.name} ${item.transport} ${item.last}`.toLocaleLowerCase().includes(keyword))
      return (
        <section className="cap-surface" aria-label={zh ? 'MCP 服务器' : 'MCP servers'}>
          {mcpHero}
          <div className="cap-surface-summary">
            <span className="cap-surface-summary-item"><strong>{mcp.length}</strong>{zh ? '个服务器' : 'servers'}</span>
            <span className="cap-surface-summary-item green"><span className="cap-surface-summary-dot" /><strong>{ok}</strong>{t('capabilities.statusConnected')}</span>
            <span className="cap-surface-summary-item red"><span className="cap-surface-summary-dot" /><strong>{fail}</strong>{t('capabilities.statusFailed')}</span>
            <span className="cap-surface-summary-item"><span className="cap-surface-summary-dot" /><strong>{off}</strong>{t('capabilities.statusDisconnected')}</span>
          </div>
          {mcpSearch}
          {filtered.length === 0 ? (
            <div className="cap-surface-empty">
              <strong>{zh ? '没有匹配的 MCP 服务器' : 'No matching MCP servers'}</strong>
              <p>{zh ? '换个关键词试试，或清空搜索查看全部服务器。' : 'Try another keyword or clear the search to see every server.'}</p>
              {mcpConfigQuery ? <button type="button" className="btn small outline" onClick={() => setMcpConfigQuery('')}>{zh ? '清空搜索' : 'Clear search'}</button> : null}
            </div>
          ) : (
            <div className="cap-surface-grid">
              {filtered.map((item) => {
                const tone = item.status === 'connected' ? 'good' : item.status === 'reconnecting' ? 'amber' : item.status === 'error' ? 'warn' : ''
                const isOn = item.status !== 'disabled'
                return (
                  <article
                    key={item.name}
                    className="cap-surface-card"
                    data-name={item.name}
                    tabIndex={highlight === item.name ? 0 : -1}
                    ref={bindItem(item.name)}
                  >
                    <div className="cap-surface-card-head">
                      <div className="cap-surface-card-title">
                        <strong title={item.name}>{item.name}</strong>
                        <span>{item.transport}</span>
                      </div>
                      <span className={`cap-surface-tag ${tone}`}>{t(MCP_STATUS_KEYS[item.status])}</span>
                    </div>
                    <p className="cap-surface-card-desc">{zh ? '当前会话中的 MCP 服务连接。' : 'MCP connection in the current session.'}</p>
                    <div className="cap-surface-meta">
                      <span>{t('capabilities.toolsProvided')} {item.tools}</span>
                      <span>{t('capabilities.resourcesProvided')} {item.resources}</span>
                      <span>{t('capabilities.promptsProvided')} {item.prompts}</span>
                      <span className="mono">{t('capabilities.recentCall', { time: item.last })}</span>
                      <label>{t('capabilities.instructions')} <Switch on={item.instructions !== false} label={t('capabilities.toggleInstructionsAria', { name: item.name })} onToggle={() => setPreviewMcpOverrides(current => ({ ...current, [item.name]: { ...current[item.name], instructions: item.instructions === false } }))} /></label>
                    </div>
                    <div className="cap-surface-card-foot">
                      <span className="cap-surface-card-stat">{zh ? '会话内连接' : 'Session connection'}</span>
                      <div className="cap-surface-card-actions">
                        <button type="button" className="btn small outline" aria-label={t('capabilities.testMcpAria', { name: item.name })} onClick={() => void testMcp(item)}>
                          {t('capabilities.testConnectionBtn')}
                        </button>
                        <button type="button" className="btn small outline" aria-label={t('capabilities.mcpLogsAria', { name: item.name })} onClick={() => void openMcpLogs(item)}>
                          {t('capabilities.logsBtn')}
                        </button>
                        <button type="button" className="btn small outline" aria-label={t('capabilities.refreshMcpAria', { name: item.name })} onClick={() => void refreshMcp(item)}>
                          {t('common.refresh')}
                        </button>
                        <Switch
                          on={isOn}
                          label={t('capabilities.toggleMcpAria', { name: item.name })}
                          onToggle={() => setPreviewMcpOverrides(current => ({ ...current, [item.name]: { ...current[item.name], status: togglePreviewMcp(item).status } }))}
                        />
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      )
    }

    const on = mcpServers.filter(item => item.status === 'enabled').length
    const off = mcpServers.filter(item => item.status === 'disabled').length
    const shadowed = mcpServers.filter(item => item.status === 'shadowed').length
    const filteredServers = mcpServers.filter((item) => {
      if (keyword.length === 0) return true
      return [item.name, item.description, item.transport, item.sourceLabel]
        .filter((value): value is string => typeof value === 'string')
        .join(' ')
        .toLocaleLowerCase()
        .includes(keyword)
    })
    return (
      <section className="cap-surface" aria-label={zh ? 'MCP 服务器' : 'MCP servers'}>
        {mcpHero}
        <div className="cap-surface-summary">
          <span className="cap-surface-summary-item"><strong>{mcpServers.length}</strong>{zh ? '个服务器' : 'servers'}</span>
          <span className="cap-surface-summary-item green"><span className="cap-surface-summary-dot" /><strong>{on}</strong>{t('capabilities.statusEnabled')}</span>
          <span className="cap-surface-summary-item"><span className="cap-surface-summary-dot" /><strong>{off}</strong>{t('capabilities.statusDisabled')}</span>
          <span className="cap-surface-summary-item amber"><span className="cap-surface-summary-dot" /><strong>{shadowed}</strong>{t('capabilities.statusShadowed')}</span>
        </div>
        {mcpSearch}
        {mcpServers.length === 0 ? (
          <div className="cap-surface-empty">
            <strong>{t('capabilities.noMcpConfigFound')}</strong>
          </div>
        ) : filteredServers.length === 0 ? (
          <div className="cap-surface-empty">
            <strong>{zh ? '没有匹配的 MCP 服务器' : 'No matching MCP servers'}</strong>
            <p>{zh ? '换个关键词试试，或清空搜索查看全部配置。' : 'Try another keyword or clear the search to see every configuration.'}</p>
            <button type="button" className="btn small outline" onClick={() => setMcpConfigQuery('')}>{zh ? '清空搜索' : 'Clear search'}</button>
          </div>
        ) : (
          <div className="cap-surface-grid">
            {filteredServers.map((item) => {
              const tone = item.status === 'enabled' ? 'good' : item.status === 'shadowed' ? 'amber' : ''
              const chipLabel = t(item.status === 'enabled' ? 'capabilities.statusEnabled' : item.status === 'shadowed' ? 'capabilities.statusShadowed' : 'capabilities.statusDisabled')
              const description = item.description ?? (item.name === 'tarness' ? 'Tarness 内置协作工具集，提供技能与工作区能力。' : item.name === 'tarness-database' ? '数据库结构检查、查询与性能调优工具。' : item.name === 'tarness-api' ? '接口定义解析与 HTTP 请求调试工具。' : item.name === 'tarness-design' ? '设计系统、配色方案与界面审查工具。' : '本地 MCP 服务。')
              return (
                <article
                  key={`${item.scope}:${item.name}`}
                  className="cap-surface-card"
                  data-name={item.name}
                  tabIndex={highlight === item.name ? 0 : -1}
                  ref={bindItem(item.name)}
                >
                  <div className="cap-surface-card-head">
                    <div className="cap-surface-card-title">
                      <strong title={item.name}>{item.name}</strong>
                      <span>{[item.transport, formatMcpSourceLabel(item.sourceLabel, t)].filter(Boolean).join(' · ')}</span>
                    </div>
                    <span className={`cap-surface-tag ${tone}`}>{chipLabel}</span>
                  </div>
                  <p className="cap-surface-card-desc">{description}</p>
                  <div className="cap-surface-card-tags">
                    <span className="cap-surface-tag">{item.transport}</span>
                    {formatMcpSourceLabel(item.sourceLabel, t) ? <span className="cap-surface-tag">{formatMcpSourceLabel(item.sourceLabel, t)}</span> : null}
                  </div>
                  <div className="cap-surface-meta">
                    <span>{t('capabilities.toolsProvided')} {item.lastProbe?.toolCount ?? '—'}</span>
                    <span>{t('capabilities.resourcesProvided')} —</span>
                    <span>{t('capabilities.promptsProvided')} —</span>
                    <span className="mono">
                      {item.lastProbe
                        ? (item.lastProbe.ok ? item.lastProbe.detail : t('capabilities.probeFailedDetail', { detail: item.lastProbe.detail }))
                        : t('capabilities.configInventoryNonConnected')}
                    </span>
                    <label>{t('capabilities.instructions')} <Switch on={item.instructions === true} label={t('capabilities.toggleInstructionsAria', { name: item.name })} disabled={!item.instructionsWritable || mcpBusy.has(item.name)} onToggle={() => void toggleMcpInstructions(item)} /></label>
                  </div>
                  <div className="cap-surface-card-foot">
                    <span className="cap-surface-card-stat">{t('capabilities.instructionsPolicyNote')}</span>
                    <div className="cap-surface-card-actions">
                      {item.status === 'shadowed' ? (
                        <>
                          <button type="button" className="btn small outline" disabled data-tip={CONTRACT.shadowed} aria-label={t('capabilities.testMcpAria', { name: item.name })}>{t('capabilities.testConnectionBtn')}</button>
                          <button type="button" className="btn small outline" aria-label={t('capabilities.mcpLogsAria', { name: item.name })} onClick={() => void openMcpLogs(item)}>
                            {t('capabilities.logsBtn')}
                          </button>
                          <button type="button" className="btn small outline" disabled data-tip={CONTRACT.shadowed} aria-label={t('capabilities.refreshMcpAria', { name: item.name })}>{t('common.refresh')}</button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn small outline"
                            aria-label={t('capabilities.testMcpAria', { name: item.name })}
                            disabled={mcpBusy.has(item.name)}
                            onClick={() => void testMcp(item)}
                          >
                            {t('capabilities.testConnectionBtn')}
                          </button>
                          <button type="button" className="btn small outline" aria-label={t('capabilities.mcpLogsAria', { name: item.name })} onClick={() => void openMcpLogs(item)}>
                            {t('capabilities.logsBtn')}
                          </button>
                          <button
                            type="button"
                            className="btn small outline"
                            aria-label={t('capabilities.refreshMcpAria', { name: item.name })}
                            disabled={mcpBusy.has(item.name)}
                            onClick={() => void refreshMcp(item)}
                          >
                            {t('common.refresh')}
                          </button>
                        </>
                      )}
                      <Switch
                        on={item.enabled}
                        label={t('capabilities.toggleMcpAria', { name: item.name })}
                        disabled={mcpBusy.has(item.name) || item.status === 'shadowed'}
                        onToggle={() => void toggleMcpServer(item)}
                      />
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>
    )
  }

  const renderSlash = () => {
    const ok = slash.filter(command => command.ok).length
    return (
      <>
        <Summary
          total={slash.length}
          stats={[
            { cls: 'green', n: ok, label: t('capabilities.statusAvailable') },
            { cls: 'gray', n: slash.length - ok, label: t('capabilities.statusUnavailable') },
          ]}
        />
        <div className="cap-slash-list">
          {slash.map((command) => {
            const catalog = preview ? undefined : lookupSlashCommand(slashBareName(command.name), slashCatalog, zh)
            const needsArgs = catalog !== undefined && slashNeedsArgs(catalog, '')
            const canRun = preview
              ? command.ok
              : command.ok && catalog !== undefined && onRunSlash !== undefined && !needsArgs
            const tip = preview
              ? undefined
              : !command.ok
                ? (catalog?.disabledReason ?? t('capabilities.disabledInSession'))
                : needsArgs
                  ? `${CONTRACT.slashComposer} ${command.name} …`
                  : undefined
            return (
              <div
                key={command.name}
                className="cap-slash-row"
                data-ok={String(command.ok)}
                data-name={command.name}
                tabIndex={highlight === command.name ? 0 : -1}
                ref={bindItem(command.name)}
              >
                <div className="cap-slash-name">
                  <span className="a-ic purple"><Icon name="slash" extra="sm" /></span>
                  <span className="mono">{command.name}</span>
                  <span className="muted">{command.args}</span>
                </div>
                <div className="cap-slash-desc">{command.desc}<span className="muted"> · {command.src}</span></div>
                <span className={`chip ${command.ok ? 'green' : 'gray'} sm`}>{command.ok ? t('capabilities.statusAvailable') : t('capabilities.statusUnavailable')}</span>
                {canRun ? (
                  <button className="btn small primary" type="button" onClick={() => void runSlash(command)}>
                    {t('capabilities.runBtn')}
                  </button>
                ) : (
                  <Disabled className="btn small primary" tip={tip ?? t('capabilities.cannotRunTip')}>{t('capabilities.runBtn')}</Disabled>
                )}
              </div>
            )
          })}
        </div>
      </>
    )
  }

  const [mountedTabs, setMountedTabs] = useState<ReadonlySet<CapTab>>(() => new Set([tab]))
  useEffect(() => {
    setMountedTabs(previous => (previous.has(incoming) ? previous : new Set([...previous, incoming])))
  }, [incoming])

  const tabBody = (id: CapTab) => {
    if(id==='resources')return <ResourcesPane client={client} sessionId={sessionId} available={runtimeAvailable}/>
    if (id === 'design') return <DesignModePane zh={zh} sessionId={browserSessionId ?? sessionId} onRevealBrowserPage={onRevealBrowserPage} onOpenBrowser={onOpenBrowser} />
    if (id === 'disassembler') return <DisassemblerPane initialPath={highlight || undefined} client={client} sessionId={sessionId} available={runtimeAvailable} capabilities={capabilities} visible={tab === 'disassembler'} />
    if (id === 'skills') return <>
      <WorkspaceTabs<'local' | 'learned' | 'registry'> id="cap-skills-view" label={t('skills.categoriesAria')} value={skillsView} onChange={setSkillsView} items={[
        { id: 'local', icon: 'book', label: t('skills.discovered') },
        { id: 'learned', icon: 'brain', label: t('skills.learned') },
        { id: 'registry', icon: 'package', label: t('skills.market') },
      ]} />
      <WorkspacePanel id="cap-skills-view" name="local" active={skillsView === 'local'}>
        {skillsView === 'local' ? renderSkills() : null}
      </WorkspacePanel>
      <WorkspacePanel id="cap-skills-view" name="learned" active={skillsView === 'learned'}>
        {skillsView === 'learned' ? renderSkills(true) : null}
      </WorkspacePanel>
      <WorkspacePanel id="cap-skills-view" name="registry" active={skillsView === 'registry'}>
        <SkillsharePane client={client} sessionId={sessionId} available={runtimeAvailable && supports('skillshare.status')} visible={tab === 'skills' && skillsView === 'registry'} />
      </WorkspacePanel>
    </>
    if (id === 'plugins') return <>
      <WorkspaceTabs<'installed' | 'market'> id="cap-plugins-view" label={t('capabilities.pluginsTab')} value={pluginsView} onChange={setPluginsView} items={[
        { id: 'installed', icon: 'package', label: t('capabilities.pluginsInstalledView') },
        { id: 'market', icon: 'download', label: t('capabilities.pluginsMarketView') },
      ]} />
      <WorkspacePanel id="cap-plugins-view" name="installed" active={pluginsView === 'installed'}>
        {pluginsView === 'installed' ? renderPlugins() : null}
      </WorkspacePanel>
      <WorkspacePanel id="cap-plugins-view" name="market" active={pluginsView === 'market'}>
        {pluginsView === 'market' ? renderPluginMarket() : null}
      </WorkspacePanel>
    </>
    if (id === 'mcp') return <>
      <WorkspaceTabs<'config' | 'catalog' | 'runtime'> id="cap-mcp-view" label="MCP" value={mcpView} onChange={setMcpView} items={[
        { id: 'config', icon: 'settings', label: t('capabilities.mcpConfigView') },
        { id: 'catalog', icon: 'package', label: t('capabilities.mcpCatalogView') },
        { id: 'runtime', icon: 'pulse', label: t('capabilities.mcpRuntimeView') },
      ]} />
      <WorkspacePanel id="cap-mcp-view" name="config" active={mcpView === 'config'}>{renderMcp()}</WorkspacePanel>
      <WorkspacePanel id="cap-mcp-view" name="catalog" active={mcpView === 'catalog'}>
        {mcpView === 'catalog' ? renderMcpCatalog() : null}
      </WorkspacePanel>
      <WorkspacePanel id="cap-mcp-view" name="runtime" active={mcpView === 'runtime'}>
        <McpRuntimePane client={client} sessionId={sessionId} available={runtimeAvailable && supports('mcp.runtime.status')}
          authAvailable={runtimeAvailable && supports('mcp.auth.reauth')} dynamicAvailable={runtimeAvailable && supports('mcp.runtime.mount')}
          restartAvailable={runtimeAvailable && supports('mcp.runtime.restart')} visible={tab === 'mcp' && mcpView === 'runtime'} />
      </WorkspacePanel>
    </>
    return <>
      <WorkspaceTabs<'commands'|'library'|'templates'>
        id="cap-command-view"
        label={zh ? '指令与提示词' : 'Commands and prompts'}
        value={commandsView}
        onChange={setCommandsView}
        items={[
          { id: 'commands', icon: 'slash', label: zh ? '指令' : 'Commands' },
          { id: 'library', icon: 'sparkles', label: zh ? '提示词库' : 'Prompt library' },
          { id: 'templates', icon: 'file', label: zh ? '我的模板' : 'My templates' },
        ]}
      />
      <WorkspacePanel id="cap-command-view" name="commands" active={commandsView === 'commands'}>
        {renderSlash()}
      </WorkspacePanel>
      <WorkspacePanel id="cap-command-view" name="library" active={commandsView === 'library'}>
        {tab === 'slash' && commandsView === 'library' ? (
          <PromptLibraryPane visible={tab === 'slash' && commandsView === 'library'} onInsert={onInsertPrompt} />
        ) : null}
      </WorkspacePanel>
      <WorkspacePanel id="cap-command-view" name="templates" active={commandsView === 'templates'}>
        <PromptTemplatesPane
          client={client}
          sessionId={sessionId}
          available={runtimeAvailable && supports('templates.list')}
          visible={tab === 'slash' && commandsView === 'templates'}
          onInsert={onInsertPrompt}
        />
      </WorkspacePanel>
    </>
  }

  return (
    <div className="page-wide">
      {forgetting ? <ForgetSkillDialog name={forgetting} client={client} sessionId={sessionId}
        onCancel={() => setForgetting(undefined)}
        onForgot={() => {
          if (preview) setPreviewSkillOverrides(current => ({ ...current, [forgetting]: null }))
        }}
      /> : null}
      <div className="cap-page-heading">
        <div>
          <h1>{t('capabilities.pageTitle')}</h1>
          <p className="muted small">{tab === 'disassembler' || tab === 'resources' ? (zh ? '管理技能、工具、数据库与会话资源。' : 'Manage skills, tools, databases and session resources.') : t('capabilities.pageSubtitle')}</p>
          {(preview && marks) || loadError ? (
            <p className="tiny muted">{preview && marks ? t('capabilities.previewSubtitle') : loadErrorText}</p>
          ) : null}
        </div>
        <span className="spacer" />
        {tab === 'skills' || tab === 'plugins' || tab === 'mcp' ? <div className="cap-page-actions"><button type="button" className="btn outline" onClick={() => void revealSkillRoot()}>
          <Icon name="folder" extra="sm" />{t('capabilities.openSourceDir')}
        </button>
        <button type="button" className="btn primary" onClick={() => setCreateDialog(tab === 'skills' ? 'skill' : tab === 'plugins' ? 'plugin' : 'mcp')}>
          <Icon name="plus" extra="sm" />{tab === 'skills' ? (zh ? '创建 Skill' : 'Create Skill') : tab === 'plugins' ? (zh ? '创建插件' : 'Create Plugin') : (zh ? '创建 MCP' : 'Create MCP')}
        </button></div> : null}
      </div>
      <ToastHost
        message={mcpTesting.size > 0 ? t('capabilities.mcpTesting', { name: [...mcpTesting].join(', ') }) : typeof flash === 'string' ? flash : flash ? t(flash.key, flash.params) : null}
        sticky={mcpTesting.size > 0}
        onDismiss={() => setFlash(null)}
      />
      <div className="cap-layout">
        <SlidingTabs
          id="capSide"
          collapseAt={860}
          ariaLabel={t('capabilities.catAria')}
          value={tab}
          onChange={setTab}
          syncKey={TABS.map(([id]) => String(counts[id])).join(',')}
          items={TABS.map(([id, icon]) => ({
            id,
            icon,
            label: t(TAB_LABELS[id]),
            buttonId: `capTab-${id}`,
            panelId: `cap-${id}`,
            badge: id === 'disassembler' || id === 'resources' || id === 'design' ? null : <span className="cnt">{counts[id]}<span className="sr-only"> {t('capabilities.catItemCount', { count: counts[id] })}</span></span>,
          }))}
        />
        <div className="cap-main" id="capMain">
          <div className="cap-pane-stage" ref={stageRef}>
            {TABS.map(([id]) => {
              const active = id === incoming; const leaving = id === outgoing && outgoing !== incoming
              return <div key={id} className={tabPaneClass(tabPaneRole(id, incoming, outgoing, live), dir)}
                data-tab-pane={id} role="tabpanel" id={'cap-' + id} tabIndex={active ? 0 : -1}
                aria-labelledby={'capTab-' + id} aria-hidden={!active} inert={!active}
                style={!active && !leaving ? { display: 'none' } : undefined}>
                {active || leaving || mountedTabs.has(id) ? tabBody(id) : null}
              </div>
            })}
          </div>
        </div>
      </div>
      {createDialog ? (
        <CapabilityCreateDialog
          kind={createDialog}
          client={client}
          preview={preview}
          onClose={() => setCreateDialog(null)}
          onCreated={(message) => {
            toast(message ?? (zh ? '创建成功' : 'Created'))
            void refresh()
          }}
          onAiCreate={onInsertPrompt}
        />
      ) : null}
      {mcpLogs ? createPortal(
        <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={() => setMcpLogs(null)}>
          <section
            className="modal create-project-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="capMcpLogTitle"
            onMouseDown={event => event.stopPropagation()}
          >
            <div className="create-project-head">
              <div>
                <span className="create-project-kicker">MCP</span>
                <h2 id="capMcpLogTitle">{t('capabilities.mcpLogTitle', { name: mcpLogs.name })}</h2>
              </div>
              <button type="button" className="icon-btn" aria-label={t('capabilities.closeLog')} onClick={() => setMcpLogs(null)}>
                <Icon name="x" />
              </button>
            </div>
            <div className="create-project-body">
              {mcpLogs.lines.length === 0 ? (
                <p className="muted">{mcpLogs.emptyReason ?? t('capabilities.noLogsYet')}</p>
              ) : (
                <pre className="cap-log-body mono">{mcpLogs.lines.join('\n')}</pre>
              )}
            </div>
            <div className="create-project-foot">
              <button type="button" className="btn outline" onClick={() => setMcpLogs(null)}>{t('capabilities.closeLog')}</button>
            </div>
          </section>
        </div>,
        document.body,
      ) : null}
    </div>
  )
}

function togglePreviewMcp(item: PreviewMcp): PreviewMcp {
  if (item.status === 'disabled') return { ...item, status: 'connected' }
  return { ...item, status: 'disabled' }
}
