import { describe, expect, it } from 'vitest'

import { chipIconName, chipPayload, parseChipPayload } from './ingest'
import { mentionCategory } from './mentionScopes'
import { serializeChip } from './serialize'
import type { ComposerChip, MentionCandidate } from './types'

const canvasChip: ComposerChip = {
  id: 'chip-canvas',
  kind: 'canvas',
  label: '分镜画布',
  name: 'p1',
  canvasId: 'p1',
  canvasTitle: '分镜画布',
}

describe('画布引用芯片', () => {
  it('序列化为 Runtime 可读的画布引用并保留 id', () => {
    expect(serializeChip(canvasChip)).toBe('@canvas:p1')
    expect(chipIconName('canvas')).toBe('image')
  })

  it('复制粘贴 payload 往返保留画布 id 与标题', () => {
    const parsed = parseChipPayload(chipPayload(canvasChip))
    expect(parsed).toMatchObject({ kind: 'canvas', label: '分镜画布', name: 'p1', canvasId: 'p1', canvasTitle: '分镜画布' })
  })

  it('@ 菜单将画布候选归入独立分组', () => {
    const candidate: MentionCandidate = { kind: 'canvas', id: 'canvas:p1', label: '分镜画布', canvasId: 'p1' }
    expect(mentionCategory(candidate)).toBe('canvas')
  })
})