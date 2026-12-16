/**
 * In-memory source used by tests and by hosts that already hold the data.
 *
 * @module @tarness/dsh-mcp-server-tarness/memory-sources
 */

import type {
  TarnessCanvasDetail,
  TarnessMcpSources,
  TarnessSkillDetail,
  TarnessTeamTask,
  TarnessTeamTaskCreateInput,
  TarnessTeamTaskPatch,
} from './types.ts'

/** Seed data accepted by {@link createMemorySources}. */
export interface MemorySourcesSeed {
  readonly skills?: readonly TarnessSkillDetail[]
  readonly canvases?: readonly TarnessCanvasDetail[]
  readonly tasks?: readonly TarnessTeamTask[]
}

/** Create an in-memory {@link TarnessMcpSources} implementation. */
export function createMemorySources(seed: MemorySourcesSeed = {}): TarnessMcpSources {
  const skills = new Map((seed.skills ?? []).map(skill => [skill.id, skill]))
  const canvases = new Map((seed.canvases ?? []).map(canvas => [canvas.id, canvas]))
  const tasks = new Map((seed.tasks ?? []).map(task => [task.id, task]))
  let counter = tasks.size
  return {
    listSkills: () => [...skills.values()].map(({ content: _content, ...summary }) => summary),
    readSkill: id => skills.get(id),
    listCanvases: () => [...canvases.values()].map(({ data: _data, ...summary }) => summary),
    readCanvas: id => canvases.get(id),
    listTeamTasks: () => [...tasks.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    createTeamTask: (input: TarnessTeamTaskCreateInput): TarnessTeamTask => {
      counter += 1
      const now = new Date().toISOString()
      const task: TarnessTeamTask = {
        id: `task-${counter}`,
        title: input.title,
        ...(input.description === undefined ? {} : { description: input.description }),
        status: input.status ?? 'pending',
        ...(input.owner === undefined ? {} : { owner: input.owner }),
        createdAt: now,
        updatedAt: now,
      }
      tasks.set(task.id, task)
      return task
    },
    updateTeamTask: (id: string, patch: TarnessTeamTaskPatch): TarnessTeamTask | undefined => {
      const current = tasks.get(id)
      if (current === undefined) return undefined
      const updated: TarnessTeamTask = {
        ...current,
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.description === undefined ? {} : { description: patch.description }),
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.owner === undefined ? {} : { owner: patch.owner }),
        updatedAt: new Date().toISOString(),
      }
      tasks.set(id, updated)
      return updated
    },
  }
}
