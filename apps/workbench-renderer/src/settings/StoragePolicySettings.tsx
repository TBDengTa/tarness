/**
 * 设置 → 本地存储：聊天记录、下载文件、无限画布项目三类目录。
 * 展示实际生效目录与默认目录；更改走主进程校验、迁移与回滚逻辑。
 */

import { useCallback, useEffect, useState } from 'react'

import type { StorageCategory, StorageCategoryState, StoragePolicySnapshot } from '../../../workbench/src/storage-ipc-shared'
import { Icon } from '../icons'
import { SettingSection } from './SettingRow'
import '../canvas/canvas.css'

const CATEGORY_COPY: Record<StorageCategory, { label: string; desc: string }> = {
  defaultWorkspace: {
    label: '默认对话工作区',
    desc: '“不在项目中工作”时使用的默认文件夹。设置后可以直接在对话里让 AI 读写文件、创建 SKILL 和插件；项目菜单里的“不在项目中工作”也会切换到这个工作区。',
  },
  chatHistory: {
    label: '聊天记录',
    desc: '保存会话记录与归档。OMP 仍从原目录读取，Tarness 用受管目录链接指向你选择的位置，旧目录会保留为备份。',
  },
  downloads: {
    label: '下载文件',
    desc: '内嵌浏览器下载文件与文件保存对话框的默认位置。',
  },
  canvasProjects: {
    label: '无限画布项目',
    desc: '画布工程与素材的保存位置。切换前会先复制到新目录，画布服务随即切换；失败会自动切回原目录。',
  },
}

const CATEGORY_ORDER: readonly StorageCategory[] = ['defaultWorkspace', 'chatHistory', 'downloads', 'canvasProjects']

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export interface StoragePolicySettingsProps {
  onChanged?: (category: StorageCategory) => void
}

export function StoragePolicySettings({ onChanged }: StoragePolicySettingsProps) {
  const api = globalThis.ompStudioStorage
  const [snapshot, setSnapshot] = useState<StoragePolicySnapshot | undefined>(undefined)
  const [busy, setBusy] = useState<StorageCategory | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  const refresh = useCallback(async () => {
    if (!api) return
    try {
      const next = await api.snapshot()
      if (next) setSnapshot(next)
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [api])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const apply = useCallback(async (id: StorageCategory, action: () => Promise<StoragePolicySnapshot>) => {
    setBusy(id)
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await action()
      if (next) setSnapshot(next)
      const copy = CATEGORY_COPY[id]
      setNotice(id === 'defaultWorkspace'
        ? '默认对话工作区已更新，现在可以直接在对话中让 AI 创建 SKILL 和插件。'
        : id === 'canvasProjects'
        ? `${copy.label}已切换，画布会重新载入新位置。`
        : id === 'chatHistory'
          ? '聊天记录目录已切换，迁移前的内容保留在备份目录。'
          : '下载目录已更新，新的下载会保存到新位置。')
      onChanged?.(id)
      window.dispatchEvent(new CustomEvent('tarness-storage-changed', { detail: { category: id } }))
    } catch (cause) {
      setError(describeError(cause))
      await refresh()
    } finally {
      setBusy(undefined)
    }
  }, [onChanged, refresh])

  const change = useCallback(async (id: StorageCategory) => {
    if (!api) return
    setError(undefined)
    setNotice(undefined)
    try {
      const picked = await api.chooseDirectory(id)
      if (!picked) return
      await apply(id, () => api.setDirectory(id, picked))
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [api, apply])

  const reset = useCallback(async (id: StorageCategory) => {
    if (!api) return
    await apply(id, () => api.restoreDefault(id))
  }, [api, apply])

  const stateById = (id: StorageCategory): StorageCategoryState | undefined =>
    snapshot?.categories.find(category => category.id === id)

  if (!api) {
    return (
      <SettingSection title="本地存储" desc="桌面端专属能力；当前环境没有本地存储接口。">
        <div className="canvas-agent-note">请在 Tarness 桌面应用中使用本地存储设置。</div>
      </SettingSection>
    )
  }

  return (
    <SettingSection title="本地存储与工作区" desc="统一管理默认对话工作区、聊天记录、下载文件与无限画布项目的保存位置。默认对话工作区用于不选择项目时直接与 AI 对话；其他目录更改会安全迁移并保留可回退的备份，不移动模型与 MCP 配置。">
      {error ? <div className="storage-policy-alert is-error" role="alert"><Icon name="alert" extra="sm" />{error}</div> : null}
      {notice ? <div className="storage-policy-alert" role="status"><Icon name="check" extra="sm" />{notice}</div> : null}
      <div className="storage-policy-list">
        {CATEGORY_ORDER.map((id) => {
          const copy = CATEGORY_COPY[id]
          const state = stateById(id)
          const working = busy === id
          return (
            <div className="storage-policy-row" key={id} data-storage-category={id}>
              <div className="storage-policy-info">
                <div className="storage-policy-title">
                  <strong>{copy.label}</strong>
                  {state?.custom ? <span className="storage-policy-badge">自定义</span> : <span className="storage-policy-badge is-default">默认</span>}
                  {id === 'chatHistory' && state?.linked ? <span className="storage-policy-badge is-linked">目录链接</span> : null}
                  {state && !state.exists ? <span className="storage-policy-badge is-missing">目录尚未创建</span> : null}
                </div>
                <p>{copy.desc}</p>
                <code className="storage-policy-path" title={state?.path ?? ''}>{state?.path ?? '读取中…'}</code>
                {state?.custom ? <span className="storage-policy-default">默认：{state.defaultPath}</span> : null}
                {(id === 'chatHistory' || id === 'canvasProjects') && snapshot?.backups[id] ? (
                  <span className="storage-policy-default">备份目录：{snapshot.backups[id]}</span>
                ) : null}
              </div>
              <div className="storage-policy-actions">
                <button type="button" className="btn small primary" disabled={busy !== undefined} onClick={() => void change(id)}>
                  {working ? '处理中…' : '更改位置…'}
                </button>
                <button type="button" className="btn small outline" disabled={busy !== undefined || !state?.custom} onClick={() => void reset(id)}>
                  恢复默认
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </SettingSection>
  )
}