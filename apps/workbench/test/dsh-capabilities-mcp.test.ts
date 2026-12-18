import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  BUILTIN_PLUGIN_MARKET_URL,
  createDshCapabilityAdapters,
  dshCapabilityPrefsPath,
  dshProfileDirectory,
  MCP_CATALOG,
} from '../src/dsh-capabilities.js'

function tempProfile(): string {
  const root = mkdtempSync(join(tmpdir(), 'tarness-cap-'))
  mkdirSync(dshProfileDirectory(root), { recursive: true })
  writeFileSync(
    join(dshProfileDirectory(root), 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-sdk',
      private: true,
      dependencies: { '@tarness/dsh-base': 'workspace:*', '@tarness/dsh-sdk-app': 'workspace:*' },
      dsh: { profile: { bundles: ['@tarness/dsh-base', '@tarness/dsh-sdk-app'] } },
    }, null, 2),
  )
  return root
}

test('MCP catalog installs into the profile directory and launches with Node (no npx)', async () => {
  const profile = tempProfile()
  try {
    const installedPaths: string[] = []
    const installedPackages: string[] = []
    const fakeServer = join(profile, 'fake-mcp-server.mjs')
    writeFileSync(fakeServer, [
      "import readline from 'node:readline';",
      "const rl = readline.createInterface({ input: process.stdin });",
      "rl.on('line', (line) => {",
      '  let msg; try { msg = JSON.parse(line); } catch { return; }',
      "  if (msg.id === 2) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'a' }, { name: 'b' }] } }) + '\\n');",
      "  if (msg.id === 1) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) + '\\n');",
      '});',
    ].join('\n'))
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      installMcpPackage: async ({ installRoot, packageName }) => {
        installedPaths.push(installRoot)
        installedPackages.push(packageName)
        return { entryPath: fakeServer, version: '9.9.9' }
      },
    })

    const before = await adapters.mcp.get()
    assert.equal(before.catalog?.length, MCP_CATALOG.length)
    assert.ok(before.catalog?.every(entry => entry.installed === false))

    const installed = await adapters.mcp.install({
      id: 'memory',
      values: {},
    })
    assert.equal(installed.applied, true)
    assert.match(installed.message ?? '', /memory|记忆图谱/u)
    assert.equal(installedPaths.length, 1)
    assert.ok(installedPaths[0]?.includes(join('dsh-home', 'mcp-servers', 'memory')))
    assert.equal(installedPackages[0], '@modelcontextprotocol/server-memory')

    const prefs = JSON.parse(readFileSync(dshCapabilityPrefsPath(profile), 'utf8')) as {
      customMcp: Record<string, { command: string; args: string[]; env: Record<string, string>; version: string }>
    }
    const record = prefs.customMcp.memory
    assert.ok(record !== undefined)
    assert.equal(record.command, process.execPath)
    assert.deepEqual(record.args, [fakeServer])
    assert.equal(record.version, '9.9.9')
    assert.equal(record.command.toLowerCase().includes('npx'), false)

    const after = await adapters.mcp.get()
    assert.equal(after.catalog?.find(entry => entry.id === 'memory')?.installed, true)
    assert.ok(after.servers.some(server => server.name === 'memory' && server.sourceLabel === '目录'))

    const probe = await adapters.mcp.test({ name: 'memory' })
    assert.equal(probe.ok, true)
    assert.equal(probe.toolCount, 2)

    const disabled = await adapters.mcp.setEnabled({ name: 'memory', enabled: false })
    assert.equal(disabled.applied, true)
    const afterDisable = await adapters.mcp.get()
    assert.equal(afterDisable.servers.find(server => server.name === 'memory')?.enabled, false)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('MCP catalog validates required fields and argument/env mapping', async () => {
  const profile = tempProfile()
  try {
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      installMcpPackage: async () => ({ entryPath: '/fake/entry.js', version: '1.0.0' }),
    })

    const missing = await adapters.mcp.install({ id: 'github', values: {} })
    assert.equal(missing.applied, false)
    assert.match(missing.message ?? '', /Personal Access Token/u)

    const installed = await adapters.mcp.install({
      id: 'github',
      values: { token: 'ghp_secret' },
    })
    assert.equal(installed.applied, true)
    const prefs = JSON.parse(readFileSync(dshCapabilityPrefsPath(profile), 'utf8')) as {
      customMcp: Record<string, { env: Record<string, string> }>
    }
    assert.equal(prefs.customMcp.github?.env.GITHUB_PERSONAL_ACCESS_TOKEN, 'ghp_secret')

    const filesystem = await adapters.mcp.install({ id: 'filesystem', values: {} })
    assert.equal(filesystem.applied, true)
    const prefs2 = JSON.parse(readFileSync(dshCapabilityPrefsPath(profile), 'utf8')) as {
      customMcp: Record<string, { args: string[] }>
    }
    assert.deepEqual(prefs2.customMcp.filesystem?.args.slice(1), ['.'])

    const unknown = await adapters.mcp.install({ id: 'not-a-server', values: {} })
    assert.equal(unknown.applied, false)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('plugin market uses the built-in public index, filters dsh plugins and installs into the profile', async () => {
  const profile = tempProfile()
  try {
    const market = {
      format: 1,
      title: { zh: '测试插件市场', en: 'Test market' },
      plugins: [
        {
          name: 'dsh-pet',
          title: { zh: '桌面宠物', en: 'Desktop pet' },
          description: { zh: '可爱的桌面宠物插件', en: 'A cute desktop pet' },
          author: 'someone',
          metadata: { category: 'appearance', labels: ['install-verified'], sortKeys: { stars: 1200 } },
          versions: [{ version: '0.4.14', source: { type: 'npm' }, engines: { dsh: '>=0.2.0-rc.1' } }],
        },
        {
          name: 'dsh-agent-teams',
          title: { en: 'Agent Teams' },
          description: { en: 'Team agents' },
          metadata: { category: 'ai', labels: ['install-verified'], sortKeys: { stars: 900 } },
          versions: [{ version: '0.1.34', source: { type: 'npm' }, engines: { dsh: '^0.2.0' } }],
        },
        {
          name: 'git-only-plugin',
          metadata: { labels: [] },
          versions: [{ version: '1.0.0', source: { type: 'git', url: 'https://example.com/x' }, engines: { dsh: '^0.2.0' } }],
        },
        {
          name: 'no-dsh-engine',
          metadata: { labels: [] },
          versions: [{ version: '1.0.0', source: { type: 'npm' }, engines: {} }],
        },
      ],
    }
    const installedCalls: string[] = []
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      fetchMarketIndex: async () => JSON.stringify(market),
      installPluginPackage: async ({ name, spec }) => {
        installedCalls.push(spec)
        const manifestPath = join(dshProfileDirectory(profile), 'package.json')
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
        manifest.dependencies[name] = spec.split('@').slice(-1)[0] ?? '0.0.0'
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
        return { bundle: true, version: spec.split('@').slice(-1)[0] }
      },
    })

    const page = await adapters.extensibility.market({ query: '', page: 1, pageSize: 30 })
    assert.equal(page.sourceUrl, BUILTIN_PLUGIN_MARKET_URL)
    assert.equal(page.total, 2)
    assert.deepEqual(page.plugins.map(plugin => plugin.name), ['dsh-pet', 'dsh-agent-teams'])
    assert.equal(page.plugins[0]?.installed, false)

    const filtered = await adapters.extensibility.market({ query: '宠物', page: 1, pageSize: 30 })
    assert.equal(filtered.total, 1)
    assert.equal(filtered.plugins[0]?.name, 'dsh-pet')

    const installed = await adapters.extensibility.install({ name: 'dsh-pet' })
    assert.equal(installed.applied, true)
    assert.deepEqual(installedCalls, ['dsh-pet@0.4.14'])
    const manifest = JSON.parse(readFileSync(join(dshProfileDirectory(profile), 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
    }
    assert.ok(manifest.dsh.profile.bundles.includes('dsh-pet'))

    const afterInstall = await adapters.extensibility.market({ query: '', page: 1, pageSize: 30 })
    assert.equal(afterInstall.plugins.find(plugin => plugin.name === 'dsh-pet')?.installed, true)

    const duplicate = await adapters.extensibility.install({ name: 'dsh-pet' })
    assert.equal(duplicate.applied, false)

    const blocked = await adapters.extensibility.install({ name: 'no-dsh-engine' })
    assert.equal(blocked.applied, false)

    const inventory = await adapters.extensibility.get()
    assert.equal(inventory.plugins.filter(plugin => plugin.srcLabel === '内置').length, 10)
    assert.ok(inventory.plugins.some(plugin => plugin.name === '@tarness/dsh-skill-builtin' && plugin.enabled))
    assert.ok(inventory.plugins.some(plugin => plugin.name === 'dsh-pet' && plugin.srcLabel === '市场' && plugin.enabled))

    // Installing an external plugin exposes it in the inventory and can be toggled.
    const adaptersWithExternal = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      fetchMarketIndex: async () => JSON.stringify(market),
    })
    const withExternal = await adaptersWithExternal.extensibility.get()
    assert.ok(withExternal.plugins.some(plugin => plugin.name === 'dsh-pet' && plugin.enabled))
    const off = await adaptersWithExternal.extensibility.setEnabled({ name: 'dsh-pet', enabled: false })
    assert.equal(off.applied, true)
    const builtinOff = await adaptersWithExternal.extensibility.setEnabled({ name: '@tarness/dsh-skill-builtin', enabled: false })
    assert.equal(builtinOff.applied, false)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('plugin market reports unavailableReason when the public index cannot be fetched', async () => {
  const profile = tempProfile()
  try {
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      fetchMarketIndex: async () => { throw new Error('network offline') },
    })
    const page = await adapters.extensibility.market({ page: 1 })
    assert.equal(page.plugins.length, 0)
    assert.match(page.unavailableReason ?? '', /network offline/u)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('plugin market switches to ClawHub with cursor paging, search and defensive mapping', async () => {
  const profile = tempProfile()
  try {
    const urls: string[] = []
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      fetchMarketIndex: async () => JSON.stringify({ format: 1, title: { en: 'Test DSH market' }, plugins: [] }),
      clawhubRegistryUrl: () => 'https://clawhub.test',
      fetchClawhubText: async (url) => {
        urls.push(url)
        if (url.includes('/search?')) {
          return JSON.stringify({
            results: [
              {
                score: 100,
                package: {
                  name: '@openclaw/calendar',
                  displayName: 'Calendar',
                  summary: 'Calendar planner plugin',
                  family: 'code-plugin',
                  categories: ['productivity'],
                  ownerHandle: 'openclaw',
                  latestVersion: '2026.9.2',
                  stats: { downloads: 3210 },
                  isOfficial: true,
                },
              },
              {
                name: 'other-plugin',
                summary: 'Other category',
                category: 'developer-tools',
                latestVersion: { version: '1.0.0' },
              },
            ],
          })
        }
        return JSON.stringify({
          items: [
            {
              name: '@openclaw/discord',
              displayName: 'Discord',
              summary: 'Discord integration',
              family: 'code-plugin',
              category: 'communication',
              owner: { handle: 'openclaw' },
              tags: { latest: '2026.9.2' },
              stats: { downloads: 12000 },
              isOfficial: true,
            },
            {
              name: 'bundle-plugin',
              description: 'Bundle description',
              family: 'bundle-plugin',
              version: '0.4.0',
            },
            { displayName: 'missing name gets skipped' },
          ],
          nextCursor: 'cursor-2',
        })
      },
    })

    const first = await adapters.extensibility.market({ source: 'clawhub', page: 1, pageSize: 12, cursor: 'cursor-1' })
    assert.equal(first.sourceId, 'clawhub')
    assert.equal(first.source, 'ClawHub 插件市场')
    assert.equal(first.sourceUrl, 'https://clawhub.test/api/v1/plugins')
    assert.equal(first.nextCursor, 'cursor-2')
    assert.equal(first.plugins.length, 2)
    assert.equal(first.plugins[0]?.title, 'Discord')
    assert.equal(first.plugins[0]?.author, 'openclaw')
    assert.equal(first.plugins[0]?.version, '2026.9.2')
    assert.equal(first.plugins[0]?.downloads, 12000)
    assert.equal(first.plugins[0]?.official, true)
    assert.equal(first.plugins[0]?.source, 'clawhub')
    assert.equal(first.plugins[1]?.family, 'bundle-plugin')
    assert.ok(urls[0]?.includes('/api/v1/plugins?limit=12&cursor=cursor-1'))

    const search = await adapters.extensibility.market({ source: 'clawhub', query: 'calendar', category: 'productivity', page: 1, pageSize: 12 })
    assert.equal(search.sourceId, 'clawhub')
    assert.equal(search.total, 1)
    assert.equal(search.plugins[0]?.name, '@openclaw/calendar')
    assert.equal(search.plugins[0]?.author, 'openclaw')
    assert.equal(search.plugins[0]?.category, 'productivity')
    assert.equal(search.plugins[0]?.official, true)
    assert.ok(urls[1]?.includes('/api/v1/plugins/search?q=calendar&limit=100'))

    const dsh = await adapters.extensibility.market({ source: 'dsh', page: 1, pageSize: 12 })
    assert.equal(dsh.sourceId, 'dsh')

    const offline = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      fetchClawhubText: async () => { throw new Error('clawhub offline') },
    })
    const failed = await offline.extensibility.market({ source: 'clawhub', page: 1 })
    assert.equal(failed.sourceId, 'clawhub')
    assert.equal(failed.plugins.length, 0)
    assert.match(failed.unavailableReason ?? '', /clawhub offline/u)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('ClawHub plugin install keeps the DSH bundle check and reports OpenClaw incompatibility', async () => {
  const profile = tempProfile()
  try {
    const calls: string[] = []
    const adapters = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      installPluginPackage: async ({ name, spec }) => {
        calls.push(`${name}|${spec}`)
        return { bundle: false, version: '2026.9.2' }
      },
    })
    const rejected = await adapters.extensibility.install({ source: 'clawhub', name: '@openclaw/discord', version: '2026.9.2' })
    assert.equal(rejected.applied, false)
    assert.match(rejected.message ?? '', /OpenClaw/u)
    assert.match(rejected.message ?? '', /dsh\.bundle\.patch/u)
    assert.deepEqual(calls, ['@openclaw/discord|@openclaw/discord@2026.9.2'])

    const compatible = createDshCapabilityAdapters({
      profileDirectory: profile,
      getCwd: () => profile,
      nodeExecutable: process.execPath,
      installPluginPackage: async ({ name, spec }) => {
        const manifestPath = join(dshProfileDirectory(profile), 'package.json')
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
        manifest.dependencies[name] = spec.split('@').slice(-1)[0] ?? '0.0.0'
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
        return { bundle: true, version: '1.0.0' }
      },
    })
    const installed = await compatible.extensibility.install({ source: 'clawhub', name: 'dsh-compatible-from-clawhub', version: '1.0.0' })
    assert.equal(installed.applied, true)
    const manifest = JSON.parse(readFileSync(join(dshProfileDirectory(profile), 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
    }
    assert.ok(manifest.dsh.profile.bundles.includes('dsh-compatible-from-clawhub'))
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})