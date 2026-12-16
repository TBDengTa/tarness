/** OpenAPI generation, schema mock generation, HTTP snippets, and endpoint review. */

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options'

export type JsonSchema = Record<string, unknown>

export interface ParameterSpec {
  name: string
  in: 'query' | 'path' | 'header' | 'cookie'
  required?: boolean
  description?: string
  schema?: JsonSchema
}

export interface EndpointSpec {
  method: string
  path: string
  summary?: string
  description?: string
  operationId?: string
  tags?: string[]
  parameters?: ParameterSpec[]
  requestBody?: { required?: boolean; schema?: JsonSchema; contentType?: string }
  responses?: Record<string, { description?: string; schema?: JsonSchema }>
}

export interface ApiSpec {
  title: string
  version: string
  description?: string
  servers?: string[]
  endpoints: EndpointSpec[]
}

export interface ApiReviewFinding {
  severity: 'error' | 'warning' | 'info'
  rule: string
  endpoint: string
  message: string
  suggestion: string
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const

function assertPath(path: string): void {
  if (!path.startsWith('/')) throw new Error(`path must start with /: ${path}`)
  if (/\s/u.test(path)) throw new Error(`path must not contain whitespace: ${path}`)
}

/**
 * Generate an OpenAPI 3.1 document from a compact endpoint list.
 * @param spec - API metadata and endpoints.
 * @returns the OpenAPI document as a plain object.
 */
export function generateOpenApi(spec: ApiSpec): Record<string, unknown> {
  if (spec.title.trim().length === 0 || spec.version.trim().length === 0) throw new Error('title and version are required')
  const paths: Record<string, Record<string, unknown>> = {}
  const operationIds = new Set<string>()
  for (const endpoint of spec.endpoints) {
    const method = endpoint.method.toLowerCase()
    if (!(METHODS as readonly string[]).includes(method)) throw new Error(`unsupported HTTP method: ${endpoint.method}`)
    assertPath(endpoint.path)
    if (endpoint.operationId !== undefined) {
      if (operationIds.has(endpoint.operationId)) throw new Error(`duplicate operationId: ${endpoint.operationId}`)
      operationIds.add(endpoint.operationId)
    }
    const operation: Record<string, unknown> = {}
    if (endpoint.summary !== undefined) operation.summary = endpoint.summary
    if (endpoint.description !== undefined) operation.description = endpoint.description
    if (endpoint.operationId !== undefined) operation.operationId = endpoint.operationId
    if (endpoint.tags !== undefined) operation.tags = endpoint.tags
    if (endpoint.parameters !== undefined && endpoint.parameters.length > 0) {
      operation.parameters = endpoint.parameters.map(parameter => ({
        name: parameter.name,
        in: parameter.in,
        ...(parameter.in === 'path' || parameter.required === true ? { required: true } : {}),
        ...(parameter.description === undefined ? {} : { description: parameter.description }),
        schema: parameter.schema ?? { type: 'string' },
      }))
    }
    if (endpoint.requestBody !== undefined) {
      operation.requestBody = {
        required: endpoint.requestBody.required === true,
        content: {
          [endpoint.requestBody.contentType ?? 'application/json']: {
            schema: endpoint.requestBody.schema ?? { type: 'object' },
          },
        },
      }
    }
    const responses = endpoint.responses !== undefined && Object.keys(endpoint.responses).length > 0
      ? endpoint.responses
      : { '200': { description: 'OK' } }
    operation.responses = Object.fromEntries(Object.entries(responses).map(([status, response]) => [
      status,
      {
        description: response.description ?? (status === '204' ? 'No Content' : 'Response'),
        ...(response.schema === undefined ? {} : {
          content: { 'application/json': { schema: response.schema } },
        }),
      },
    ]))
    const pathItem = paths[endpoint.path] ?? {}
    if (pathItem[method] !== undefined) throw new Error(`duplicate endpoint: ${method.toUpperCase()} ${endpoint.path}`)
    pathItem[method] = operation
    paths[endpoint.path] = pathItem
  }
  return {
    openapi: '3.1.0',
    info: {
      title: spec.title,
      version: spec.version,
      ...(spec.description === undefined ? {} : { description: spec.description }),
    },
    ...(spec.servers === undefined ? {} : { servers: spec.servers.map(url => ({ url })) }),
    paths,
  }
}

interface MockOptions {
  seed?: number
  maxDepth?: number
}

/**
 * Generate a deterministic example value from a JSON Schema subset.
 * @param schema - JSON schema object.
 * @param options - seed and recursion limit.
 * @returns a JSON-serializable mock value.
 */
export function generateMock(schema: JsonSchema, options: MockOptions = {}): unknown {
  return mockAt(schema, options.seed ?? 1, options.maxDepth ?? 4)
}

function mockAt(schema: JsonSchema, seed: number, depth: number): unknown {
  if (depth < 0) return null
  if (schema.default !== undefined) return schema.default
  if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[seed % schema.examples.length]
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[Math.abs(seed) % schema.enum.length]
  if (schema.const !== undefined) return schema.const
  for (const key of ['oneOf', 'anyOf'] as const) {
    const variants = schema[key]
    if (Array.isArray(variants) && variants.length > 0 && typeof variants[0] === 'object' && variants[0] !== null) {
      return mockAt(variants[0] as JsonSchema, seed, depth - 1)
    }
  }
  if (Array.isArray(schema.allOf)) {
    const merged: Record<string, unknown> = {}
    for (const part of schema.allOf) {
      const value = typeof part === 'object' && part !== null ? mockAt(part as JsonSchema, seed, depth - 1) : undefined
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) Object.assign(merged, value)
    }
    return merged
  }
  const type = typeof schema.type === 'string' ? schema.type : Array.isArray(schema.type) ? String(schema.type[0]) : 'object'
  switch (type) {
    case 'object': {
      const properties = typeof schema.properties === 'object' && schema.properties !== null ? schema.properties as Record<string, JsonSchema> : {}
      const required = Array.isArray(schema.required) ? new Set(schema.required.filter((item): item is string => typeof item === 'string')) : undefined
      const result: Record<string, unknown> = {}
      let index = 0
      for (const [key, property] of Object.entries(properties)) {
        if (required !== undefined && !required.has(key) && schema.additionalProperties === false) continue
        result[key] = mockAt(property, seed + index, depth - 1)
        index += 1
      }
      return result
    }
    case 'array': {
      const items = typeof schema.items === 'object' && schema.items !== null ? schema.items as JsonSchema : { type: 'string' }
      const count = Math.min(Math.max(1, typeof schema.minItems === 'number' ? schema.minItems : 2), 5)
      return Array.from({ length: count }, (_, index) => mockAt(items, seed + index, depth - 1))
    }
    case 'string': {
      const format = typeof schema.format === 'string' ? schema.format : undefined
      if (format === 'email') return 'user@example.com'
      if (format === 'date-time') return '2026-01-01T00:00:00Z'
      if (format === 'date') return '2026-01-01'
      if (format === 'uuid') return '00000000-0000-4000-8000-000000000001'
      if (format === 'uri' || format === 'url') return 'https://example.com/resource'
      const minLength = typeof schema.minLength === 'number' ? schema.minLength : 0
      const base = `string-${Math.abs(seed)}`
      return base.length >= minLength ? base : base.padEnd(minLength, 'x')
    }
    case 'integer': {
      const minimum = typeof schema.minimum === 'number' ? schema.minimum : 1
      const maximum = typeof schema.maximum === 'number' ? schema.maximum : minimum + 100
      return Math.min(Math.max(minimum, minimum + (Math.abs(seed) % Math.max(1, maximum - minimum + 1))), maximum)
    }
    case 'number': {
      const minimum = typeof schema.minimum === 'number' ? schema.minimum : 0
      return minimum + Math.abs(seed) % 100 + 0.5
    }
    case 'boolean':
      return true
    case 'null':
      return null
    default:
      return {}
  }
}

