import { describe, expect, it } from 'vitest'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { createDatabaseMcpServer, DATABASE_MCP_TOOL_NAMES, generateDdl, reviewSql } from '../src/index.ts'

async function connect() {
  const server = createDatabaseMcpServer()
  const client = new Client({ name: 'tarness-db-mcp-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return { client, close: async () => { await client.close() } }
}

function text(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? []
  return content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

describe('built-in database MCP server', () => {
  it('lists only tarness_db_ tools', async () => {
    const { client, close } = await connect()
    try {
      const listed = await client.listTools()
      expect(listed.tools.map(tool => tool.name)).toEqual([...DATABASE_MCP_TOOL_NAMES])
      for (const tool of listed.tools) expect(tool.name.startsWith('tarness_db_')).toBe(true)
    } finally {
      await close()
    }
  })

  it('generates dialect-specific DDL and returns design warnings', async () => {
    const { client, close } = await connect()
    try {
      const result = await client.callTool({
        name: 'tarness_db_generate_ddl',
        arguments: {
          dialect: 'postgres',
          table: {
            table: 'users',
            columns: [
              { name: 'id', type: 'uuid', primaryKey: true },
              { name: 'email', type: 'string', unique: true },
              { name: 'balance', type: 'float' },
              { name: 'created_at', type: 'timestamp' },
            ],
            indexes: [{ columns: ['created_at'] }],
          },
        },
      })
      expect(result.isError).not.toBe(true)
      const body = JSON.parse(text(result)) as { statements: string[]; warnings: string[] }
      expect(body.statements[0]).toContain('CREATE TABLE "users"')
      expect(body.statements[0]).toContain('"id" uuid PRIMARY KEY NOT NULL')
      expect(body.statements[0]).toContain('"balance" double precision NOT NULL')
      expect(body.statements[1]).toContain('CREATE INDEX "idx_users_created_at" ON "users" ("created_at")')
      expect(body.warnings.join(' ')).toContain('floating point')
    } finally {
      await close()
    }
  })

  it('reviews unsafe SQL and reports errors without throwing', async () => {
    const { client, close } = await connect()
    try {
      const result = await client.callTool({ name: 'tarness_db_review_sql', arguments: { sql: 'DELETE FROM users' } })
      expect(result.isError).not.toBe(true)
      const body = JSON.parse(text(result)) as { passed: boolean; findings: Array<{ rule: string; severity: string }> }
      expect(body.passed).toBe(false)
      expect(body.findings).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'unbounded-mutation', severity: 'error' })]))
      const safe = reviewSql('SELECT id, email FROM users WHERE id = $1 LIMIT 1')
      expect(safe.findings.some(finding => finding.severity === 'error')).toBe(false)
    } finally {
      await close()
    }
  })

  it('rejects invalid identifiers and supports MySQL quoting', () => {
    expect(() => generateDdl({ table: 'users; DROP TABLE x', columns: [{ name: 'id', type: 'int' }] }, 'postgres')).toThrow(/identifier/u)
    const mysql = generateDdl({ table: 'orders', columns: [{ name: 'id', type: 'bigint', primaryKey: true }, { name: 'payload', type: 'json', nullable: true }] }, 'mysql')
    expect(mysql.statements[0]).toContain('`id` bigint PRIMARY KEY NOT NULL')
    expect(mysql.statements[0]).toContain('`payload` JSON')
    expect(mysql.statements[0]).not.toContain('`payload` JSON NOT NULL')
  })
})
