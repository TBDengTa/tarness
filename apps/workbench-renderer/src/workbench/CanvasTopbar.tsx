/**
 * 无限画布页顶部栏：与 OMP 工作台一致的窗口标签、项目菜单、主题切换、
 * 右侧面板开关与主页入口。画布本体仍是独立 WebContentsView，顶部栏在
 * 舞台外的 React 层，不遮挡画布。
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { useConversationWorkspace } from '../conversationWorkspace/Context'
import { WindowTabStrip, useWindowTabs, type WindowTab } from '../conversationWorkspace/Tabs'
import { Icon } from '../icons'
import { useI18n } from '../i18n'
import { MenuItem } from '../menus'
import { sidebarProjectOrder } from '../sidebar/projectOrder'
import { CrumbMenu } from './menus'
import type { Route, ShellChrome, ViewState } from './types'

export type CanvasTopbarAction = 'new' | 'choose' | 'recent' | 'reload' | 'models'

export interface CanvasTopbarProps {
  state: ViewState
  chrome: ShellChrome
  onRoute: (route: Route) => void
  sideOpen: boolean
  onToggleSide: () => void
  onCanvasCommand: (action: CanvasTopbarAction) => void
  onNewConversation: () => void
  onOpenWorkbench: () => void
  onCloseCanvas: () => void
}

export function CanvasTopbar({
  state,
  chrome,
  onRoute,
  sideOpen,
  onToggleSide,
  onCanvasCommand,
  onNewConversation,
  onOpenWorkbench,
  onCloseCanvas,
}: CanvasTopbarProps) {
  const { t, resolvedLanguage } = useI18n()
  const zh = resolvedLanguage === 'zh'
  const text = (cn: string, en: string) => zh ? cn : en
  const workspace = useConversationWorkspace()
  const store = workspace?.store
  const workspaceTabs = useWindowTabs(store)
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const [addSlot, setAddSlot] = useState<HTMLElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const addMenuRef = useRef<HTMLDivElement>(null)
  const [addAnchor, setAddAnchor] = useState({ top: 0, left: 0 })

  const switchProjectOptions = useMemo(
    () => sidebarProjectOrder(state.model.workspaces),
    [state.model.workspaces],
  )
  const activeWorkspace = state.model.workspaces?.workspaces.find(workspaceItem =>
    workspaceItem.workspaceId === state.model.workspaces?.activeWorkspaceId || workspaceItem.active,
  )
  const crumbProject = activeWorkspace?.name ?? t('conversation.noProjectSelected')

  useEffect(() => {
    if (openMenu === null) return
    const close = () => setOpenMenu(null)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  useLayoutEffect(() => {
    if (openMenu !== 'canvas-add' || !addButtonRef.current) return
    const place = () => {
      const rect = addButtonRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = addMenuRef.current?.offsetWidth ?? 220
      setAddAnchor({
        top: rect.bottom + 4,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [openMenu])

  const run = (action: () => void) => {
    setOpenMenu(null)
    action()
  }

  const canvasTab: WindowTab = {
    key: 'canvas:window',
    tint: 'orange',
    minimized: false,
    title: text('无限画布', 'Infinite Canvas'),
    label: [text('无限画布', 'Infinite Canvas'), text('画布窗口', 'Canvas window')].join(' · '),
    mark: <Icon name="canvas" extra="sm" />,
    extra: null,
    closeLabel: text('关闭 无限画布', 'Close Infinite Canvas'),
    closeTip: text('关闭画布窗口', 'Close canvas window'),
    focus: () => undefined,
    close: onCloseCanvas,
  }
  const tabs: WindowTab[] = [
    ...workspaceTabs.map(tab => ({
      ...tab,
      focus: () => {
        store?.ensureWindowMode()
        tab.focus()
        onOpenWorkbench()
      },
    })),
    canvasTab,
  ]

  const projectMenu = (
    <>
      <div className="menu-label">{t('shell.switchProject')}</div>
      {switchProjectOptions.map(workspaceItem => (
        <MenuItem
          key={workspaceItem.workspaceId}
          icon="folder-open"
          current={workspaceItem.active || workspaceItem.workspaceId === state.model.workspaces?.activeWorkspaceId}
          hint={workspaceItem.active || workspaceItem.workspaceId === state.model.workspaces?.activeWorkspaceId ? t('shell.current') : undefined}
          onClick={() => run(() => chrome.onSelectProject({ id: workspaceItem.workspaceId, name: workspaceItem.name }))}
        >
          {workspaceItem.name}
        </MenuItem>
      ))}
      {switchProjectOptions.length === 0 ? (
        <MenuItem icon="folder-open" disabled title={t('shell.noProjects')}>{t('shell.noProjects')}</MenuItem>
      ) : null}
      <div className="menu-sep" />
      <div className="menu-label">{text('画布项目', 'Canvas project')}</div>
      <MenuItem icon="plus" onClick={() => run(() => onCanvasCommand('new'))}>{text('新建画布项目', 'New canvas project')}</MenuItem>
      <MenuItem icon="folder-open" onClick={() => run(() => onCanvasCommand('choose'))}>{text('选择已有画布…', 'Open existing canvas…')}</MenuItem>
      <MenuItem icon="history" onClick={() => run(() => onCanvasCommand('recent'))}>{text('最近编辑画布', 'Recent canvas')}</MenuItem>
      <MenuItem icon="refresh" onClick={() => run(() => onCanvasCommand('reload'))}>{text('重新载入画布', 'Reload canvas')}</MenuItem>
      <MenuItem icon="zap" onClick={() => run(() => onCanvasCommand('models'))}>{text('同步模型到画布', 'Sync models to canvas')}</MenuItem>
      <div className="menu-sep" />
      <MenuItem
        icon="external"
        disabled={chrome.projectShellUnavailable !== undefined || chrome.projectShellAction !== null}
        {...(chrome.projectShellUnavailable !== undefined
          ? { title: chrome.projectShellUnavailable }
          : chrome.projectShellAction === 'editor'
            ? { title: t('common.loading') }
            : {})}
        onClick={() => run(chrome.onOpenProjectInEditor)}
      >{t('shell.openInExternalEditor')}</MenuItem>
      <MenuItem icon="terminal" onClick={() => run(chrome.onOpenTerminalPanel)}>{t('shell.openInTerminal')}</MenuItem>
      <MenuItem
        icon="folder-open"
        disabled={chrome.projectShellUnavailable !== undefined || chrome.projectShellAction !== null}
        {...(chrome.projectShellUnavailable !== undefined
          ? { title: chrome.projectShellUnavailable }
          : chrome.projectShellAction === 'directory'
            ? { title: t('common.loading') }
            : {})}
        onClick={() => run(chrome.onOpenProjectDirectory)}
      >{t('shell.openProjectDirectory')}</MenuItem>
      <div className="menu-sep" />
      <MenuItem icon="home" onClick={() => run(() => onRoute('home'))}>{t('menu.projectHome')}</MenuItem>
    </>
  )

  return (
    <>
      <header className="topbar canvas-topbar">
        <nav className="tb-crumb canvas-topbar-crumb" aria-label={t('shell.currentLocation')}>
          <CrumbMenu id="canvas-project" openId={openMenu} onToggle={setOpenMenu} tip={t('shell.switchProject')} menu={projectMenu}>
            <Icon name="folder-open" extra="sm" />
            <span className="crumb-label crumb-project-label" data-tip={crumbProject}>{crumbProject}</span>
            <Icon name="chevron-d" extra="sm crumb-chevron crumb-project-chevron" />
          </CrumbMenu>
        </nav>
        <WindowTabStrip
          tabs={tabs}
          activeKey="canvas:window"
          focusableKey="canvas:window"
          label={text('窗口标签', 'Window tabs')}
          addSlot={setAddSlot}
          className="canvas-window-tabs"
        />
        <div className="tb-right">
          <button
            type="button"
            className={`icon-btn${sideOpen ? ' active' : ''}`}
            data-tip={t('menu.rightPanel')}
            aria-label={t('menu.rightPanel')}
            aria-controls="canvasRightPanel"
            aria-expanded={sideOpen}
            onClick={onToggleSide}
          ><Icon name="panel" /></button>
          <button
            type="button"
            className="icon-btn"
            data-tip={t('shell.toggleTheme')}
            aria-label={t('shell.toggleTheme')}
            onClick={chrome.onToggleTheme}
          ><Icon name={chrome.theme === 'dark' ? 'moon' : 'light'} /></button>
          <button
            type="button"
            className="icon-btn"
            data-tip={t('nav.home')}
            aria-label={t('nav.home')}
            onClick={() => onRoute('home')}
          ><Icon name="home" /></button>
        </div>
      </header>
      {addSlot ? createPortal(
        <button
          ref={addButtonRef}
          type="button"
          className="cw-tab-add canvas-tab-add"
          aria-label={text('新建标签', 'New tab')}
          data-tip={text('新建标签', 'New tab')}
          aria-haspopup="menu"
          aria-expanded={openMenu === 'canvas-add'}
          onClick={() => setOpenMenu(current => current === 'canvas-add' ? null : 'canvas-add')}
        ><Icon name="plus" extra="sm" /></button>,
        addSlot,
      ) : null}
      {openMenu === 'canvas-add' ? createPortal(
        <div
          ref={addMenuRef}
          className="menu title-menu-popover crumb-popover canvas-tab-add-menu"
          role="menu"
          aria-label={text('新建标签', 'New tab')}
          style={{ top: addAnchor.top, left: addAnchor.left }}
          onMouseDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          <div className="menu-label">{text('新建标签', 'New tab')}</div>
          <MenuItem icon="message" onClick={() => run(onNewConversation)}>{text('新建对话窗口', 'New conversation window')}</MenuItem>
          <div className="menu-sep" />
          <div className="menu-label">{text('画布项目', 'Canvas project')}</div>
          <MenuItem icon="plus" onClick={() => run(() => onCanvasCommand('new'))}>{text('新建画布项目', 'New canvas project')}</MenuItem>
          <MenuItem icon="folder-open" onClick={() => run(() => onCanvasCommand('choose'))}>{text('选择已有画布…', 'Open existing canvas…')}</MenuItem>
          <MenuItem icon="history" onClick={() => run(() => onCanvasCommand('recent'))}>{text('最近编辑画布', 'Recent canvas')}</MenuItem>
        </div>,
        document.body,
      ) : null}
    </>
  )
}