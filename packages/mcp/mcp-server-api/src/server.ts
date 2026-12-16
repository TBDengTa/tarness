/** Built-in API debugging MCP server: OpenAPI generation, mock data, request snippets, and review. */

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  buildRequestSnippet,
  generateMock,
  generateOpenApi,
  reviewEndpointDesign,
  type EndpointSpec,
  type ParameterSpec,
} from './openapi.ts'

export const API_TOOL_PREFIX = 'tarness_api_'

export const API_MCP_TOOL_NAMES = [
  'tarness_api_generate_openapi',
  'tarness_api_generate_mock',
  'tarness_api_request_snippet',
  'tarness_api_review_design',
] as const

const schema = z.record(z.string(), z.unknown())

const parameterSchema = z.object({
  name: z.string(),
  in: z.enum(['query', 'path', 'header', 'cookie']),
  required: z.boolean().optional(),
  description: z.string().optional(),
  schema: schema.optional(),
})

const endpointSchema = z.object({
  method: z.string().describe('HTTP method'),
  path: z.string().describe('Absolute path beginning with /'),
  summary: z.string().optional(),
  description: z.string().optional(),
  operationId: z.string().optional(),
  tags: z.array(z.string()).optional(),
  parameters: z.array(parameterSchema).optional(),
  requestBody: z.object({
    required: z.boolean().optional(),
    schema: schema.optional(),
    contentType: z.string().optional(),
  }).optional(),
  responses: z.record(z.string(), z.object({ description: z.string().optional(), schema: schema.optional() })).optional(),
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
 * Build the API debugging MCP server with deterministic offline tools.
 * @returns an MCP server with `tarness_api_` tools registered.
 */
export function createApiMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'tarness-api', version: '0.2.3-alpha.4' },
    { capabilities: { tools: { listChanged: false } } },
  )

  server.registerTool('tarness_api_generate_openapi', {
    title: 'Generate OpenAPI document',
    description: 'Generate an OpenAPI 3.1 JSON document from a concise endpoint list.',
    inputSchema: z.object({
      title: z.string(),
      version: z.string(),
      description: z.string().optional(),
      servers: z.array(z.string()).optional(),
      endpoints: z.array(endpointSchema),
    }),
  }, input => guarded(() => generateOpenApi(input as unknown as Parameters<typeof generateOpenApi>[0])))

  server.registerTool('tarness_api_generate_mock', {
    title: 'Generate mock JSON from schema',
    description: 'Generate a deterministic example JSON value from a JSON Schema subset.',
    inputSchema: z.object({
      schema,
      seed: z.number().int().optional(),
    }),
  }, ({ schema: inputSchema, seed }) => guarded(() => generateMock(inputSchema, seed === undefined ? {} : { seed })))

  server.registerTool('tarness_api_request_snippet', {
    title: 'Build HTTP request snippet',
    description: 'Build a curl, fetch, or raw HTTP request snippet for debugging an API endpoint.',
    inputSchema: z.object({
      method: z.string().optional(),
      url: z.string(),
      headers: z.record(z.string(), z.string()).optional(),
      query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
      body: z.unknown().optional(),
      format: z.enum(['curl', 'fetch', 'http']).optional(),
    }),
  }, input => guarded(() => buildRequestSnippet(input as Parameters<typeof buildRequestSnippet>[0])))

  server.registerTool('tarness_api_review_design', {
    title: 'Review API endpoint design',
    description: 'Review endpoint definitions for REST semantics, pagination, client error responses, and naming.',
    inputSchema: z.object({ endpoints: z.array(endpointSchema) }),
  }, ({ endpoints }) => guarded(() => reviewEndpointDesign(endpoints as unknown as EndpointSpec[])))

  return server
}

// Keep type-only imports referenced for declaration consumers.
export type { ParameterSpec }
