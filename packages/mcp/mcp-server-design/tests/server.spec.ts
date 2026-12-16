import { describe, expect, it } from 'vitest'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { checkContrast, createDesignMcpServer, DESIGN_MCP_TOOL_NAMES, generatePalette, suggestTypeScale, validateTokens } from '../src/index.ts'

async function connect() {
  const server = createDesignMcpServer()
  const client = new Client({ name: 'tarness-design-mcp-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return { client, close: async () => { await client.close() } }
}

function text(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? []
  return content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

describe('built-in design MCP server', () => {
  it('lists tarness_design_ tools', async () => {
    const { client, close } = await connect()
    try {
      const listed = await client.listTools()
      expect(listed.tools.map(tool => tool.name)).toEqual([...DESIGN_MCP_TOOL_NAMES])
      for (const tool of listed.tools) expect(tool.name.startsWith('tarness_design_')).toBe(true)
    } finally {
      await close()
    }
  })

  it('computes WCAG contrast and reports AA/AAA flags', () => {
    const blackOnWhite = checkContrast('#000', '#fff')
    expect(blackOnWhite.ratio).toBe(21)
    expect(blackOnWhite).toMatchObject({ passes: true, aaNormal: true, aaaNormal: true })
    const low = checkContrast('#777777', '#ffffff')
    expect(low.passes).toBe(false)
    expect(low.aaLarge).toBe(true)
    expect(checkContrast('#777777', '#ffffff', { large: true }).passes).toBe(true)
    expect(() => checkContrast('red', '#fff')).toThrow(/invalid hex/u)
  })

  it('generates palettes, type scales, and validates tokens', async () => {
    const palette = generatePalette('#2563EB')
    expect(palette.base).toBe('#2563eb')
    expect(Object.keys(palette.shades)).toEqual(['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'])
    expect(palette.shades['500']).toBe('#2563eb')
    for (const value of Object.values(palette.shades)) expect(value).toMatch(/^#[0-9a-f]{6}$/u)

    const scale = suggestTypeScale({ baseSize: 16, ratio: 1.25, steps: 3 })
    expect(scale.scale.map(entry => entry.name)).toEqual(['xs', 'sm', 'base', 'lg', 'xl', '2xl'])
    expect(scale.scale.find(entry => entry.name === 'base')).toEqual({ name: 'base', px: 16, rem: 1 })
    expect(scale.scale.at(-1)?.px).toBeGreaterThan(16)

    const valid = validateTokens({
      colors: { text: '#111827', surface: '#ffffff', brand: '#2563eb' },
      spacing: [4, 8, 12, 16],
      fontSizes: { body: 16 },
      contrastPairs: [{ foreground: 'text', background: 'surface', label: 'body' }],
    })
    expect(valid).toMatchObject({ passed: true, checkedPairs: 1, findings: [] })
    const invalid = validateTokens({
      colors: { text: '#999999', surface: '#ffffff', bad: 'blue' },
      spacing: [8, 4],
      contrastPairs: [{ foreground: 'text', background: 'surface' }],
    })
    expect(invalid.passed).toBe(false)
    expect(invalid.findings.map(finding => finding.rule)).toEqual(expect.arrayContaining(['invalid-color', 'spacing-order', 'contrast']))

    const { client, close } = await connect()
    try {
      const contrast = await client.callTool({ name: 'tarness_design_check_contrast', arguments: { foreground: '#000000', background: '#ffffff' } })
      expect(JSON.parse(text(contrast))).toMatchObject({ ratio: 21, passes: true })
      const result = await client.callTool({ name: 'tarness_design_generate_palette', arguments: { base: '#2563eb' } })
      const palette = JSON.parse(text(result)) as { shades: Record<string, string> }
      expect(palette.shades['500']).toBe('#2563eb')
      const bad = await client.callTool({ name: 'tarness_design_check_contrast', arguments: { foreground: 'nope', background: '#ffffff' } })
      expect(bad.isError).toBe(true)
    } finally {
      await close()
    }
  })
})
