import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createApiMcpServer } from './server.ts'

/** Serve the built-in API MCP server over stdio. */
export function serveApiMcpStdio(): void {
  serveStdio(() => createApiMcpServer())
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && /[\\/]stdio(?:\.[cm]?[jt]s)?$/u.test(invokedPath)) {
  serveApiMcpStdio()
}
