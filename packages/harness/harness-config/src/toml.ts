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
export function renderCodexToml(profile: {
  providerId: string
  displayName?: string
  baseUrl: string
  apiKeyEnv: string
  model: string
  wireApi?: 'chat' | 'responses'
}): string {
  const providerKey = tomlKey(profile.providerId)
  const name = profile.displayName ?? profile.providerId
  const wireApi = profile.wireApi ?? 'chat'
  return [
    `model = ${tomlString(profile.model)}`,
    `model_provider = ${tomlString(profile.providerId)}`,
    '',
    `[model_providers.${providerKey}]`,
    `name = ${tomlString(name)}`,
    `base_url = ${tomlString(normalizeBaseUrl(profile.baseUrl))}`,
    `env_key = ${tomlString(profile.apiKeyEnv)}`,
    'wire_api = ' + tomlString(wireApi),
    '',
  ].join('\n')
}
