/**
 * MCP server exposing Tarness resources to external engines.
 *
 * Every tool name carries the `tarness_` prefix so a host connected to several
 * MCP servers can tell Tarness tools apart. Read tools return JSON text; Team
 * task tools persist through the supplied sources.
 *
 * @module @tarness/dsh-mcp-server-tarness/server
 */

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { TarnessMcpSources } from './types.ts'

/** Prefix every tool exposed by this server carries. */
export const TARNESS_TOOL_PREFIX = 'tarness_'

/** Names of every tool registered by the Tarness MCP server. */
export const TARNESS_MCP_TOOL_NAMES = [
  'tarness_list_skills',
  'tarness_read_skill',
  'tarness_list_canvases',
  'tarness_read_canvas',
  'tarness_list_team_tasks',
  'tarness_create_team_task',
  'tarness_update_team_task',
] as const

const taskStatus = z.enum(['pending', 'in_progress', 'completed', 'blocked'])

function jsonResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

async function guarded<T>(work: () => Promise<T> | T): Promise<CallToolResult> {
  try {
    return jsonResult(await work())
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error))
  }
}

/**
 * Build the Tarness MCP server over a source implementation.
 * @param sources - skills, canvases, and Team task board backing store.
 * @returns an MCP server with `tarness_`-prefixed tools registered.
 */
export function createTarnessMcpServer(sources: TarnessMcpSources): McpServer {
  const server = new McpServer(
    { name: 'tarness', version: '0.2.3-alpha.4' },
    { capabilities: { tools: { listChanged: false } } },
  )

  server.registerTool('tarness_list_skills', {
    title: 'List Tarness skills',
    description: 'List Tarness skills available to this workspace.',
    inputSchema: z.object({}),
  }, async () => guarded(() => sources.listSkills()))

  server.registerTool('tarness_read_skill', {
    title: 'Read Tarness skill',
    description: 'Read one Tarness skill by id.',
    inputSchema: z.object({ id: z.string().describe('Skill id from tarness_list_skills') }),
  }, async ({ id }) => guarded(async () => {
    const skill = await sources.readSkill(id)
    if (skill === undefined) throw new Error(`skill "${id}" not found`)
    return skill
  }))

  server.registerTool('tarness_list_canvases', {
    title: 'List Tarness canvases',
    description: 'List Tarness canvas documents available to this workspace.',
    inputSchema: z.object({}),
  }, async () => guarded(() => sources.listCanvases()))

  server.registerTool('tarness_read_canvas', {
    title: 'Read Tarness canvas',
    description: 'Read one Tarness canvas document by id.',
    inputSchema: z.object({ id: z.string().describe('Canvas id from tarness_list_canvases') }),
  }, async ({ id }) => guarded(async () => {
    const canvas = await sources.readCanvas(id)
    if (canvas === undefined) throw new Error(`canvas "${id}" not found`)
    return canvas
  }))

  server.registerTool('tarness_list_team_tasks', {
    title: 'List Team tasks',
    description: 'List tasks on the Tarness Team task board, optionally filtered by status.',
    inputSchema: z.object({ status: taskStatus.optional().describe('Only return tasks in this status') }),
  }, async ({ status }) => guarded(async () => {
    const tasks = await sources.listTeamTasks()
    return status === undefined ? tasks : tasks.filter(task => task.status === status)
  }))

  server.registerTool('tarness_create_team_task', {
    title: 'Create Team task',
    description: 'Create one task on the Tarness Team task board.',
    inputSchema: z.object({
      title: z.string().describe('Short task title'),
      description: z.string().optional().describe('Task details'),
      status: taskStatus.optional().describe('Initial status; defaults to pending'),
      owner: z.string().optional().describe('Team member assigned to the task'),
    }),
  }, async input => guarded(() => sources.createTeamTask({
    title: input.title,
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.owner === undefined ? {} : { owner: input.owner }),
  })))

  server.registerTool('tarness_update_team_task', {
    title: 'Update Team task',
    description: 'Update fields of an existing Tarness Team task.',
    inputSchema: z.object({
      id: z.string().describe('Task id from tarness_list_team_tasks'),
      title: z.string().optional(),
      description: z.string().optional(),
      status: taskStatus.optional(),
      owner: z.string().optional(),
    }),
  }, async input => guarded(async () => {
    const task = await sources.updateTeamTask(input.id, {
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.owner === undefined ? {} : { owner: input.owner }),
    })
    if (task === undefined) throw new Error(`task "${input.id}" not found`)
    return task
  }))

  return server
}
