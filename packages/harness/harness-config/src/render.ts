/**
 * Rendering one provider record into each engine's own configuration.
 *
 * Every branch follows the same rule: the record carries an environment
 * variable name, never the credential itself. A file renderer writes that name,
 * an environment renderer reports the variable the host must fill at launch.
 *
 * @module @tarness/dsh-harness-config/render
 */

import { renderCodexToml, tomlKey, tomlString } from './toml.ts'
import type { EngineConfig, EngineProfile } from './types.ts'

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/u, '')
}

function renderTemplate(profile: EngineProfile): EngineConfig {
  if (profile.template === undefined) {
    return {
      kind: 'unsupported',
      reason: `no renderer for engine "${profile.engine}" and no template supplied`,
    }
  }
  const vars: Record<string, string> = {
    providerId: profile.providerId,
    displayName: profile.displayName ?? profile.providerId,
    baseUrl: normalizeBaseUrl(profile.baseUrl),
    model: profile.model,
    apiKeyEnv: profile.apiKeyEnv,
    wireApi: profile.wireApi ?? 'chat',
  }
  const contents = profile.template.contents.replace(
    /\{\{(\w+)\}\}/gu,
    (match, name: string) => vars[name] ?? match,
  )
  return {
    kind: 'file',
    path: profile.template.path,
    contents,
    format: profile.template.path.endsWith('.json') ? 'json' : 'toml',
  }
}

function renderOpenCode(profile: EngineProfile): EngineConfig {
  const config = {
    $schema: 'https://opencode.ai/config.json',
    model: `${profile.providerId}/${profile.model}`,
    provider: {
      [profile.providerId]: {
        npm: '@ai-sdk/openai-compatible',
        name: profile.displayName ?? profile.providerId,
        options: {
          baseURL: normalizeBaseUrl(profile.baseUrl),
          apiKey: `{env:${profile.apiKeyEnv}}`,
        },
        models: { [profile.model]: {} },
      },
    },
  }
  return {
    kind: 'file',
    path: 'opencode.json',
    contents: `${JSON.stringify(config, null, 2)}\n`,
    format: 'json',
  }
}

function renderClaude(profile: EngineProfile): EngineConfig {
  return {
    kind: 'env',
    vars: {
      ANTHROPIC_BASE_URL: normalizeBaseUrl(profile.baseUrl),
      ANTHROPIC_MODEL: profile.model,
    },
    secretFrom: { target: 'ANTHROPIC_AUTH_TOKEN', source: profile.apiKeyEnv },
  }
}

/**
 * Map a provider record to one of Kimi Code's provider types
 * (`anthropic`, `openai`, `openai_responses`; verified against the official
 * config-files reference). Moonshot's own `kimi` type is login-managed and is
 * not emitted for generic OpenAI/Anthropic compatible gateways.
 */
function kimiProviderType(profile: EngineProfile): string {
  if (profile.protocol === 'anthropic') return 'anthropic'
  return profile.wireApi === 'responses' ? 'openai_responses' : 'openai'
}

/**
 * Render Kimi Code's `<KIMI_CODE_HOME>/config.toml` (`default_model`,
 * `[providers.<id>]`, `[models.<alias>]`). Kimi requires `max_context_size`
 * ≥ 1, so a record without `maxContextSize` falls back to its template or is
 * refused rather than guessing a window size.
 */
function renderKimi(profile: EngineProfile): EngineConfig {
  const maxContextSize = profile.maxContextSize
  if (maxContextSize === undefined || !Number.isInteger(maxContextSize) || maxContextSize < 1) {
    if (profile.template !== undefined) return renderTemplate(profile)
    return {
      kind: 'unsupported',
      reason: 'Kimi Code config.toml requires max_context_size (an integer ≥ 1): '
        + 'set maxContextSize on the provider record or supply a template',
    }
  }
  const alias = `${profile.providerId}/${profile.model}`
  const lines = [
    `default_model = ${tomlString(alias)}`,
    '',
    `[providers.${tomlKey(profile.providerId)}]`,
    `type = ${tomlString(kimiProviderType(profile))}`,
    ...(profile.displayName === undefined ? [] : [`display_name = ${tomlString(profile.displayName)}`]),
    `base_url = ${tomlString(normalizeBaseUrl(profile.baseUrl))}`,
    `api_key_env = ${tomlString(profile.apiKeyEnv)}`,
    '',
    `[models.${tomlKey(alias)}]`,
    `provider = ${tomlString(profile.providerId)}`,
    `model = ${tomlString(profile.model)}`,
    `max_context_size = ${maxContextSize}`,
    '',
  ]
  return { kind: 'file', path: 'config.toml', contents: lines.join('\n'), format: 'toml' }
}

/**
 * MiniMax Code CLI (`mcode`) registers custom providers through the
 * `mcode provider add` command (credential from `MCODE_PROVIDER_API_KEY`,
 * formats `anthropic-messages | openai-completions | openai-responses`); its
 * documented `<MINIMAX_DATA_DIR>/config.yaml` only carries runtime defaults.
 * Because the on-disk provider store is not documented, this renderer refuses
 * rather than guessing; a caller template is still honoured.
 */
function renderMinimax(profile: EngineProfile): EngineConfig {
  if (profile.template !== undefined) return renderTemplate(profile)
  return {
    kind: 'unsupported',
    reason: 'MiniMax Code CLI stores custom providers via "mcode provider add" '
      + '(MCODE_PROVIDER_API_KEY; api formats anthropic-messages, openai-completions, openai-responses) '
      + 'and only documents <MINIMAX_DATA_DIR>/config.yaml runtime defaults; '
      + 'run "mcode provider add" or supply a template',
  }
}

/**
 * Render one provider record for its engine.
 * @param profile - unified provider record.
 * @returns a config file, an environment, or an explicit refusal.
 */
export function renderEngineConfig(profile: EngineProfile): EngineConfig {
  switch (profile.engine) {
    case 'codex':
      return {
        kind: 'file',
        path: 'config.toml',
        contents: renderCodexToml(profile),
        format: 'toml',
      }
    case 'opencode':
      return renderOpenCode(profile)
    case 'claude':
      return renderClaude(profile)
    case 'kimi':
      return renderKimi(profile)
    case 'minimax':
      return renderMinimax(profile)
    default:
      return renderTemplate(profile)
  }
}

/**
 * Render the environment pair an engine needs, including its credential source.
 * @param profile - unified provider record.
 * @returns the entry name and the variable that must supply it.
 */
export function credentialSource(profile: EngineProfile): { target: string; source: string } | undefined {
  const rendered = renderEngineConfig(profile)
  return rendered.kind === 'env' ? rendered.secretFrom : undefined
}

/** Quote helper re-exported so callers can build extra TOML fragments consistently. */
export { tomlString }
