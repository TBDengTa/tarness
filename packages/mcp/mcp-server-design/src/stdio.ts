import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createDesignMcpServer } from './server.ts'

/** Serve the built-in design MCP server over stdio. */
export function serveDesignMcpStdio(): void {
  serveStdio(() => createDesignMcpServer())
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && /[\\/]stdio(?:\.[cm]?[jt]s)?$/u.test(invokedPath)) {
  serveDesignMcpStdio()
}
