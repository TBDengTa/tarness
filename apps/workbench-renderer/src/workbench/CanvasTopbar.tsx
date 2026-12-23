/**
 * 无限画布顶部栏：surface 感知（主窗口或独立画布窗口均可渲染）。
 *
 * 「对话」按钮打开/聚焦独立系统对话窗口；Pin 菜单在主窗口与独立系统窗口之间切换。
 * 窗口标签栏在主窗口变体中显示，点击独立系统窗口标签只聚焦其系统窗口，不再进入应用内分屏。
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { useConversationWorkspace } from '../conversationWorkspace/Context'
import { WindowTabStrip, useWindowTabs, dragOutNativeRect, type WindowTab } from '../conversationWorkspace/Tabs'
import { canvasWindowState } from './canvasWindowState'
import { useSurfaceDocument, surfaceWindow } from '../dock/SurfaceContext'
import { Icon } from '../icons'
import { useI18n } from '../i18n'
import { CanvasProjectMenu } from '../canvas/CanvasProjectMenu'
import { MenuItem } from '../menus'
import { sidebarProjectOrder } from '../sidebar/projectOrder'
import { CrumbMenu } from './menus'
import type { Route, ShellChrome, ViewState } from './types'
import type { CanvasCommandAction } from '../canvas/canvasCommands'
import type { CanvasWindowOpenMode } from '../../../workbench/src/canvas-service-shared'

export type CanvasTopbarAction = CanvasCommandAction

export type CanvasPinMode = 'main' | 'window' | 'topmost' | 'workspace' | 'app'
export interface CanvasTopbarProps {
  state: ViewState
  chrome: ShellChrome
  onRoute: (route: Route) => void
  onCanvasCommand: (action: CanvasTopbarAction) => void
  onOpenConversation?: (() => void) | undefined
  onNewConversation?: (() => void) | undefined
  /** 新开一个独立的无限画布窗口（可同时打开多个窗口/项目）。 */
  onNewCanvasWindow?: ((mode: CanvasWindowOpenMode) => void) | undefined
  onOpenWorkbench: () => void
  onCloseCanvas: () => void
  variant?: 'main' | 'native'
  placement?: 'main' | 'native' | 'floating'
  topmost?: boolean
  canFloat?: boolean
  onPinMode?: (mode: CanvasPinMode) => void
  /** 当前顶栏所属的画布窗口 id（主画布窗口为 'canvas:main'，额外窗口为其 entry id）。 */
  windowId?: string
}

