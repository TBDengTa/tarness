/** Built-in design MCP server: contrast, palettes, type scales, and token validation. */

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { checkContrast, generatePalette, suggestTypeScale, validateTokens } from './design.ts'

export const DESIGN_TOOL_PREFIX = 'tarness_design_'

export const DESIGN_MCP_TOOL_NAMES = [
  'tarness_design_check_contrast',
  'tarness_design_generate_palette',
  'tarness_design_type_scale',
  'tarness_design_validate_tokens',
] as const

function jsonResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

function guarded(work: () => unknown): CallToolResult {
  try {
    return jsonResult(work())
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error))
  }
}

/**
 * Build the design MCP server with deterministic offline tools.
 * @returns an MCP server with `tarness_design_` tools registered.
 */
export function createDesignMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'tarness-design', version: '0.2.3-alpha.4' },
    { capabilities: { tools: { listChanged: false } } },
  )

  server.registerTool('tarness_design_check_contrast', {
    title: 'Check WCAG color contrast',
    description: 'Compute the WCAG contrast ratio for two hex colors and report AA/AAA pass flags.',
    inputSchema: z.object({
      foreground: z.string().describe('Foreground hex color, e.g. #1f2937'),
      background: z.string().describe('Background hex color, e.g. #ffffff'),
      large: z.boolean().optional().describe('Use the 3:1 large-text threshold'),
      ui: z.boolean().optional().describe('Use the 3:1 non-text UI threshold'),
    }),
  }, input => guarded(() => checkContrast(input.foreground, input.background, {
    ...(input.large === undefined ? {} : { large: input.large }),
    ...(input.ui === undefined ? {} : { ui: input.ui }),
  })))

  server.registerTool('tarness_design_generate_palette', {
    title: 'Generate color palette',
    description: 'Generate a 50..950 shade palette from one base hex color while preserving hue.',
    inputSchema: z.object({ base: z.string().describe('Base hex color used for the 500 shade') }),
  }, ({ base }) => guarded(() => generatePalette(base)))

  server.registerTool('tarness_design_type_scale', {
    title: 'Suggest modular type scale',
    description: 'Compute a modular typography scale in px and rem from a base size and ratio.',
    inputSchema: z.object({
      baseSize: z.number().optional().describe('Base font size in px, defaults to 16'),
      ratio: z.number().optional().describe('Scale ratio, defaults to 1.25'),
      steps: z.number().int().optional().describe('Number of steps above base, 1..6'),
    }),
  }, input => guarded(() => suggestTypeScale({
    ...(input.baseSize === undefined ? {} : { baseSize: input.baseSize }),
    ...(input.ratio === undefined ? {} : { ratio: input.ratio }),
    ...(input.steps === undefined ? {} : { steps: input.steps }),
  })))

  server.registerTool('tarness_design_validate_tokens', {
    title: 'Validate design tokens',
    description: 'Validate color/spacing/font tokens and optional contrast pairs (token names or hex colors).',
    inputSchema: z.object({
      colors: z.record(z.string(), z.string()).optional(),
      spacing: z.array(z.number()).optional(),
      fontSizes: z.record(z.string(), z.number()).optional(),
      contrastPairs: z.array(z.object({
        foreground: z.string(),
        background: z.string(),
        label: z.string().optional(),
        large: z.boolean().optional(),
      })).optional(),
    }),
  }, input => guarded(() => validateTokens({
    ...(input.colors === undefined ? {} : { colors: input.colors }),
    ...(input.spacing === undefined ? {} : { spacing: input.spacing }),
    ...(input.fontSizes === undefined ? {} : { fontSizes: input.fontSizes }),
    ...(input.contrastPairs === undefined ? {} : {
      contrastPairs: input.contrastPairs.map(pair => ({
        foreground: pair.foreground,
        background: pair.background,
        ...(pair.label === undefined ? {} : { label: pair.label }),
        ...(pair.large === undefined ? {} : { large: pair.large }),
      })),
    }),
  })))

  return server
}
