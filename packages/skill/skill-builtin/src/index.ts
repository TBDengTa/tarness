/** Bundled Tarness engineering skills shipped with the desktop app. */

import { readFile } from 'node:fs/promises'
import { isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@tarness/cordis'
import z from '@tarness/schemastery'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@tarness/dsh-skill'

/** Names of the bundled engineering skills registered by this provider. */
export const SKILL_NAMES = [
  'database-design',
  'database-optimization',
  'backend-api',
  'backend-architecture',
  'backend-security',
  'frontend-ui',
  'design-system',
  'ui-ux-review',
  'testing-strategy',
  'devops-delivery',
] as const

/** Configuration for the bundled engineering skills provider. */
export interface Config {
  /** Absolute assets directory containing the skill folders; defaults to packaged assets. */
  assetRoot?: string
}

/** Validated configuration. */
export const Config: z<Config> = z.object({
  assetRoot: z.string().min(1),
})

/** Cordis plugin identity. */
export const name = 'skill-builtin'
/** Registry used by the bundled provider. */
export const inject = ['skills']

function parseSkill(raw: string, path: string): { description: string; content: string } {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (frontmatter?.[1] === undefined) throw new Error(`skill-builtin: ${path} has no YAML frontmatter`)
  const metadata = frontmatter[1]
  const descriptionLine = /^description:\s*(.*)$/mu.exec(metadata)
  const rawDescription = descriptionLine?.[1]?.trim() ?? ''
  const description = rawDescription.length >= 2 && ((rawDescription.startsWith('"') && rawDescription.endsWith('"')) || (rawDescription.startsWith("'") && rawDescription.endsWith("'")))
    ? rawDescription.slice(1, -1)
    : rawDescription
  if (description.length === 0) throw new Error(`skill-builtin: ${path} has no description`)
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}

type SkillRead =
  | { readonly kind: 'loaded'; readonly description: string; readonly content: string }
  | { readonly kind: 'failed'; readonly error: unknown; readonly persistent: boolean }

function persistentReadFailure(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Register the bundled engineering skills from `assets/<name>/SKILL.md`.
 * @param ctx - Context carrying the skill registry.
 * @param config - Resolved configuration; `assetRoot` falls back to packaged assets.
 * @throws When `assetRoot` is not absolute.
 */
export function apply(ctx: Context, config: Config): void {
  const assetRoot = config.assetRoot ?? fileURLToPath(new URL('../assets/', import.meta.url))
  if (!isAbsolute(assetRoot)) throw new Error('skill-builtin: assetRoot must be an absolute directory')
  const reportedFailures = new Map<string, string>()
  function failed(skillName: string, error: unknown, persistent: boolean): SkillRead {
    const failure = String(error)
    if (reportedFailures.get(skillName) !== failure) {
      reportedFailures.set(skillName, failure)
      ctx.logger.warn(`skill-builtin: skill "${skillName}" is unavailable: ${failure}`)
    }
    return { kind: 'failed', error, persistent }
  }
  async function readSkill(skillName: string, signal: AbortSignal | undefined): Promise<SkillRead> {
    const path = join(assetRoot, skillName, 'SKILL.md')
    let raw: string
    try {
      raw = await readFile(path, { encoding: 'utf8', signal })
    } catch (error) {
      if (signal?.aborted === true) throw error
      return failed(skillName, error, persistentReadFailure(error))
    }
    try {
      const skill = parseSkill(raw, path)
      reportedFailures.delete(skillName)
      return { kind: 'loaded', ...skill }
    } catch (error) {
      return failed(skillName, error, true)
    }
  }
  ctx.skills.registerProvider(control => ({
    name: 'tarness-builtin',
    async list(options) {
      const reads = await Promise.all(SKILL_NAMES.map(async skillName => ({ skillName, read: await readSkill(skillName, options.signal) })))
      const candidates: SkillCandidate[] = []
      for (const { skillName, read } of reads) {
        if (read.kind === 'failed') continue
        const directory = join(assetRoot, skillName)
        candidates.push({
          name: skillName,
          description: read.description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'tarness-builtin',
          source: 'bundled',
          rank: BUNDLED_SKILL_RANK,
          resourceBase: { kind: 'directory', path: directory.split(sep).join('/') },
          locator: join(directory, 'SKILL.md'),
        })
      }
      return { candidates, complete: reads.every(({ read }) => read.kind === 'loaded' || read.persistent) }
    },
    async get(candidate, options) {
      const { rank: _rank, locator: _locator, ...summary } = candidate
      const read = await readSkill(candidate.name, options.signal)
      if (read.kind === 'failed') {
        if (!read.persistent) throw read.error
        control.invalidate()
        return undefined
      }
      return { ...summary, content: read.content }
    },
  }))
}