export function CanvasTopbar({
  state,
  chrome,
  onRoute,
  onCanvasCommand,
  onOpenConversation,
  onNewConversation,
  onNewCanvasWindow,
  onOpenWorkbench,
  onCloseCanvas,
  variant = 'main',
  placement = 'main',
  topmost = false,
  canFloat = false,
  onPinMode,
  windowId,
}: CanvasTopbarProps) {
  const { t, resolvedLanguage } = useI18n()
  const zh = resolvedLanguage === 'zh'
  const text = (cn: string, en: string) => zh ? cn : en
  const surfaceDocument = useSurfaceDocument()
  const surfaceView = surfaceWindow(surfaceDocument)
  const workspace = useConversationWorkspace()
  const store = workspace?.store
  const workspaceTabs = useWindowTabs(store)
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const [addSlot, setAddSlot] = useState<HTMLElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const addMenuRef = useRef<HTMLDivElement>(null)
  const [addAnchor, setAddAnchor] = useState({ top: 0, left: 0 })
  const pinButtonRef = useRef<HTMLButtonElement>(null)
  const pinMenuRef = useRef<HTMLDivElement>(null)
  const [pinAnchor, setPinAnchor] = useState({ top: 0, left: 0 })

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
    const close = (event: MouseEvent) => {
      // 点击菜单开关本身交给按钮的 click 处理，否则关闭后又被同一次点击重新打开。
      const target = event.target
      if (target instanceof Node && (pinButtonRef.current?.contains(target) || addButtonRef.current?.contains(target))) return
      setOpenMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null)
    }
    surfaceView.addEventListener('mousedown', close)
    surfaceView.addEventListener('keydown', onKey)
    return () => {
      surfaceView.removeEventListener('mousedown', close)
      surfaceView.removeEventListener('keydown', onKey)
    }
  }, [openMenu, surfaceView])

  useLayoutEffect(() => {
    if (openMenu !== 'canvas-add' || !addButtonRef.current) return
    const place = () => {
      const rect = addButtonRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = addMenuRef.current?.offsetWidth ?? 220
      setAddAnchor({
        top: rect.bottom + 4,
        left: Math.max(8, Math.min(rect.left, surfaceView.innerWidth - width - 8)),
      })
    }
    place()
    surfaceView.addEventListener('resize', place)
    return () => surfaceView.removeEventListener('resize', place)
  }, [openMenu, surfaceView])

  useLayoutEffect(() => {
    if (openMenu !== 'canvas-pin' || !pinButtonRef.current) return
    const place = () => {
      const rect = pinButtonRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = pinMenuRef.current?.offsetWidth ?? 210
      setPinAnchor({
        top: rect.bottom + 4,
        left: Math.max(8, Math.min(rect.right - width, surfaceView.innerWidth - width - 8)),
      })
    }
    place()
    surfaceView.addEventListener('resize', place)
    return () => surfaceView.removeEventListener('resize', place)
  }, [openMenu, surfaceView])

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
    focus: () => { if (placement === 'native') canvasWindowState.focusNative(windowId) },
    close: onCloseCanvas,
  }
  const tabs: WindowTab[] = [
    ...workspaceTabs.map(tab => ({
      ...tab,
      focus: () => {
        if (tab.native) {
          // 独立系统窗口标签：只聚焦对应系统窗口，不切主窗口路由，也不调用 ensureWindowMode。
          tab.focus()
          return
        }
        store?.ensureWindowMode()
        tab.focus()
        onOpenWorkbench()
      },
    })),
    canvasTab,
  ]

  const scopeId = windowId ?? 'canvas:main'
  const pinMode: CanvasPinMode = placement === 'native' ? (topmost ? 'topmost' : 'window') : 'main'
  const changePin = (mode: CanvasPinMode) => {
    if (mode === 'workspace' || mode === 'app') {
      canvasWindowState.float(scopeId, mode, chrome.selectedProject?.id ?? state.model.workspaces?.activeWorkspaceId)
      onOpenWorkbench()
    } else onPinMode?.(mode)
  }
  const pinItems: ReadonlyArray<{ mode: CanvasPinMode; label: string; icon: 'panel' | 'external' | 'pin' }> = [
    { mode: 'main', label: text('主窗口', 'Main window'), icon: 'panel' },
    { mode: 'workspace', label: text('固定在工作区', 'Pin to workspace'), icon: 'pin' },
    { mode: 'app', label: text('固定在应用', 'Pin to app'), icon: 'pin' },
    { mode: 'window', label: text('独立窗口（不固定）', 'Separate window (unpinned)'), icon: 'external' },
    { mode: 'topmost', label: text('独立窗口并置顶', 'Separate window, always on top'), icon: 'pin' },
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
      <CanvasProjectMenu onPick={mode => run(() => onCanvasCommand(mode))} />
      <MenuItem icon="history" onClick={() => run(() => onCanvasCommand('recent'))}>{text('最近编辑画布', 'Recent canvas')}</MenuItem>
      <MenuItem icon="refresh" onClick={() => run(() => onCanvasCommand('reload'))}>{text('重新载入画布', 'Reload canvas')}</MenuItem>
      <MenuItem icon="zap" onClick={() => run(() => onCanvasCommand('models'))}>{text('同步模型到画布', 'Sync models to canvas')}</MenuItem>
      <div className="menu-sep" />
      <div className="menu-label">{text('多画布窗口', 'Canvas windows')}</div>
      <MenuItem icon="external" disabled={!onNewCanvasWindow} onClick={() => run(() => onNewCanvasWindow?.('new'))}>{text('新建画布窗口（新项目）', 'New canvas window (new project)')}</MenuItem>
      {onNewCanvasWindow && <CanvasProjectMenu newWindow onPick={mode => run(() => onNewCanvasWindow(mode))} />}
      <MenuItem icon="history" disabled={!onNewCanvasWindow} onClick={() => run(() => onNewCanvasWindow?.('recent'))}>{text('新建画布窗口（最近编辑）', 'New canvas window (recent)')}</MenuItem>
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

  const pinMenu = onPinMode ? (
    <>
      <div className="menu-label">{text('画布窗口', 'Canvas window')}</div>
      {pinItems.filter(item => item.mode !== 'main' || scopeId === 'canvas:main').map(item => {
        const disabled = (item.mode === 'window' || item.mode === 'topmost') && !canFloat
        return (
          <MenuItem
            key={item.mode}
            icon={item.icon}
            current={pinMode === item.mode}
            disabled={disabled}
            title={disabled ? text('仅桌面端支持独立系统窗口', 'Separate system windows need the desktop app') : undefined}
            onClick={() => run(() => changePin(item.mode))}
          >
            {item.label}
          </MenuItem>
        )
      })}
    </>
  ) : null

  return (
    <>
      <header className={'topbar canvas-topbar canvas-topbar-' + variant}>
        <nav className="tb-crumb canvas-topbar-crumb" aria-label={t('shell.currentLocation')}>
          <CrumbMenu id="canvas-project" openId={openMenu} onToggle={setOpenMenu} tip={t('shell.switchProject')} menu={projectMenu}>
            <Icon name="folder-open" extra="sm" />
            <span className="crumb-label crumb-project-label" data-tip={crumbProject}>{crumbProject}</span>
            <Icon name="chevron-d" extra="sm crumb-chevron crumb-project-chevron" />
          </CrumbMenu>
        </nav>
        {variant === 'main' || store ? (
          <WindowTabStrip
            tabs={tabs}
            activeKey="canvas:window"
            focusableKey="canvas:window"
            label={text('窗口标签', 'Window tabs')}
            addSlot={setAddSlot}
            className="canvas-window-tabs"
            onDragOut={(tab, point) => {
              if (!canFloat) return
              const rect = dragOutNativeRect(point)
              if (tab.key === 'canvas:window') { canvasWindowState.pinNative(rect); return }
              if (tab.key.startsWith('conversation:') && store) {
                const id = tab.key.slice('conversation:'.length)
                const opened = store.openNative(id, rect)
                if (opened) store.focus(opened)
              }
            }}
          />
        ) : (
          <span className="canvas-topbar-title">{text('无限画布', 'Infinite Canvas')}</span>
        )}
        <div className="tb-right">
          <button
            type="button"
            className="icon-btn"
            data-tip={onOpenConversation ? text('对话窗口', 'Chat window') : text('当前环境不支持独立对话窗口', 'Separate chat windows need the desktop app')}
            aria-label={text('对话窗口', 'Chat window')}
            disabled={!onOpenConversation}
            onClick={() => onOpenConversation?.()}
          ><Icon name="message" /></button>
          {onNewCanvasWindow ? (
            <button
              type="button"
              className="icon-btn"
              data-tip={text('新建画布窗口（可同时打开多个画布与项目）', 'New canvas window (multiple canvases & projects)')}
              aria-label={text('新建画布窗口', 'New canvas window')}
              data-canvas-new-window=""
              onClick={() => onNewCanvasWindow('new')}
            ><Icon name="plus" /></button>
          ) : null}
          {onPinMode ? (
            <button
              ref={pinButtonRef}
              type="button"
              className={'icon-btn' + (placement === 'native' ? ' active' : '')}
              data-tip={text('画布窗口', 'Canvas window')}
              aria-label={text('画布窗口', 'Canvas window')}
              aria-haspopup="menu"
              aria-expanded={openMenu === 'canvas-pin'}
              onClick={() => setOpenMenu(current => current === 'canvas-pin' ? null : 'canvas-pin')}
            ><Icon name={placement === 'native' ? 'external' : 'pin'} /></button>
          ) : null}
          <button
            type="button"
            className="icon-btn"
            data-tip={t('shell.toggleTheme')}
            aria-label={t('shell.toggleTheme')}
            onClick={chrome.onToggleTheme}
          ><Icon name={chrome.theme === 'dark' ? 'moon' : 'light'} /></button>
          {variant === 'main' ? (
            <button
              type="button"
              className="icon-btn"
              data-tip={t('nav.home')}
              aria-label={t('nav.home')}
              onClick={() => onRoute('home')}
            ><Icon name="home" /></button>
          ) : null}
        </div>
      </header>
      {addSlot && (variant === 'main' || store) ? createPortal(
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
          <MenuItem
            icon="message"
            disabled={!onNewConversation}
            title={onNewConversation ? undefined : text('仅桌面端支持独立对话窗口', 'Separate chat windows need the desktop app')}
            onClick={() => run(() => onNewConversation?.())}
          >{text('新建对话窗口', 'New conversation window')}</MenuItem>
          <div className="menu-sep" />
          <div className="menu-label">{text('画布项目', 'Canvas project')}</div>
          <MenuItem icon="plus" onClick={() => run(() => onCanvasCommand('new'))}>{text('新建画布项目', 'New canvas project')}</MenuItem>
          <CanvasProjectMenu onPick={mode => run(() => onCanvasCommand(mode))} />
          <MenuItem icon="history" onClick={() => run(() => onCanvasCommand('recent'))}>{text('最近编辑画布', 'Recent canvas')}</MenuItem>
          {onNewCanvasWindow ? (
            <>
              <div className="menu-sep" />
              <div className="menu-label">{text('画布窗口', 'Canvas window')}</div>
              <MenuItem icon="external" onClick={() => run(() => onNewCanvasWindow('new'))}>{text('新建画布窗口', 'New canvas window')}</MenuItem>
              {onNewCanvasWindow && <CanvasProjectMenu newWindow onPick={mode => run(() => onNewCanvasWindow(mode))} />}
            </>
          ) : null}
        </div>,
        surfaceDocument.body,
      ) : null}
      {openMenu === 'canvas-pin' && pinMenu ? createPortal(
        <div
          ref={pinMenuRef}
          className="menu title-menu-popover crumb-popover canvas-pin-menu"
          role="menu"
          aria-label={text('画布窗口', 'Canvas window')}
          style={{ top: pinAnchor.top, left: pinAnchor.left }}
          onMouseDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          {pinMenu}
        </div>,
        surfaceDocument.body,
      ) : null}
    </>
  )
}