export interface RequestSnippetInput {
  method?: string
  url: string
  headers?: Record<string, string>
  query?: Record<string, string | number | boolean>
  body?: unknown
  format?: 'curl' | 'fetch' | 'http'
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/gu, "'\\''")}'`
}

function withQuery(url: string, query: Record<string, string | number | boolean> | undefined): string {
  if (query === undefined || Object.keys(query).length === 0) return url
  const separator = url.includes('?') ? '&' : '?'
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) params.append(key, String(value))
  return `${url}${separator}${params.toString()}`
}

/**
 * Build a ready-to-run HTTP request intended for debugging an API endpoint.
 * @param input - method, URL, headers, query, body, and snippet format.
 * @returns the formatted snippet.
 */
export function buildRequestSnippet(input: RequestSnippetInput): string {
  const method = (input.method ?? 'GET').toUpperCase()
  if (!/^[A-Z]+$/u.test(method)) throw new Error(`invalid HTTP method: ${input.method}`)
  const url = withQuery(input.url, input.query)
  const headers = { ...(input.headers ?? {}) }
  const hasBody = input.body !== undefined
  const headerNames = new Set(Object.keys(headers).map(name => name.toLowerCase()))
  if (hasBody && !headerNames.has('content-type')) headers['Content-Type'] = typeof input.body === 'string' ? 'text/plain' : 'application/json'
  const bodyText = hasBody ? (typeof input.body === 'string' ? input.body : JSON.stringify(input.body)) : undefined
  const format: string = input.format ?? 'curl'
  if (format === 'curl') {
    const parts = [`curl -X ${method} ${shellQuote(url)}`]
    for (const [name, value] of Object.entries(headers)) parts.push(`  -H ${shellQuote(`${name}: ${value}`)}`)
    if (bodyText !== undefined) parts.push(`  -d ${shellQuote(bodyText)}`)
    return parts.join(' \\\n')
  }
  if (format === 'fetch') {
    const options: Record<string, unknown> = { method }
    if (Object.keys(headers).length > 0) options.headers = headers
    if (bodyText !== undefined) options.body = bodyText
    return [
      `const response = await fetch(${JSON.stringify(url)}, ${JSON.stringify(options, null, 2)});`,
      'console.log(response.status, await response.text());',
    ].join('\n')
  }
  if (format === 'http') {
    let target: URL
    try {
      target = new URL(url)
    } catch {
      target = new URL(url, 'http://localhost')
    }
    const lines = [`${method} ${target.pathname}${target.search} HTTP/1.1`, `Host: ${target.host}`]
    for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`)
    if (bodyText !== undefined) lines.push(`Content-Length: ${Buffer.byteLength(bodyText, 'utf8')}`)
    return `${lines.join('\r\n')}\r\n\r\n${bodyText ?? ''}`
  }
  throw new Error(`unsupported snippet format: ${format}`)
}

/**
 * Review endpoint definitions for common API design problems.
 * @param endpoints - endpoint definitions to review.
 * @returns findings and whether no error-level issues were found.
 */
export function reviewEndpointDesign(endpoints: EndpointSpec[]): { findings: ApiReviewFinding[]; passed: boolean } {
  const findings: ApiReviewFinding[] = []
  const operationIds = new Set<string>()
  for (const endpoint of endpoints) {
    const method = endpoint.method.toLowerCase()
    const label = `${method.toUpperCase()} ${endpoint.path}`
    if (!endpoint.path.startsWith('/')) findings.push({ severity: 'error', rule: 'invalid-path', endpoint: label, message: 'Path must start with /', suggestion: 'Use an absolute resource path such as /users/{id}' })
    if (/[A-Z]/u.test(endpoint.path)) findings.push({ severity: 'warning', rule: 'path-case', endpoint: label, message: 'Path contains uppercase letters', suggestion: 'Use lowercase kebab-case resource paths' })
    if (endpoint.operationId !== undefined) {
      if (operationIds.has(endpoint.operationId)) findings.push({ severity: 'error', rule: 'duplicate-operation-id', endpoint: label, message: `Duplicate operationId ${endpoint.operationId}`, suggestion: 'Give every endpoint a unique operationId' })
      operationIds.add(endpoint.operationId)
    }
    const hasPathParameter = endpoint.parameters?.some(parameter => parameter.in === 'path') === true || /\{[^}]+\}/u.test(endpoint.path)
    if (method === 'get' && !hasPathParameter) {
      const hasPagination = endpoint.parameters?.some(parameter => ['page', 'limit', 'cursor', 'offset', 'pageSize', 'size'].includes(parameter.name)) === true
      if (!hasPagination) findings.push({ severity: 'warning', rule: 'missing-pagination', endpoint: label, message: 'Collection GET has no pagination parameter', suggestion: 'Add cursor or page/limit parameters with a maximum limit' })
    }
    if (['post', 'put', 'patch', 'delete'].includes(method)) {
      const statuses = Object.keys(endpoint.responses ?? {})
      if (!statuses.some(status => /^4\d\d$/u.test(status))) findings.push({ severity: 'warning', rule: 'missing-client-errors', endpoint: label, message: 'Mutation endpoint documents no 4xx responses', suggestion: 'Document 400/401/403/404/409 responses as applicable' })
      if (method === 'post' && statuses.length > 0 && !statuses.some(status => status === '201' || status === '200' || status === '202')) findings.push({ severity: 'info', rule: 'post-status', endpoint: label, message: 'POST does not document 200/201/202', suggestion: 'Return 201 for resource creation or 200/202 for actions' })
    }
    for (const parameter of endpoint.parameters ?? []) {
      if (parameter.in === 'path' && parameter.required === false) findings.push({ severity: 'error', rule: 'optional-path-param', endpoint: label, message: `Path parameter ${parameter.name} is optional`, suggestion: 'Path parameters are always required; remove required: false' })
    }
  }
  return { findings, passed: !findings.some(finding => finding.severity === 'error') }
}
