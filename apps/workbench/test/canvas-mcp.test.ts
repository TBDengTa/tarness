import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  CANVAS_MCP_SERVER_NAME,
  canvasAgentDir,
  registerCanvasMcpServer,
  unregisterCanvasMcpServer,
} from '@tarness/canvas'

test('画布 MCP 使用 tarness-canvas 受管名，保留其他服务器并迁移旧回环条目', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tarness-canvas-mcp-'))
  const env = { PI_CONFIG_DIR: '.omp-test' }
  const directory = canvasAgentDir({ home: root, env })
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'mcp.json'), JSON.stringify({
    mcpServers: {
      'infinite-canvas': { type: 'http', url: 'http://127.0.0.1:17371/mcp' },
      github: { type: 'stdio', command: 'gh-mcp' },
    },
    disabledServers: ['infinite-canvas', CANVAS_MCP_SERVER_NAME, 'github'],
  }), 'utf8')

  const file = await registerCanvasMcpServer({ home: root, env, url: 'http://127.0.0.1:18888/' })
  const document = JSON.parse(await readFile(file, 'utf8')) as {
    mcpServers: Record<string, Record<string, unknown>>
    disabledServers?: string[]
  }
  assert.equal(CANVAS_MCP_SERVER_NAME, 'tarness-canvas')
  assert.equal(document.mcpServers['infinite-canvas'], undefined)
  assert.deepEqual(document.mcpServers.github, { type: 'stdio', command: 'gh-mcp' } as Record<string, unknown>)
  assert.deepEqual(document.mcpServers[CANVAS_MCP_SERVER_NAME], {
    type: 'http',
    url: 'http://127.0.0.1:18888/mcp',
    instructions: true,
    managedBy: 'tarness',
  })
  assert.deepEqual(document.disabledServers, ['github'])

  await unregisterCanvasMcpServer({ home: root, env })
  const after = JSON.parse(await readFile(file, 'utf8')) as { mcpServers: Record<string, unknown> }
  assert.deepEqual(Object.keys(after.mcpServers), ['github'])
  await rm(root, { recursive: true, force: true })
})