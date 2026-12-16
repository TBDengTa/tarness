import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createDatabaseMcpServer } from './server.ts'

/** Serve the built-in database MCP server over stdio. */
export function serveDatabaseMcpStdio(): void {
  serveStdio(() => createDatabaseMcpServer())
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && /[\\/]stdio(?:\.[cm]?[jt]s)?$/u.test(invokedPath)) {
  serveDatabaseMcpStdio()
}
