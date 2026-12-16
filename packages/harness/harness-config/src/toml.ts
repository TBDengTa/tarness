/**
 * Minimal TOML string emission.
 *
 * Engine configs written here are a closed set of string and boolean fields, so
 * a full TOML writer would add a dependency for no gain. The escaping below
 * covers every character TOML basic strings require to be escaped.
 *
 * @module @tarness/dsh-harness-config/toml
 */

/**
 * Quote one TOML basic string.
 * @param value - raw text.
 * @returns the quoted, escaped literal.
 */
export function tomlString(value: string): string {
  const escaped = value
    .replace(/\\/gu, '\\\\')
    .replace(/"/gu, '\\"')
    .replace(/\n/gu, '\\n')
    .replace(/\r/gu, '\\r')
    .replace(/\t/gu, '\\t')
  return `"${escaped}"`
}

/**
 * Quote one TOML key only when a bare key would be invalid.
 * @param key - raw key text.
 * @returns a bare key when safe, a quoted key otherwise.
 */
export function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/u.test(key) ? key : tomlString(key)
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/u, '')
}

/**
 * Render Codex `config.toml` for one provider.
 * @param profile - provider record.
 * @returns TOML text selecting the provider and its model.
 */
type CodexMcpServerInput = {
  readonly name: string
  readonly command: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

function renderMcpLines(servers: readonly CodexMcpServerInput[] | undefined): string[] {
  const lines: string[] = []
  for (const server of servers ?? []) {
    lines.push(
      `[mcp_servers.${tomlKey(server.name)}]`,
      `command = ${tomlString(server.command)}`,
    )
    if (server.args !== undefined && server.args.length > 0) {
      lines.push(`args = [${server.args.map(tomlString).join(', ')}]`)
    }
    if (server.env !== undefined && Object.keys(server.env).length > 0) {
      const entries = Object.entries(server.env)
        .map(([key, value]) => `${tomlKey(key)} = ${tomlString(value)}`)
      lines.push(`env = { ${entries.join(', ')} }`)
    }
    lines.push('')
  }
  return lines
}

/**
 * Render only the `[mcp_servers.*]` tables for Codex `config.toml`.
 * Used when no unified provider profile is configured but built-in MCP servers
 * should still be mounted.
 * @param servers - MCP stdio servers to mount.
 * @returns TOML text ending with a newline.
 */
export function renderCodexMcpToml(servers: readonly CodexMcpServerInput[] | undefined): string {
  return renderMcpLines(servers).join('\n')
}

/**
 * Render Codex `config.toml` for one provider.
 * @param profile - provider record.
 * @returns TOML text selecting the provider and its model.
 */
export function renderCodexToml(profile: {
  providerId: string
  displayName?: string
  baseUrl: string
  apiKeyEnv: string
  model: string
  wireApi?: 'chat' | 'responses'
  mcpServers?: readonly CodexMcpServerInput[]
}): string {
  const providerKey = tomlKey(profile.providerId)
  const name = profile.displayName ?? profile.providerId
  const wireApi = profile.wireApi ?? 'chat'
  const lines = [
    `model = ${tomlString(profile.model)}`,
    `model_provider = ${tomlString(profile.providerId)}`,
    '',
    `[model_providers.${providerKey}]`,
    `name = ${tomlString(name)}`,
    `base_url = ${tomlString(normalizeBaseUrl(profile.baseUrl))}`,
    `env_key = ${tomlString(profile.apiKeyEnv)}`,
    'wire_api = ' + tomlString(wireApi),
    '',
    ...renderMcpLines(profile.mcpServers),
  ]
  return lines.join('\n')
}
