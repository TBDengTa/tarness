import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'

import {
  CANVAS_CLIENT_ID,
  countPublicChannelModels,
  mapModelConfigToCanvasChannels,
  syncCanvasChannels,
  type CanvasModelConfigLike,
} from '@tarness/canvas'

test('maps Tarness providers into canvas channels with capability-specific scripts', () => {
  const config: CanvasModelConfigLike = {
    providers: [
      {
        id: 'openai',
        name: 'OpenAI 官方',
        api: 'openai-completions',
        endpointUrl: 'https://api.openai.com/v1/',
        enabled: true,
        auth: { type: 'api-key', apiKey: 'sk-secret-openai' },
        models: [
          { id: 'gpt-5', kind: 'chat' },
          { id: 'gpt-5', kind: 'chat' },
          { id: 'gpt-image-1', kind: 'image' },
          { id: 'sora-2', kind: 'video' },
          { id: 'tts-1', kind: 'tts' },
          { id: 'text-embedding-3-large', kind: 'embedding' },
        ],
      },
      {
        id: 'anthropic',
        name: 'Claude',
        api: 'anthropic-messages',
        endpointUrl: 'https://api.anthropic.com',
        enabled: true,
        auth: { type: 'env', envName: 'ANTHROPIC_API_KEY' },
        models: [{ id: 'claude-sonnet-4-5', kind: 'chat', api: 'anthropic-messages' }],
      },
      {
        id: 'google',
        name: 'Gemini',
        api: 'google-generative-ai',
        endpointUrl: 'https://generativelanguage.googleapis.com/v1beta',
        enabled: true,
        auth: { type: 'none' },
        models: [
          { id: 'gemini-2.5-pro', kind: 'chat' },
          { id: 'gemini-2.5-flash-image', kind: 'image' },
          { id: 'veo-3', kind: 'video' },
        ],
      },
      {
        id: 'local',
        name: '本地 Ollama',
        api: 'openai-responses',
        endpointUrl: 'http://127.0.0.1:11434/v1',
        enabled: true,
        auth: { type: 'none' },
        models: [{ id: 'qwen3-local', kind: 'chat' }],
      },
      { id: 'disabled', name: '停用渠道', api: 'openai-completions', endpointUrl: 'https://example.com/v1', enabled: false, auth: { type: 'api-key', apiKey: 'k' }, models: [{ id: 'm', kind: 'chat' }] },
      { id: 'managed', name: '托管登录', api: 'openai-codex', endpointUrl: 'https://example.com/v1', enabled: true, configurationMode: 'managed', auth: { type: 'oauth', hasSecret: true }, models: [{ id: 'm', kind: 'chat' }] },
      { id: 'no-url', name: '无地址', api: 'openai-completions', enabled: true, auth: { type: 'api-key', apiKey: 'sk-hidden-value' }, models: [{ id: 'm', kind: 'chat' }] },
      { id: 'oauth', name: 'OAuth', api: 'openai-completions', endpointUrl: 'https://example.com/v1', enabled: true, auth: { type: 'oauth', hasSecret: true, apiKey: 'oauth-secret-token' }, models: [{ id: 'm', kind: 'chat' }] },
      { id: 'env-missing', name: '缺环境变量', api: 'openai-completions', endpointUrl: 'https://example.com/v1', enabled: true, auth: { type: 'env', envName: 'TARNESS_MISSING_KEY' }, models: [{ id: 'm', kind: 'chat' }] },
      { id: 'empty-models', name: '空模型', api: 'openai-completions', endpointUrl: 'https://example.com/v1', enabled: true, auth: { type: 'api-key', apiKey: 'sk-empty' }, models: [{ id: 'embed', kind: 'embedding' }] },
      { id: 'command', name: '命令凭据', api: 'openai-completions', endpointUrl: 'https://example.com/v1', enabled: true, auth: { type: 'command', hasSecret: true }, models: [{ id: 'm', kind: 'chat' }] },
    ],
  }

  const result = mapModelConfigToCanvasChannels(config, { env: { ANTHROPIC_API_KEY: 'sk-ant-secret' } })
  assert.equal(result.providerCount, 4)
  assert.equal(result.modelCount, 9)
  assert.deepEqual(result.channels.map(channel => channel.id), ['tarness-openai', 'tarness-anthropic', 'tarness-google', 'tarness-local'])

  const openai = result.channels[0]!
  assert.equal(openai.name, 'OpenAI 官方')
  assert.equal(openai.baseUrl, 'https://api.openai.com/v1')
  assert.equal(openai.groups.length, 1)
  assert.equal(openai.groups[0]!.apiKey, 'sk-secret-openai')
  assert.equal(openai.groups[0]!.id, 'tarness-openai-default')
  assert.deepEqual(openai.groups[0]!.models, [
    { name: 'gpt-5', capability: 'text', scriptId: 'openai-chat-text' },
    { name: 'gpt-image-1', capability: 'image', scriptId: 'openai-image' },
    { name: 'sora-2', capability: 'video', scriptId: 'openai-video' },
    { name: 'tts-1', capability: 'audio', scriptId: 'openai-audio' },
  ])

  const anthropic = result.channels[1]!
  assert.equal(anthropic.groups[0]!.apiKey, 'sk-ant-secret')
  assert.equal(anthropic.groups[0]!.models[0]!.scriptId, 'anthropic-text')

  const google = result.channels[2]!
  assert.equal(google.groups[0]!.apiKey, 'tarness-local')
  assert.deepEqual(google.groups[0]!.models.map(model => model.scriptId), ['gemini-text', 'gemini-image', 'gemini-video'])

  const local = result.channels[3]!
  assert.equal(local.groups[0]!.models[0]!.scriptId, 'openai-text')
  assert.equal(local.groups[0]!.apiKey, 'tarness-local')

  assert.equal(result.skipped.length, 7)
  assert.ok(result.skipped.some(reason => reason.includes('停用渠道') && reason.includes('已停用')))
  assert.ok(result.skipped.some(reason => reason.includes('托管登录')))
  assert.ok(result.skipped.some(reason => reason.includes('无地址') && reason.includes('缺少')))
  assert.ok(result.skipped.some(reason => reason.includes('OAuth')))
  assert.ok(result.skipped.some(reason => reason.includes('TARNESS_MISSING_KEY')))
  assert.ok(result.skipped.some(reason => reason.includes('空模型')))
  assert.ok(result.skipped.some(reason => reason.includes('命令凭据')))
  const skippedText = result.skipped.join('\n')
  assert.equal(skippedText.includes('sk-secret-openai'), false)
  assert.equal(skippedText.includes('sk-hidden-value'), false)
  assert.equal(skippedText.includes('oauth-secret-token'), false)
})

