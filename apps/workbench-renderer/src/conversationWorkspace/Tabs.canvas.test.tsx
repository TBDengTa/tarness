import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { I18nProvider } from '../i18n'
import { WindowTabs } from './Tabs'
import type { WorkbenchShellBinding } from './shellBridge'
import { ConversationWorkspaceStore } from './store'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

it('窗口模式标签栏显示无限画布标签并可切换/关闭', () => {
  const store = new ConversationWorkspaceStore(localStorage)
  const onOpen = vi.fn()
  const onClose = vi.fn()
  const publish = (open: boolean, route: WorkbenchShellBinding['route']) => {
    store.shellBridge.publish({
      route,
      canvasWindow: { open, title: '无限画布', onOpen, onClose },
    } as unknown as WorkbenchShellBinding)
  }
  publish(true, 'workbench')
  render(
    <I18nProvider forcedLanguage="zh">
      <WindowTabs store={store} addSlot={() => undefined} />
    </I18nProvider>,
  )
  const tab = screen.getByRole('tab', { name: /无限画布/ })
  fireEvent.click(tab)
  expect(onOpen).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: '关闭 无限画布' }))
  expect(onClose).toHaveBeenCalledTimes(1)

  // 已在画布路由时不重复显示画布标签；窗口关闭后标签也不显示。
  act(() => publish(true, 'canvas'))
  expect(screen.queryByRole('tab', { name: /无限画布/ })).toBeNull()
  act(() => publish(false, 'workbench'))
  expect(screen.queryByRole('tab', { name: /无限画布/ })).toBeNull()
})