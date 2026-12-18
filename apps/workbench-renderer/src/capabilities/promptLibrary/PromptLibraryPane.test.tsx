import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../../i18n'
import { PromptLibraryPane } from './PromptLibraryPane'
import { PAGE_SIZE } from './logic'

const originalClipboard = navigator.clipboard
const writeText = vi.fn<() => Promise<void>>()

beforeEach(() => {
  writeText.mockReset()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  Object.defineProperty(navigator, 'clipboard', {
    value: originalClipboard,
    configurable: true,
  })
})

function renderPane(onInsert = vi.fn()) {
  const view = render(
    <I18nProvider forcedLanguage="zh">
      <PromptLibraryPane onInsert={onInsert} />
    </I18nProvider>,
  )
  return { ...view, onInsert }
}

describe('PromptLibraryPane', () => {
  it('shows a Chinese card grid with pagination, search and category filters', async () => {
    renderPane()
    expect(screen.getByRole('heading', { name: '提示词库' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '来源与许可' })).toBeTruthy()
    expect(document.querySelectorAll('.pl-card')).toHaveLength(PAGE_SIZE)
    expect(screen.getByText(/第 1 \/ \d+ 页/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    await waitFor(() => expect(screen.getByText(/第 2 \/ \d+ 页/)).toBeTruthy())

    const search = screen.getByLabelText('搜索提示词库')
    fireEvent.change(search, { target: { value: '50个 Nano Banana 创意提示词' } })
    await waitFor(() => expect(screen.getByText(/共 1 条/)).toBeTruthy())
    expect(document.querySelectorAll('.pl-card')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /50个 Nano Banana 创意提示词/ })).toBeTruthy()

    fireEvent.change(search, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /编程与技术/ }))
    await waitFor(() => expect(screen.getByText(/共 19[0-9] 条/)).toBeTruthy())

    fireEvent.change(search, { target: { value: '绝对不存在的关键词xyz' } })
    expect(await screen.findByText('没有找到匹配的提示词')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /清除筛选，查看全部提示词/ }))
    await waitFor(() => expect(document.querySelectorAll('.pl-card')).toHaveLength(PAGE_SIZE))
  })

  it('supports favorites, quick filters and detail variable filling with copy and insert', async () => {
    const { onInsert } = renderPane()
    const search = screen.getByLabelText('搜索提示词库')
    fireEvent.change(search, { target: { value: 'SQ3R阅读法' } })
    const card = await waitFor(() => {
      const node = document.querySelector('.pl-card')
      expect(node).toBeTruthy()
      return node as HTMLElement
    })
    fireEvent.click(within(card).getByRole('button', { name: '收藏' }))
    expect(within(card).getByRole('button', { name: '取消收藏' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /我的收藏/ }))
    await waitFor(() => expect(document.querySelectorAll('.pl-card')).toHaveLength(1))
    const quickTabs = document.querySelector('.pl-quick-tabs') as HTMLElement
    fireEvent.click(within(quickTabs).getByRole('button', { name: /全部/ }))

    fireEvent.click(within(card).getByRole('button', { name: /SQ3R阅读法/ }))
    const dialog = await screen.findByRole('dialog')
    const content = await within(dialog).findByTestId('prompt-detail-content')
    expect(content.textContent).toContain('{{你的内容或书籍名称}}')
    const field = within(dialog).getByLabelText('你的内容或书籍名称')
    fireEvent.change(field, { target: { value: '《高效能人士的七个习惯》' } })
    expect(within(dialog).getByTestId('prompt-detail-content').textContent).toContain('《高效能人士的七个习惯》')

    fireEvent.click(within(dialog).getByRole('button', { name: '复制提示词' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('《高效能人士的七个习惯》')))
    expect(await screen.findByText('已复制提示词')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '插入主对话' }))
    await waitFor(() => expect(onInsert).toHaveBeenCalledWith(expect.stringContaining('《高效能人士的七个习惯》')))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens the attribution dialog and lists source licenses', async () => {
    renderPane()
    fireEvent.click(screen.getByRole('button', { name: '来源与许可' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('来源与许可说明')).toBeTruthy()
    expect(within(dialog).getByText('StyleKit')).toBeTruthy()
    expect(within(dialog).getByText('MotionSites')).toBeTruthy()
    expect(within(dialog).getByText('ScreenBench')).toBeTruthy()
    expect(within(dialog).getAllByText('CC BY 4.0').length).toBeGreaterThan(0)
    expect(within(dialog).getByText('CC0 1.0')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭来源说明' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
