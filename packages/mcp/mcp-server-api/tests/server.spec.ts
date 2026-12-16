import { describe, expect, it } from 'vitest'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { API_MCP_TOOL_NAMES, buildRequestSnippet, createApiMcpServer, generateMock, generateOpenApi } from '../src/index.ts'

async function connect() {
  const server = createApiMcpServer()
  const client = new Client({ name: 'tarness-api-mcp-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return { client, close: async () => { await client.close() } }
}

function text(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? []
  return content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

describe('built-in API MCP server', () => {
  it('lists tarness_api_ tools', async () => {
    const { client, close } = await connect()
    try {
      const listed = await client.listTools()
      expect(listed.tools.map(tool => tool.name)).toEqual([...API_MCP_TOOL_NAMES])
      for (const tool of listed.tools) expect(tool.name.startsWith('tarness_api_')).toBe(true)
    } finally {
      await close()
    }
  })

  it('generates an OpenAPI document and reviews endpoint design', async () => {
    const { client, close } = await connect()
    try {
      const generated = await client.callTool({
        name: 'tarness_api_generate_openapi',
        arguments: {
          title: 'Orders API',
          version: '1.0.0',
          servers: ['https://api.example.com'],
          endpoints: [{
            method: 'GET',
            path: '/orders/{id}',
            operationId: 'getOrder',
            parameters: [{ name: 'id', in: 'path', required: true }],
            responses: { '200': { description: 'Found', schema: { type: 'object', properties: { id: { type: 'string' } } } } },
          }],
        },
      })
      expect(generated.isError).not.toBe(true)
      const document = JSON.parse(text(generated)) as { openapi: string; paths: Record<string, Record<string, unknown>> }
      expect(document.openapi).toBe('3.1.0')
      expect(document.paths['/orders/{id}']?.get).toBeDefined()

      const reviewed = await client.callTool({
        name: 'tarness_api_review_design',
        arguments: { endpoints: [{ method: 'GET', path: '/Orders' }] },
      })
      const review = JSON.parse(text(reviewed)) as { passed: boolean; findings: Array<{ rule: string }> }
      expect(review.passed).toBe(true)
      expect(review.findings.map(finding => finding.rule)).toEqual(expect.arrayContaining(['path-case', 'missing-pagination']))
    } finally {
      await close()
    }
  })

  it('generates deterministic mocks and request snippets', async () => {
    const schema = {
      type: 'object',
      required: ['id', 'items'],
      properties: {
        id: { type: 'integer', minimum: 1 },
        email: { type: 'string', format: 'email' },
        items: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, total: { type: 'number' } } } },
      },
    }
    expect(generateMock(schema, { seed: 2 })).toEqual(generateMock(schema, { seed: 2 }))
    const mock = generateMock(schema, { seed: 2 }) as { id: number; email: string; items: unknown[] }
    expect(typeof mock.id).toBe('number')
    expect(mock.email).toBe('user@example.com')
    expect(Array.isArray(mock.items)).toBe(true)

    const curl = buildRequestSnippet({
      method: 'POST',
      url: 'https://api.example.com/orders',
      query: { dryRun: true },
      headers: { Authorization: 'Bearer token' },
      body: { sku: 'A-1' },
    })
    expect(curl).toContain("curl -X POST 'https://api.example.com/orders?dryRun=true'")
    expect(curl).toContain("-H 'Content-Type: application/json'")
    expect(curl).toContain('"sku":"A-1"')

    const fetchSnippet = buildRequestSnippet({ method: 'DELETE', url: '/orders/1', format: 'fetch' })
    expect(fetchSnippet).toContain('await fetch("/orders/1", {')
    const http = buildRequestSnippet({ method: 'GET', url: 'http://localhost:3000/ping?x=1', format: 'http' })
    expect(http).toContain('GET /ping?x=1 HTTP/1.1')
    expect(http).toContain('Host: localhost:3000')

    const { client, close } = await connect()
    try {
      const mocked = await client.callTool({ name: 'tarness_api_generate_mock', arguments: { schema: { type: 'string', format: 'uuid' } } })
      expect(text(mocked)).toContain('00000000-0000-4000-8000-000000000001')
      const invalid = await client.callTool({ name: 'tarness_api_generate_openapi', arguments: { title: 'Bad', version: '1', endpoints: [{ method: 'GET', path: 'nope' }] } })
      expect(invalid.isError).toBe(true)
    } finally {
      await close()
    }
  })

  it('rejects duplicate operation ids', () => {
    expect(() => generateOpenApi({
      title: 'Dup', version: '1',
      endpoints: [
        { method: 'GET', path: '/a', operationId: 'same' },
        { method: 'GET', path: '/b', operationId: 'same' },
      ],
    })).toThrow(/duplicate operationId/u)
  })
})
