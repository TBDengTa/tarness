import { readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@tarness/cordis'
import SkillRegistry from '@tarness/dsh-skill'
import { expect, it } from 'vitest'
import * as SkillBuiltin from '../src/index.ts'

const assets = fileURLToPath(new URL('../assets/', import.meta.url))

it('registers ten bundled engineering skills with distinct descriptions and loadable bodies', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillBuiltin)
    const catalog = await ctx.skills.list()
    expect(catalog.map(skill => skill.name)).toEqual([...SkillBuiltin.SKILL_NAMES].sort())
    expect(catalog).toHaveLength(10)
    expect(new Set(catalog.map(skill => skill.description)).size).toBe(10)
    for (const skill of catalog) {
      expect(skill.description.length).toBeLessThanOrEqual(500)
      expect(skill).toMatchObject({
        source: 'bundled',
        provider: 'tarness-builtin',
        invocation: { modelInvocable: true, userInvocable: true },
      })
      const loaded = await ctx.skills.get(skill.name)
      expect(loaded?.content.length).toBeGreaterThan(120)
      expect(loaded?.resourceBase).toEqual({ kind: 'directory', path: join(assets, skill.name).split(sep).join('/') })
      const raw = await readFile(join(assets, skill.name, 'SKILL.md'), 'utf8')
      expect(raw.startsWith('---\r\n') || raw.startsWith('---\n')).toBe(true)
    }
    for (const expected of ['database-design', 'database-optimization', 'backend-api', 'backend-architecture', 'backend-security', 'frontend-ui', 'design-system', 'ui-ux-review', 'testing-strategy', 'devops-delivery']) {
      expect(SkillBuiltin.SKILL_NAMES).toContain(expected)
    }
  } finally {
    await ctx.fiber.dispose()
  }
})

it('keeps database, backend, and design guidance distinct and actionable', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillBuiltin)
    const dbDesign = (await ctx.skills.get('database-design'))!.content
    expect(dbDesign).toMatch(/范式|主键|外键|索引/u)
    const dbTune = (await ctx.skills.get('database-optimization'))!.content
    expect(dbTune).toMatch(/执行计划|EXPLAIN|索引/u)
    const api = (await ctx.skills.get('backend-api'))!.content
    expect(api).toMatch(/幂等|状态码|分页/u)
    const design = (await ctx.skills.get('design-system'))!.content
    expect(design).toMatch(/token|无障碍|对比度/u)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('rejects a non-absolute assetRoot', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SkillRegistry)
    await expect(ctx.plugin(SkillBuiltin, { assetRoot: 'relative/assets' })).rejects.toThrow(/absolute directory/u)
  } finally {
    await ctx.fiber.dispose()
  }
})
