/** Built-in database MCP server: dialect reference, DDL generation, and SQL review. */

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { DIALECTS, generateDdl, reviewSql } from './sql.ts'

export const DATABASE_TOOL_PREFIX = 'tarness_db_'

export const DATABASE_MCP_TOOL_NAMES = [
  'tarness_db_list_dialects',
  'tarness_db_generate_ddl',
  'tarness_db_review_sql',
] as const

const dialectSchema = z.enum(['postgres', 'mysql', 'sqlite', 'sqlserver', 'oracle'])

const columnSchema = z.object({
  name: z.string().describe('Column name'),
  type: z.string().describe('Logical type: uuid, string, text, integer, bigint, boolean, timestamp, date, decimal, json, blob, etc.'),
  nullable: z.boolean().optional().describe('Whether NULL is allowed; defaults to false'),
  primaryKey: z.boolean().optional(),
  unique: z.boolean().optional(),
  default: z.string().optional().describe('Raw SQL default expression, e.g. now() or 0'),
  references: z.object({
    table: z.string(),
    column: z.string(),
    onDelete: z.enum(['CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION']).optional(),
  }).optional(),
})

const tableSchema = z.object({
  table: z.string().describe('Table name (simple identifier)'),
  columns: z.array(columnSchema).min(1),
  indexes: z.array(z.object({
    name: z.string().optional(),
    columns: z.array(z.string()).min(1),
    unique: z.boolean().optional(),
  })).optional(),
  ifNotExists: z.boolean().optional(),
})

function jsonResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

function guarded(work: () => unknown): CallToolResult {
  try {
    return jsonResult(work())
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error))
  }
}

/**
 * Build the database MCP server with deterministic offline tools.
 * @returns an MCP server with `tarness_db_` tools registered.
 */
export function createDatabaseMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'tarness-database', version: '0.2.3-alpha.4' },
    { capabilities: { tools: { listChanged: false } } },
  )

  server.registerTool('tarness_db_list_dialects', {
    title: 'List database dialects',
    description: 'Return quoting, placeholders, upsert, and JSON conventions for supported SQL dialects.',
    inputSchema: z.object({}),
  }, () => guarded(() => DIALECTS))

  server.registerTool('tarness_db_generate_ddl', {
    title: 'Generate database DDL',
    description: 'Generate CREATE TABLE and CREATE INDEX statements for a table specification, plus design warnings.',
    inputSchema: z.object({
      dialect: dialectSchema.describe('Target SQL dialect'),
      table: tableSchema,
    }),
  }, ({ dialect, table }) => guarded(() => generateDdl({
    table: table.table,
    columns: table.columns.map(column => ({
      name: column.name,
      type: column.type,
      ...(column.nullable === undefined ? {} : { nullable: column.nullable }),
      ...(column.primaryKey === undefined ? {} : { primaryKey: column.primaryKey }),
      ...(column.unique === undefined ? {} : { unique: column.unique }),
      ...(column.default === undefined ? {} : { default: column.default }),
      ...(column.references === undefined ? {} : {
        references: {
          table: column.references.table,
          column: column.references.column,
          ...(column.references.onDelete === undefined ? {} : { onDelete: column.references.onDelete }),
        },
      }),
    })),
    ...(table.indexes === undefined ? {} : {
      indexes: table.indexes.map(index => ({
        ...(index.name === undefined ? {} : { name: index.name }),
        columns: index.columns,
        ...(index.unique === undefined ? {} : { unique: index.unique }),
      })),
    }),
    ...(table.ifNotExists === undefined ? {} : { ifNotExists: table.ifNotExists }),
  }, dialect)))

  server.registerTool('tarness_db_review_sql', {
    title: 'Review SQL',
    description: 'Run deterministic static review on SQL for dangerous mutations, SELECT *, leading wildcard LIKE, and other issues.',
    inputSchema: z.object({ sql: z.string().describe('SQL text to review') }),
  }, ({ sql }) => guarded(() => reviewSql(sql)))

  return server
}
