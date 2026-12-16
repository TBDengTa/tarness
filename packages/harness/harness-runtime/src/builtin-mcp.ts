/**
 * Locate the built-in MCP stdio entrypoints shipped alongside the host.
 *
 * Resolution is tolerant: a package whose built stdio entry is absent (for
 * example in a source-only test checkout) is skipped instead of failing engine
 * startup.
 *
 * @module @tarness/dsh-harness-runtime/builtin-mcp
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join } from 'node:path'
import { resolveBundledNodeExecutable } from './resolve.ts'
import type { ResolveEngineOptions } from './types.ts'

/** One built-in stdio MCP server ready to be mounted by an external engine. */
export interface BuiltinMcpServerDefinition {
  /** Stable server name inside the engine's MCP configuration. */
  name: string
  /** Absolute executable used to launch the server. */
  command: string
  /** Absolute path to the stdio entry script. */
  args: string[]
  /** Extra environment required by the executable (for example Electron node mode). */
  env: Record<string, string>
  /** npm package name providing the stdio entry. */
  packageName: string
}

/** Built-in MCP servers mounted by default, in stable order. */
export const BUILTIN_MCP_PACKAGES: ReadonlyArray<{ readonly name: string; readonly packageName: string }> = [
  { name: 'tarness', packageName: '@tarness/dsh-mcp-server-tarness' },
  { name: 'tarness-database', packageName: '@tarness/dsh-mcp-server-database' },
  { name: 'tarness-api', packageName: '@tarness/dsh-mcp-server-api' },
  { name: 'tarness-design', packageName: '@tarness/dsh-mcp-server-design' },
]

/** Testable seams for {@link resolveBuiltinMcpServers}. */
export interface BuiltinMcpResolveOptions {
  /** Resolve an exported specifier to an absolute path; defaults to createRequire from this module. */
  resolveEntry?: (specifier: string) => string
  /** Existence probe; defaults to existsSync. */
  exists?: (path: string) => boolean
  /** Overrides passed to {@link resolveBundledNodeExecutable}. */
  node?: Omit<ResolveEngineOptions, 'engine'>
}

function defaultResolveEntry(specifier: string): string {
  const require = createRequire(import.meta.url)
  return require.resolve(specifier)
}

/**
 * Resolve the built-in Tarness, database, API, and design MCP servers.
 * @param options - optional resolution seams for tests.
 * @returns every server whose stdio entry exists on disk.
 */
export function resolveBuiltinMcpServers(options: BuiltinMcpResolveOptions = {}): BuiltinMcpServerDefinition[] {
  const resolveEntry = options.resolveEntry ?? defaultResolveEntry
  const exists = options.exists ?? existsSync
  const runtime = resolveBundledNodeExecutable(options.node)
  const servers: BuiltinMcpServerDefinition[] = []
  for (const entry of BUILTIN_MCP_PACKAGES) {
    try {
      const resolved = resolveEntry(`${entry.packageName}/stdio`)
      if (!exists(resolved)) continue
      const env = { ...runtime.env }
      if (entry.name === 'tarness') {
        // Expose the bundled engineering skills to external engines through
        // the Tarness MCP server; keep any directories configured by the host.
        const configured = process.env.TARNESS_MCP_SKILLS_DIR
        const parts = configured === undefined || configured.length === 0 ? [] : [configured]
        try {
          const packageJson = resolveEntry('@tarness/dsh-skill-builtin/package.json')
          const assets = join(dirname(packageJson), 'assets')
          if (exists(assets)) parts.unshift(assets)
        } catch {
          // The standalone MCP server still works without the bundled skills package.
        }
        if (parts.length > 0) env.TARNESS_MCP_SKILLS_DIR = parts.join(delimiter)
      }
      servers.push({
        name: entry.name,
        command: runtime.command,
        args: [resolved],
        env,
        packageName: entry.packageName,
      })
    } catch {
      continue
    }
  }
  return servers
}
