import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '../i18n'
import { WorkspaceContext } from '../conversationWorkspace/Context'
import type { ConversationWorkspaceStore } from '../conversationWorkspace/store'
import { CanvasTopbar, type CanvasTopbarProps } from './CanvasTopbar'

function makeProps(overrides: Partial<CanvasTopbarProps> = {}): CanvasTopbarProps {
  const state = {
    route: 'canvas',
    model: {
      workspaces: {
        activeWorkspaceId: 'w1',
        workspaces: [
          { workspaceId: 'w1', name: '工作区项目', active: true },
          { workspaceId: 'w2', name: '另一个项目', active: false },
        ],
      },
    },
  } as unknown as CanvasTopbarProps['state']
  const chrome = {
    theme: 'dark',
    onToggleTheme: vi.fn(),
    onSelectProject: vi.fn(),
    projectShellUnavailable: 'disabled',
    projectShellAction: null,
    onOpenProjectInEditor: vi.fn(),
    onOpenProjectDirectory: vi.fn(),
    onOpenTerminalPanel: vi.fn(),
  } as unknown as CanvasTopbarProps['chrome']
  return {
    state,
    chrome,
    onRoute: vi.fn(),
    onCanvasCommand: vi.fn(),
    onOpenConversation: vi.fn(),
    onNewConversation: vi.fn(),
    onOpenWorkbench: vi.fn(),
    onCloseCanvas: vi.fn(),
    canFloat: true,
    onPinMode: vi.fn(),
    ...overrides,
  }
}

function renderTopbar(overrides: Partial<CanvasTopbarProps> = {}) {
  const props = makeProps(overrides)
  const view = render(
    <I18nProvider forcedLanguage="zh">
      <CanvasTopbar {...props} />
    </I18nProvider>,
  )
  return { ...view, props }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('CanvasTopbar', () => {
  it('显示当前画布标签、对话窗口按钮与主题/主页按钮', () => {
    const { props } = renderTopbar()
    expect(screen.getByRole('tab', { name: /无限画布/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '对话窗口' }))
    expect(props.onOpenConversation).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '切换主题' }))
    expect(props.chrome.onToggleTheme).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '首页' }))
    expect(props.onRoute).toHaveBeenCalledWith('home')
  })

  it('提供画布窗口 Pin 菜单并在主窗口/独立窗口/置顶之间选择', () => {
    const { props } = renderTopbar()
    fireEvent.click(screen.getByRole('button', { name: '画布窗口' }))
    expect(screen.getByRole('menuitem', { name: '主窗口' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '独立窗口（不固定）' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: '独立窗口（不固定）' }))
    expect(props.onPinMode).toHaveBeenCalledWith('window')

    fireEvent.click(screen.getByRole('button', { name: '画布窗口' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '独立窗口并置顶' }))
    expect(props.onPinMode).toHaveBeenLastCalledWith('topmost')
  })

  it('桌面桥不可用时禁用独立窗口 Pin 项', () => {
    renderTopbar({ canFloat: false })
    fireEvent.click(screen.getByRole('button', { name: '画布窗口' }))
    expect((screen.getByRole('menuitem', { name: '独立窗口（不固定）' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('menuitem', { name: '独立窗口并置顶' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('menuitem', { name: '主窗口' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('独立窗口变体在没有工作区上下文时回退标题，但仍保留对话/项目入口', () => {
    renderTopbar({ variant: 'native', placement: 'native', topmost: true })
    expect(screen.queryByRole('tab', { name: /无限画布/ })).toBeNull()
    expect(screen.getByRole('button', { name: '对话窗口' })).toBeTruthy()
    expect(document.querySelector('.canvas-topbar-crumb button')).toBeTruthy()
  })

  it('独立窗口变体在有工作区上下文时渲染与主窗口一致的标签条与新建入口', () => {
    const noop = () => () => {}
    const layout = { documents: [] }
    const managerSnapshot = { records: [] }
    const store = {
      subscribe: noop,
      getSnapshot: () => layout,
      hosts: { subscribeTabs: noop, tabsRevision: 0 },
      manager: { getSnapshot: () => managerSnapshot },
      ensureWindowMode: vi.fn(),
      openNative: vi.fn(() => undefined),
      focus: vi.fn(),
    } as unknown as ConversationWorkspaceStore
    const props = makeProps({ variant: 'native', placement: 'native', topmost: false })
    render(
      <I18nProvider forcedLanguage="zh">
        <WorkspaceContext.Provider value={{ store, slots: {}, snapLayer: null, titleRow: null }}>
          <CanvasTopbar {...props} />
        </WorkspaceContext.Provider>
      </I18nProvider>,
    )
    expect(screen.getByRole('tab', { name: /无限画布/ }).getAttribute('aria-selected')).toBe('true')
    const add = screen.getByRole('button', { name: '新建标签' })
    fireEvent.click(add)
    fireEvent.click(screen.getByRole('menuitem', { name: '新建对话窗口' }))
    expect(props.onNewConversation).toHaveBeenCalledTimes(1)
    fireEvent.click(add)
    fireEvent.click(screen.getByRole('menuitem', { name: '新建画布项目' }))
    expect(props.onCanvasCommand).toHaveBeenCalledWith('new')
  })

  it('项目菜单可切换工作区项目并触发画布项目操作', () => {
    const { props } = renderTopbar()
    fireEvent.click(document.querySelector('.canvas-topbar-crumb button')!)
    fireEvent.click(screen.getByRole('menuitem', { name: '另一个项目' }))
    expect(props.chrome.onSelectProject).toHaveBeenCalledWith({ id: 'w2', name: '另一个项目' })
    expect(props.onRoute).not.toHaveBeenCalled()

    fireEvent.click(document.querySelector('.canvas-topbar-crumb button')!)
    fireEvent.click(screen.getByRole('menuitem', { name: '选择已有画布' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '打开画布库' }))
    expect(props.onCanvasCommand).toHaveBeenCalledWith('choose')
  })

  it('从二级菜单打开指定项目，区分当前窗口和新窗口', async () => {
    vi.stubGlobal('ompStudioCanvas', { listProjects: async () => [{ id: 'a_B-1', title: '分镜', nodeCount: 4 }] })
    const onNewCanvasWindow = vi.fn()
    const { props } = renderTopbar({ onNewCanvasWindow })
    for (const label of ['选择已有画布', '在新窗口中打开已有画布']) {
      fireEvent.click(screen.getByRole('button', { name: '新建标签' }))
      fireEvent.mouseEnter(screen.getByRole('menuitem', { name: label }))
      fireEvent.click(await screen.findByText('分镜'))
    }
    expect(props.onCanvasCommand).toHaveBeenCalledWith('project:a_B-1')
    expect(onNewCanvasWindow).toHaveBeenCalledWith('project:a_B-1')
  })

  it('新建标签菜单可新建独立对话窗口和画布项目', () => {
    const { props } = renderTopbar()
    const add = screen.getByRole('button', { name: '新建标签' })
    fireEvent.click(add)
    fireEvent.click(screen.getByRole('menuitem', { name: '新建对话窗口' }))
    expect(props.onNewConversation).toHaveBeenCalledTimes(1)

    fireEvent.click(add)
    fireEvent.click(screen.getByRole('menuitem', { name: '新建画布项目' }))
    expect(props.onCanvasCommand).toHaveBeenCalledWith('new')
  })
})
