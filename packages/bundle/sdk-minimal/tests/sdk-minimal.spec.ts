/** The standalone SDK-minimal bundle's complete declared Cordis tree. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseEntryYaml } from '@tarness/cordis-plugin-include'

function packageName(specifier: string): string {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
}

describe('dsh-sdk-minimal bundle', () => {
  it('declares one standalone allowlisted tree with every row dependency', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const patches = parseEntryYaml(readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8')) as Array<{ insert?: Array<{ id?: string; inject?: string[]; name?: string; config?: Record<string, unknown>; disabled?: unknown }> }>
    expect(patches).toHaveLength(1)
    const rows = patches[0]?.insert ?? []
    expect(rows.map(row => [row.id, row.name])).toEqual([
      ['sdk-app-startup', '@tarness/dsh-sdk-app'],
      ['sdk-jsonrpc-server', '@tarness/dsh-sdk-jsonrpc-server'],
      ['deepseek-llm-api-extensions', '@tarness/dsh-deepseek-llm-api-extensions'],
      ['session-log-deepseek', '@tarness/dsh-session-log-deepseek'],
      ['plugin-package-inventory-deepseek', '@tarness/dsh-plugin-package-inventory-deepseek'],
      ['deepseek-auth', '@tarness/dsh-deepseek-auth'],
      ['llm-deepseek', '@tarness/dsh-llm-deepseek-api-key'],
      ['sandbox', '@tarness/dsh-sandbox-local'],
      ['filesystem', '@tarness/dsh-fs-local'],
      ['attachment-local', '@tarness/dsh-attachment-local'],
      ['tool-fs', '@tarness/dsh-tool-fs'],
      ['working-directory', '@tarness/dsh-working-directory'],
      ['session-projection', '@tarness/dsh-session-projection'],
      ['token-meter', '@tarness/dsh-token-meter'],
      ['compaction-basic', '@tarness/dsh-compaction-basic'],
      ['image-offload', '@tarness/dsh-compaction-image-offload'],
      ['sandbox-policy', '@tarness/dsh-sandbox-policy'],
      ['subprocess', '@tarness/dsh-subprocess-local'],
      ['pty', '@tarness/dsh-terminal'],
      ['terminal-bash', '@tarness/dsh-terminal-bash'],
      ['terminal-pwsh', '@tarness/dsh-terminal-bash'],
      ['timer', '@tarness/cordis-plugin-timer'],
      ['llm', '@tarness/dsh-llm'],
      ['session', '@tarness/dsh-session-store'],
      ['session-title', '@tarness/dsh-session-title'],
      ['system-prompt', '@tarness/dsh-system-prompt'],
      ['tools', '@tarness/dsh-tools'],
      ['tool-registry-native', '@tarness/dsh-tool-registry-native'],
      ['mcp-resources', '@tarness/dsh-mcp-resources'],
      ['agent', '@tarness/dsh-agent'],
      ['llm-retry', '@tarness/dsh-llm-retry'],
      ['jobs', '@tarness/dsh-jobs-local'],
      ['agent-loop', '@tarness/dsh-agent-loop'],
      ['persistent-bash', '@tarness/dsh-tool-bash-persistent'],
      ['persistent-pwsh', '@tarness/dsh-tool-pwsh-persistent'],
      ['sessions', '@tarness/dsh-session-persistence-jsonl'],
      ['session-data-persisted', '@tarness/dsh-session-data-persisted'],
      ['session-checkpoint-policy', '@tarness/dsh-session-checkpoint-policy'],
    ])
    expect(rows.find(row => row.id === 'sdk-app-startup')?.config).toEqual({ profile: 'sdk-minimal' })
    expect(rows.find(row => row.id === 'sdk-jsonrpc-server')).toMatchObject({
      inject: ['sdkAppStartup', 'loader'],
      config: { maxTokensAsSuccess: false },
    })
    expect(rows.find(row => row.id === 'llm-deepseek')?.config).toEqual({
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      defaultContextWindow: { __jsExpr: 'Number(process.env.DSH_CONTEXT_WINDOW ?? 1000000)' },
      streamIdleTimeoutMs: 172800000,
    })
    expect(rows.find(row => row.id === 'system-prompt')?.config).toEqual({
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
      personaPrefix: { __jsExpr: "process.env.DSH_SYSTEM_PROMPT ?? 'You are a helpful software engineer assistant.'" },
    })
    expect(rows.find(row => row.id === 'agent-loop')?.config).toEqual({ agents: [] })
    expect(rows.find(row => row.id === 'tool-fs')?.config).toEqual({ read: false, readImage: true, write: false, edit: false })
    expect(rows.find(row => row.id === 'compaction-basic')?.config).toBeUndefined()
    expect(rows.find(row => row.id === 'terminal-bash')).toMatchObject({
      disabled: { __jsExpr: "process.platform === 'win32'" },
    })
    expect(rows.find(row => row.id === 'terminal-pwsh')).toMatchObject({
      disabled: { __jsExpr: "process.platform !== 'win32'" },
      config: { shellDialect: 'pwsh', timeoutMs: 300000 },
    })
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(
      [...new Set(rows.map(row => row.name).filter((name): name is string => name !== undefined).map(packageName))].sort(),
    )
  })
})
