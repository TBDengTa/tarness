/**
 * Stdio entrypoint for external engines.
 *
 * The engine starts this file as a child process and talks MCP over stdin and
 * stdout. Data locations come from environment variables:
 * - `TARNESS_MCP_SKILLS_DIR`: one or more skill directories (path-delimited)
 * - `TARNESS_MCP_CANVASES_DIR`: directory holding canvas JSON documents
 * - `TARNESS_MCP_TEAM_BOARD`: JSON file holding the Team task board
 *
 * @module @tarness/dsh-mcp-server-tarness/stdio
 */

import { delimiter } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createFileSources } from './file-sources.ts'
import { createTarnessMcpServer } from './server.ts'
import type { TarnessMcpSources } from './types.ts'

/** Read file source locations from process environment variables. */
export function sourcesFromEnv(env: NodeJS.ProcessEnv = process.env): TarnessMcpSources {
  const skillsDirs = (env.TARNESS_MCP_SKILLS_DIR ?? '').split(delimiter).filter(part => part.length > 0)
  return createFileSources({
    ...(skillsDirs.length === 0 ? {} : { skillsDirs }),
    ...(env.TARNESS_MCP_CANVASES_DIR === undefined ? {} : { canvasesDir: env.TARNESS_MCP_CANVASES_DIR }),
    ...(env.TARNESS_MCP_TEAM_BOARD === undefined ? {} : { boardFile: env.TARNESS_MCP_TEAM_BOARD }),
  })
}

/** Serve an existing source implementation over stdio. */
export function serveTarnessMcpStdio(sources: TarnessMcpSources): void {
  serveStdio(() => createTarnessMcpServer(sources))
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  serveTarnessMcpStdio(sourcesFromEnv())
}