test('infers capability from model name and skips duplicate or unsupported models', () => {
  const config: CanvasModelConfigLike = {
    providers: [{
      id: 'mixed',
      name: '混合',
      api: 'openai-completions',
      endpointUrl: 'https://api.example.com/v1',
      enabled: true,
      auth: { type: 'api-key', apiKey: 'k' },
      models: [
        { id: 'qwen3-vl-plus', kind: 'chat' },
        { id: 'flux-pro' },
        { id: 'seedance-2-mini' },
        { id: 'whisper-large', kind: 'stt' },
        { id: '   ', name: 'ignored-empty' },
        { id: 'image-fallback' },
        { id: 'image-fallback' },
        { id: 'speech-chat', kind: 'chat', api: 'openai-chat-audio' },
        { id: 'gpt-4o-mini-tts', api: 'openai-chat-audio' },
      ],
    }],
  }
  const result = mapModelConfigToCanvasChannels(config, { env: {} })
  assert.deepEqual(result.channels[0]!.groups[0]!.models, [
    { name: 'qwen3-vl-plus', capability: 'text', scriptId: 'openai-chat-text' },
    { name: 'flux-pro', capability: 'image', scriptId: 'openai-image' },
    { name: 'seedance-2-mini', capability: 'video', scriptId: 'openai-video' },
    { name: 'image-fallback', capability: 'image', scriptId: 'openai-image' },
    { name: 'speech-chat', capability: 'text', scriptId: 'openai-chat-text' },
    { name: 'gpt-4o-mini-tts', capability: 'audio', scriptId: 'openai-chat-audio' },
  ])
})

test('syncCanvasChannels PUTs channels and clientId to the local canvas service', async () => {
  const requests: Array<{ method?: string; url?: string; body: unknown }> = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => { raw += String(chunk) })
    request.on('end', () => {
      requests.push({ method: request.method, url: request.url, body: raw ? JSON.parse(raw) : undefined })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const baseUrl = `http://127.0.0.1:${address.port}`
    await syncCanvasChannels(baseUrl, [{
      id: 'tarness-openai',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      groups: [{ id: 'g', name: 'OpenAI', apiKey: 'sk-live', models: [{ name: 'gpt-5', capability: 'text', scriptId: 'openai-chat-text' }] }],
    }])
    assert.deepEqual(requests, [{
      method: 'PUT',
      url: '/api/channels',
      body: {
        clientId: CANVAS_CLIENT_ID,
        channels: [{
          id: 'tarness-openai',
          name: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          groups: [{ id: 'g', name: 'OpenAI', apiKey: 'sk-live', models: [{ name: 'gpt-5', capability: 'text', scriptId: 'openai-chat-text' }] }],
        }],
      },
    }])
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('syncCanvasChannels surfaces local service failures', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'schema rejected' }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    await assert.rejects(
      () => syncCanvasChannels(`http://127.0.0.1:${address.port}`, []),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /500/)
        assert.match(error.message, /schema rejected/)
        return true
      },
    )
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('countPublicChannelModels counts nested channel models defensively', () => {
  assert.equal(countPublicChannelModels(null), 0)
  assert.equal(countPublicChannelModels({ channels: [] }), 0)
  assert.equal(countPublicChannelModels({ channels: [{ groups: [{ models: [1, 2] }, { models: [3] }, {}] }, { groups: 'bad' }] }), 3)
})
