import { describe, expect, it } from 'vitest'
import {
  credentialSource,
  engineHomeVariable,
  isolatedEngineHome,
  renderEngineConfig,
  tomlKey,
  tomlString,
} from '../src/index.ts'
import type { EngineProfile } from '../src/index.ts'

const relay: EngineProfile = {
  engine: 'codex',
  providerId: 'my-relay',
  displayName: '我的中转站',
  protocol: 'openai',
  baseUrl: 'https://relay.example.com/v1/',
  apiKeyEnv: 'TARNESS_ENGINE_KEY',
  model: 'gpt-5-codex',
}

describe('toml emission', () => {
  it('escapes quotes, backslashes, and control characters', () => {
    expect(tomlString('a"b\\c\nd\re\tf')).toBe('"a\\"b\\\\c\\nd\\re\\tf"')
  })

  it('quotes only keys that need it', () => {
    expect(tomlKey('my-relay')).toBe('my-relay')
    expect(tomlKey('my relay')).toBe('"my relay"')
  })
})

describe('MCP servers in engine config', () => {
  it('writes Codex mcp_servers tables with command, args, and env', () => {
    const rendered = renderEngineConfig({
      ...relay,
      mcpServers: [{
        name: 'tarness',
        command: 'node',
        args: ['mcp-server-tarness/lib/stdio.js'],
        env: { TARNESS_MCP_TEAM_BOARD: 'C:/data/board.json' },
      }],
    })
    if (rendered.kind !== 'file') throw new Error('expected a file config')
    expect(rendered.contents).toContain('[mcp_servers.tarness]')
    expect(rendered.contents).toContain('command = "node"')
    expect(rendered.contents).toContain('args = ["mcp-server-tarness/lib/stdio.js"]')
    expect(rendered.contents).toContain('env = { TARNESS_MCP_TEAM_BOARD = "C:/data/board.json" }')
  })

  it('omits MCP tables when none are configured', () => {
    const rendered = renderEngineConfig(relay)
    if (rendered.kind !== 'file') throw new Error('expected a file config')
    expect(rendered.contents).not.toContain('[mcp_servers.')
  })
})

