/**
 * File-backed sources configured for the standalone stdio MCP server.
 *
 * Skills are Markdown files with optional YAML frontmatter (`SKILL.md` inside
 * a skill directory or a top-level `.md` file), canvases are JSON documents,
 * and the Team task board is one JSON file holding `{ "tasks": [...] }`.
 *
 * @module @tarness/dsh-mcp-server-tarness/file-sources
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type {
  TarnessCanvasDetail,
  TarnessCanvasSummary,
  TarnessMcpSources,
  TarnessSkillDetail,
  TarnessSkillSummary,
  TarnessTeamTask,
  TarnessTeamTaskCreateInput,
  TarnessTeamTaskPatch,
  TarnessTeamTaskStatus,
} from './types.ts'

/** Directory and file locations used by {@link createFileSources}. */
export interface FileSourcesOptions {
  /** Directories holding skill folders or Markdown files. */
  readonly skillsDirs?: readonly string[]
  /** Directory holding `.json` canvas documents. */
  readonly canvasesDir?: string
  /** JSON file holding the Team task board. */
  readonly boardFile?: string
}

function parseFrontmatter(markdown: string): { fields: Record<string, string>; body: string } {
  if (!markdown.startsWith('---')) return { fields: {}, body: markdown }
  const end = markdown.indexOf('\n---', 3)
  if (end < 0) return { fields: {}, body: markdown }
  const fields: Record<string, string> = {}
  for (const line of markdown.slice(3, end).split(/\r?\n/u)) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line.trim())
    if (match === null) continue
    const key = match[1]
    const value = match[2]
    if (key !== undefined && value !== undefined) fields[key] = value.replace(/^['"]|['"]$/gu, '')
  }
  const body = markdown.slice(end + 4).replace(/^\r?\n/u, '')
  return { fields, body }
}

async function skillFiles(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return files
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const candidate = join(dir, entry.name, 'SKILL.md')
      try {
        await readFile(candidate, 'utf8')
        files.set(entry.name, candidate)
      } catch {
        // Not every directory is a skill folder.
      }
    } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.md') {
      files.set(basename(entry.name, extname(entry.name)), join(dir, entry.name))
    }
  }
  return files
}

async function loadSkill(id: string, path: string): Promise<TarnessSkillDetail> {
  const markdown = await readFile(path, 'utf8')
  const { fields, body } = parseFrontmatter(markdown)
  return {
    id,
    name: fields.name ?? id,
    ...(fields.description === undefined ? {} : { description: fields.description }),
    content: body,
  }
}

async function boardTasks(file: string): Promise<TarnessTeamTask[]> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8')) as unknown
    const list = Array.isArray(raw) ? raw : (raw as { tasks?: unknown }).tasks
    if (!Array.isArray(list)) return []
    return list.filter((task): task is TarnessTeamTask =>
      typeof task === 'object' && task !== null
      && typeof (task as TarnessTeamTask).id === 'string'
      && typeof (task as TarnessTeamTask).title === 'string')
  } catch {
    return []
  }
}

async function writeBoard(file: string, tasks: readonly TarnessTeamTask[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify({ tasks }, null, 2)}\n`, 'utf8')
}

/**
 * Create file-backed sources for the standalone stdio server.
 * @param options - skills directories, canvas directory, and board file.
 * @returns a source implementation reading from disk.
 */
export function createFileSources(options: FileSourcesOptions): TarnessMcpSources {
  const skillsDirs = options.skillsDirs ?? []
  const canvasesDir = options.canvasesDir
  const boardFile = options.boardFile
  let skillIndex: Map<string, string> | undefined

  async function indexedSkills(): Promise<Map<string, string>> {
    if (skillIndex !== undefined) return skillIndex
    const merged = new Map<string, string>()
    for (const dir of skillsDirs) {
      for (const [id, path] of await skillFiles(dir)) merged.set(id, path)
    }
    skillIndex = merged
    return merged
  }

  async function canvasEntries(): Promise<Map<string, string>> {
    const map = new Map<string, string>()
    if (canvasesDir === undefined) return map
    try {
      for (const name of await readdir(canvasesDir)) {
        if (extname(name).toLowerCase() === '.json') map.set(basename(name, '.json'), join(canvasesDir, name))
      }
    } catch {
      return map
    }
    return map
  }

  return {
    async listSkills(): Promise<TarnessSkillSummary[]> {
      const result: TarnessSkillSummary[] = []
      for (const [id, path] of await indexedSkills()) {
        const skill = await loadSkill(id, path)
        result.push({
          id: skill.id,
          name: skill.name,
          ...(skill.description === undefined ? {} : { description: skill.description }),
        })
      }
      return result.sort((a, b) => a.id.localeCompare(b.id))
    },
    async readSkill(id: string): Promise<TarnessSkillDetail | undefined> {
      const path = (await indexedSkills()).get(id)
      return path === undefined ? undefined : loadSkill(id, path)
    },
    async listCanvases(): Promise<TarnessCanvasSummary[]> {
      const result: TarnessCanvasSummary[] = []
      for (const [id, path] of await canvasEntries()) {
        try {
          const data = JSON.parse(await readFile(path, 'utf8')) as { title?: unknown }
          result.push({
            id,
            ...(typeof data.title === 'string' ? { title: data.title } : {}),
          })
        } catch {
          result.push({ id })
        }
      }
      return result.sort((a, b) => a.id.localeCompare(b.id))
    },
    async readCanvas(id: string): Promise<TarnessCanvasDetail | undefined> {
      const path = (await canvasEntries()).get(id)
      if (path === undefined) return undefined
      const data = JSON.parse(await readFile(path, 'utf8')) as unknown
      const title = typeof data === 'object' && data !== null && typeof (data as { title?: unknown }).title === 'string'
        ? (data as { title: string }).title
        : undefined
      return { id, ...(title === undefined ? {} : { title }), data }
    },
    async listTeamTasks(): Promise<TarnessTeamTask[]> {
      return boardFile === undefined ? [] : boardTasks(boardFile)
    },
    async createTeamTask(input: TarnessTeamTaskCreateInput): Promise<TarnessTeamTask> {
      if (boardFile === undefined) throw new Error('Team task board is not configured')
      const tasks = await boardTasks(boardFile)
      const now = new Date().toISOString()
      const nextNumber = tasks.reduce((max, task) => {
        const match = /^task-(\d+)$/u.exec(task.id)
        return match === null ? max : Math.max(max, Number(match[1]))
      }, 0) + 1
      const status: TarnessTeamTaskStatus = input.status ?? 'pending'
      const task: TarnessTeamTask = {
        id: `task-${nextNumber}`,
        title: input.title,
        ...(input.description === undefined ? {} : { description: input.description }),
        status,
        ...(input.owner === undefined ? {} : { owner: input.owner }),
        createdAt: now,
        updatedAt: now,
      }
      await writeBoard(boardFile, [...tasks, task])
      return task
    },
    async updateTeamTask(id: string, patch: TarnessTeamTaskPatch): Promise<TarnessTeamTask | undefined> {
      if (boardFile === undefined) return undefined
      const tasks = await boardTasks(boardFile)
      const index = tasks.findIndex(task => task.id === id)
      if (index < 0) return undefined
      const current = tasks[index]
      if (current === undefined) return undefined
      const updated: TarnessTeamTask = {
        ...current,
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.description === undefined ? {} : { description: patch.description }),
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.owner === undefined ? {} : { owner: patch.owner }),
        updatedAt: new Date().toISOString(),
      }
      const next = [...tasks]
      next[index] = updated
      await writeBoard(boardFile, next)
      return updated
    },
  }
}
