import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import {
  createFileSources,
  createMemorySources,
  createTarnessMcpServer,
  TARNESS_MCP_TOOL_NAMES,
  TARNESS_TOOL_PREFIX,
} from '../src/index.ts'

async function connect(sources: Parameters<typeof createTarnessMcpServer>[0]) {
  const server = createTarnessMcpServer(sources)
  const client = new Client({ name: 'tarness-mcp-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return { client, close: async () => { await client.close() } }
}

function text(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? []
  return content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

describe('Tarness MCP server', () => {
  it('lists every tool with the tarness_ prefix', async () => {
    const { client, close } = await connect(createMemorySources())
    try {
      const listed = await client.listTools()
      const names = listed.tools.map(tool => tool.name)
      expect(names).toEqual([...TARNESS_MCP_TOOL_NAMES])
      for (const name of names) expect(name.startsWith(TARNESS_TOOL_PREFIX)).toBe(true)
    } finally {
      await close()
    }
  })

  it('serves skills, canvases, and Team tasks through tarness_ tools', async () => {
    const sources = createMemorySources({
      skills: [{ id: 'deploy', name: 'Deploy', description: 'Ship safely', content: '# Deploy' }],
      canvases: [{ id: 'board', title: 'Board', data: { nodes: [] } }],
    })
    const { client, close } = await connect(sources)
    try {
      const skills = await client.callTool({ name: 'tarness_list_skills', arguments: {} })
      expect(text(skills)).toContain('deploy')
      const skill = await client.callTool({ name: 'tarness_read_skill', arguments: { id: 'deploy' } })
      expect(text(skill)).toContain('# Deploy')

      const canvas = await client.callTool({ name: 'tarness_read_canvas', arguments: { id: 'board' } })
      expect(text(canvas)).toContain('Board')

      const created = await client.callTool({
        name: 'tarness_create_team_task',
        arguments: { title: 'Review PR', owner: 'reviewer' },
      })
      expect(text(created)).toContain('task-1')

      const updated = await client.callTool({
        name: 'tarness_update_team_task',
        arguments: { id: 'task-1', status: 'completed' },
      })
      expect(text(updated)).toContain('"status": "completed"')

      const filtered = await client.callTool({ name: 'tarness_list_team_tasks', arguments: { status: 'completed' } })
      expect(text(filtered)).toContain('Review PR')
      const pending = await client.callTool({ name: 'tarness_list_team_tasks', arguments: { status: 'pending' } })
      expect(text(pending)).toBe('[]')
    } finally {
      await close()
    }
  })

  it('returns tool errors for missing resources', async () => {
    const { client, close } = await connect(createMemorySources())
    try {
      const missingSkill = await client.callTool({ name: 'tarness_read_skill', arguments: { id: 'nope' } })
      expect(missingSkill.isError).toBe(true)
      const missingTask = await client.callTool({
        name: 'tarness_update_team_task',
        arguments: { id: 'task-99', status: 'completed' },
      })
      expect(missingTask.isError).toBe(true)
    } finally {
      await close()
    }
  })

  it('creates file-backed sources that read skills, canvases, and persist tasks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tarness-mcp-'))
    const skillsDir = join(root, 'skills')
    const canvasesDir = join(root, 'canvases')
    await mkdir(join(skillsDir, 'deploy'), { recursive: true })
    await mkdir(canvasesDir, { recursive: true })
    await writeFile(join(skillsDir, 'deploy', 'SKILL.md'), '---\nname: Deploy\ndescription: Ship safely\n---\n# Deploy body\n')
    await writeFile(join(canvasesDir, 'flow.json'), JSON.stringify({ title: 'Flow', nodes: [{ id: 'a' }] }))
    const boardFile = join(root, 'board.json')
    const sources = createFileSources({ skillsDirs: [skillsDir], canvasesDir, boardFile })

    const skill = await sources.readSkill('deploy')
    expect(skill).toMatchObject({ id: 'deploy', name: 'Deploy', description: 'Ship safely' })
    expect(skill?.content).toContain('# Deploy body')
    expect(await sources.readSkill('deploy/../../etc/passwd')).toBeUndefined()

    const canvas = await sources.readCanvas('flow')
    expect(canvas?.title).toBe('Flow')

    const task = await sources.createTeamTask({ title: 'First' })
    expect(task.id).toBe('task-1')
    const second = await sources.createTeamTask({ title: 'Second', status: 'in_progress' })
    expect(second.id).toBe('task-2')
    const updated = await sources.updateTeamTask('task-1', { status: 'blocked', owner: 'architect' })
    expect(updated?.status).toBe('blocked')
    expect((await sources.listTeamTasks()).map(item => item.title)).toEqual(['First', 'Second'])
  })
})
