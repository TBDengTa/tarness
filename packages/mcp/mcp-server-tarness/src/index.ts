/**
 * Tarness MCP server: exposes Tarness skills, canvases, and the Team task
 * board to external engines over MCP using `tarness_`-prefixed tools.
 *
 * @module @tarness/dsh-mcp-server-tarness
 */

export { createTarnessMcpServer, TARNESS_MCP_TOOL_NAMES, TARNESS_TOOL_PREFIX } from './server.ts'
export { createFileSources, type FileSourcesOptions } from './file-sources.ts'
export { createMemorySources, type MemorySourcesSeed } from './memory-sources.ts'
export { serveTarnessMcpStdio, sourcesFromEnv } from './stdio.ts'
export type * from './types.ts'