describe('renderEngineConfig', () => {
  it('renders Codex config.toml with an env key reference and chat wire', () => {
    const rendered = renderEngineConfig(relay)
    expect(rendered.kind).toBe('file')
    if (rendered.kind !== 'file') return

    expect(rendered.path).toBe('config.toml')
    expect(rendered.format).toBe('toml')
    expect(rendered.contents).toContain('model = "gpt-5-codex"')
    expect(rendered.contents).toContain('model_provider = "my-relay"')
    expect(rendered.contents).toContain('[model_providers.my-relay]')
    expect(rendered.contents).toContain('base_url = "https://relay.example.com/v1"')
    expect(rendered.contents).toContain('env_key = "TARNESS_ENGINE_KEY"')
    expect(rendered.contents).toContain('wire_api = "chat"')
    expect(rendered.contents).not.toContain('sk-')
  })

  it('honours the Responses wire selection', () => {
    const rendered = renderEngineConfig({ ...relay, wireApi: 'responses' })
    if (rendered.kind !== 'file') throw new Error('expected a file')
    expect(rendered.contents).toContain('wire_api = "responses"')
  })

  it('renders OpenCode config with an env reference instead of a secret', () => {
    const rendered = renderEngineConfig({ ...relay, engine: 'opencode' })
    if (rendered.kind !== 'file') throw new Error('expected a file')

    expect(rendered.path).toBe('opencode.json')
    const parsed = JSON.parse(rendered.contents) as {
      model: string
      provider: Record<string, { options: { baseURL: string; apiKey: string } }>
    }
    expect(parsed.model).toBe('my-relay/gpt-5-codex')
    expect(parsed.provider['my-relay']?.options.baseURL).toBe('https://relay.example.com/v1')
    expect(parsed.provider['my-relay']?.options.apiKey).toBe('{env:TARNESS_ENGINE_KEY}')
  })

  it('renders Claude as environment plus a credential source', () => {
    const rendered = renderEngineConfig({ ...relay, engine: 'claude', protocol: 'anthropic' })
    if (rendered.kind !== 'env') throw new Error('expected an environment')

    expect(rendered.vars).toEqual({
      ANTHROPIC_BASE_URL: 'https://relay.example.com/v1',
      ANTHROPIC_MODEL: 'gpt-5-codex',
    })
    expect(rendered.secretFrom).toEqual({
      target: 'ANTHROPIC_AUTH_TOKEN',
      source: 'TARNESS_ENGINE_KEY',
    })
  })

  it('reports the credential source for environment engines', () => {
    expect(credentialSource({ ...relay, engine: 'claude' }))
      .toEqual({ target: 'ANTHROPIC_AUTH_TOKEN', source: 'TARNESS_ENGINE_KEY' })
    expect(credentialSource(relay)).toBeUndefined()
  })

  it('renders an unknown engine through a template', () => {
    const rendered = renderEngineConfig({
      ...relay,
      engine: 'gemini-cli',
      template: {
        path: 'config.toml',
        contents: 'base_url = "{{baseUrl}}"\nmodel = "{{model}}"\nkey_env = "{{apiKeyEnv}}"\n',
      },
    })
    if (rendered.kind !== 'file') throw new Error('expected a file')

    expect(rendered.contents).toBe([
      'base_url = "https://relay.example.com/v1"',
      'model = "gpt-5-codex"',
      'key_env = "TARNESS_ENGINE_KEY"',
      '',
    ].join('\n'))
  })

  it('leaves unknown placeholders untouched', () => {
    const rendered = renderEngineConfig({
      ...relay,
      engine: 'minimax',
      template: { path: 'settings.json', contents: '{"model":"{{model}}","x":"{{nope}}"}\n' },
    })
    if (rendered.kind !== 'file') throw new Error('expected a file')
    expect(rendered.contents).toContain('"x":"{{nope}}"')
    expect(rendered.format).toBe('json')
  })

  it('refuses an engine with no renderer and no template', () => {
    const rendered = renderEngineConfig({ ...relay, engine: 'gemini' })
    expect(rendered).toEqual({
      kind: 'unsupported',
      reason: 'no renderer for engine "gemini" and no template supplied',
    })
  })

  it('renders Kimi Code config.toml with provider, alias, and context window', () => {
    const rendered = renderEngineConfig({ ...relay, engine: 'kimi', maxContextSize: 262144 })
    if (rendered.kind !== 'file') throw new Error('expected a file')

    expect(rendered.path).toBe('config.toml')
    expect(rendered.format).toBe('toml')
    expect(rendered.contents).toBe([
      'default_model = "my-relay/gpt-5-codex"',
      '',
      '[providers.my-relay]',
      'type = "openai"',
      'display_name = "我的中转站"',
      'base_url = "https://relay.example.com/v1"',
      'api_key_env = "TARNESS_ENGINE_KEY"',
      '',
      '[models."my-relay/gpt-5-codex"]',
      'provider = "my-relay"',
      'model = "gpt-5-codex"',
      'max_context_size = 262144',
      '',
    ].join('\n'))
    expect(rendered.contents).not.toContain('sk-')
  })

  it('maps Kimi provider types from protocol and wire selection', () => {
    const anthropic = renderEngineConfig({
      ...relay,
      engine: 'kimi',
      protocol: 'anthropic',
      displayName: undefined,
      maxContextSize: 200000,
    })
    if (anthropic.kind !== 'file') throw new Error('expected a file')
    expect(anthropic.contents).toContain('type = "anthropic"')
    expect(anthropic.contents).not.toContain('display_name')

    const responses = renderEngineConfig({
      ...relay,
      engine: 'kimi',
      wireApi: 'responses',
      maxContextSize: 200000,
    })
    if (responses.kind !== 'file') throw new Error('expected a file')
    expect(responses.contents).toContain('type = "openai_responses"')
  })

  it('refuses Kimi without maxContextSize or falls back to a template', () => {
    expect(renderEngineConfig({ ...relay, engine: 'kimi' })).toEqual({
      kind: 'unsupported',
      reason: 'Kimi Code config.toml requires max_context_size (an integer ≥ 1): '
        + 'set maxContextSize on the provider record or supply a template',
    })
    expect(renderEngineConfig({ ...relay, engine: 'kimi', maxContextSize: 0 }).kind).toBe('unsupported')
    expect(renderEngineConfig({ ...relay, engine: 'kimi', maxContextSize: 1.5 }).kind).toBe('unsupported')

    const fallback = renderEngineConfig({
      ...relay,
      engine: 'kimi',
      template: { path: 'config.toml', contents: 'model = "{{model}}"\n' },
    })
    if (fallback.kind !== 'file') throw new Error('expected a template fallback')
    expect(fallback.contents).toBe('model = "gpt-5-codex"\n')
  })

  it('refuses MiniMax without a template instead of guessing its provider store', () => {
    const rendered = renderEngineConfig({ ...relay, engine: 'minimax' })
    expect(rendered.kind).toBe('unsupported')
    if (rendered.kind !== 'unsupported') return
    expect(rendered.reason).toContain('mcode provider add')
    expect(rendered.reason).toContain('MCODE_PROVIDER_API_KEY')
  })
})

describe('isolatedEngineHome', () => {
  it('joins validated segments', () => {
    const home = isolatedEngineHome('/data/engines', 'codex', 'my-relay')
    expect(home.replace(/\\/gu, '/')).toBe('/data/engines/codex/my-relay')
  })

  it('rejects traversal in either segment', () => {
    expect(() => isolatedEngineHome('/data', '..', 'p')).toThrow(/not a safe path segment/u)
    expect(() => isolatedEngineHome('/data', 'codex', '../etc')).toThrow(/not a safe path segment/u)
    expect(() => isolatedEngineHome('/data', 'codex', 'a/b')).toThrow(/not a safe path segment/u)
  })

  it('maps engines to their home variable', () => {
    expect(engineHomeVariable('codex')).toBe('CODEX_HOME')
    expect(engineHomeVariable('claude')).toBe('CLAUDE_CONFIG_DIR')
    expect(engineHomeVariable('kimi')).toBe('KIMI_CODE_HOME')
    expect(engineHomeVariable('minimax')).toBe('MINIMAX_DATA_DIR')
    expect(engineHomeVariable('unknown-engine')).toBeUndefined()
  })
})
