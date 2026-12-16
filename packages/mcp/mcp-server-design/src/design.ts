/** Color, contrast, type scale, and design token helpers for the design MCP server. */

export interface Rgb { r: number; g: number; b: number }

export function normalizeHex(input: string): string {
  const value = input.trim().toLowerCase()
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/u.exec(value)
  if (short !== null) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`
  if (/^#[0-9a-f]{6}$/u.test(value)) return value
  throw new Error(`invalid hex color: ${input}`)
}

export function hexToRgb(hex: string): Rgb {
  const normalized = normalizeHex(hex)
  return {
    r: Number.parseInt(normalized.slice(1, 3), 16),
    g: Number.parseInt(normalized.slice(3, 5), 16),
    b: Number.parseInt(normalized.slice(5, 7), 16),
  }
}

function channelToLinear(value: number): number {
  const channel = value / 255
  return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex)
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b)
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground)
  const b = relativeLuminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

export interface ContrastResult {
  foreground: string
  background: string
  ratio: number
  required: number
  passes: boolean
  aaNormal: boolean
  aaLarge: boolean
  aaaNormal: boolean
}

/**
 * Check WCAG contrast for a foreground/background pair.
 * @param foreground - hex color.
 * @param background - hex color.
 * @param options - set `large` or `ui` for the 3:1 threshold.
 * @returns rounded ratio and pass flags.
 */
export function checkContrast(foreground: string, background: string, options: { large?: boolean; ui?: boolean } = {}): ContrastResult {
  const fg = normalizeHex(foreground)
  const bg = normalizeHex(background)
  const ratio = contrastRatio(fg, bg)
  const required = options.large === true || options.ui === true ? 3 : 4.5
  return {
    foreground: fg,
    background: bg,
    ratio: Math.round(ratio * 100) / 100,
    required,
    passes: ratio + 1e-9 >= required,
    aaNormal: ratio + 1e-9 >= 4.5,
    aaLarge: ratio + 1e-9 >= 3,
    aaaNormal: ratio + 1e-9 >= 7,
  }
}

function rgbToHsl({ r, g, b }: Rgb): { h: number; s: number; l: number } {
  const red = r / 255
  const green = g / 255
  const blue = b / 255
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const delta = max - min
  const l = (max + min) / 2
  if (delta === 0) return { h: 0, s: 0, l }
  const s = delta / (1 - Math.abs(2 * l - 1))
  let h: number
  if (max === red) h = ((green - blue) / delta) % 6
  else if (max === green) h = (blue - red) / delta + 2
  else h = (red - green) / delta + 4
  h *= 60
  if (h < 0) h += 360
  return { h, s, l }
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let rgb: [number, number, number]
  if (h < 60) rgb = [c, x, 0]
  else if (h < 120) rgb = [x, c, 0]
  else if (h < 180) rgb = [0, c, x]
  else if (h < 240) rgb = [0, x, c]
  else if (h < 300) rgb = [x, 0, c]
  else rgb = [c, 0, x]
  const toHex = (value: number): string => Math.round(Math.min(1, Math.max(0, value + m)) * 255).toString(16).padStart(2, '0')
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`
}

const PALETTE_STEPS = [
  [50, 0.97], [100, 0.94], [200, 0.87], [300, 0.78], [400, 0.66], [500, 0.54],
  [600, 0.43], [700, 0.34], [800, 0.26], [900, 0.18], [950, 0.12],
] as const

export interface PaletteResult {
  base: string
  hue: number
  saturation: number
  lightness: number
  shades: Record<string, string>
}

/**
 * Generate a 50..950 shade palette that preserves the base hue.
 * @param base - base hex color (used verbatim for the 500 step).
 * @returns palette metadata and hex shades.
 */
export function generatePalette(base: string): PaletteResult {
  const normalized = normalizeHex(base)
  const hsl = rgbToHsl(hexToRgb(normalized))
  const shades: Record<string, string> = {}
  for (const [step, lightness] of PALETTE_STEPS) {
    const saturationScale = lightness > 0.9 ? 0.75 : lightness < 0.2 ? 0.85 : 1
    shades[String(step)] = step === 500 ? normalized : hslToHex(hsl.h, hsl.s * saturationScale, lightness)
  }
  return {
    base: normalized,
    hue: Math.round(hsl.h * 10) / 10,
    saturation: Math.round(hsl.s * 1000) / 1000,
    lightness: Math.round(hsl.l * 1000) / 1000,
    shades,
  }
}

export interface TypeScaleOptions {
  baseSize?: number
  ratio?: number
  steps?: number
}

const TYPE_NAMES = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl'] as const

/**
 * Compute a modular type scale in px and rem.
 * @param options - base size in px, ratio, and number of steps above base (1..6).
 * @returns scale entries from xs/sm up to the requested step.
 */
export function suggestTypeScale(options: TypeScaleOptions = {}): {
  baseSize: number
  ratio: number
  scale: Array<{ name: string; px: number; rem: number }>
} {
  const baseSize = options.baseSize ?? 16
  const ratio = options.ratio ?? 1.25
  const steps = options.steps ?? 4
  if (!(baseSize >= 8 && baseSize <= 32)) throw new Error('baseSize must be between 8 and 32 px')
  if (!(ratio > 1 && ratio <= 2)) throw new Error('ratio must be greater than 1 and at most 2')
  if (!Number.isInteger(steps) || steps < 1 || steps > 6) throw new Error('steps must be an integer from 1 to 6')
  const offsets = [-2, -1, 0, ...Array.from({ length: steps }, (_, index) => index + 1)]
  const scale = offsets.map((offset, index) => {
    const px = Math.round(baseSize * (ratio ** offset) * 100) / 100
    const name = TYPE_NAMES[index] ?? `step-${index}`
    return { name, px, rem: Math.round((px / 16) * 10000) / 10000 }
  })
  return { baseSize, ratio, scale }
}

export interface TokenValidationInput {
  colors?: Record<string, string>
  spacing?: number[]
  fontSizes?: Record<string, number>
  contrastPairs?: Array<{ foreground: string; background: string; label?: string; large?: boolean }>
}

export interface TokenFinding {
  severity: 'error' | 'warning'
  rule: string
  message: string
}

export interface TokenValidationResult {
  findings: TokenFinding[]
  passed: boolean
  checkedPairs: number
}

/**
 * Validate design tokens: color syntax, monotonic spacing, font sizes, and contrast pairs.
 * @param input - token groups and optional contrast pairs (hex or color token names).
 * @returns findings and pass status.
 */
export function validateTokens(input: TokenValidationInput): TokenValidationResult {
  const findings: TokenFinding[] = []
  const colors: Record<string, string> = {}
  for (const [name, value] of Object.entries(input.colors ?? {})) {
    try {
      colors[name] = normalizeHex(value)
    } catch {
      findings.push({ severity: 'error', rule: 'invalid-color', message: `color token "${name}" is not a valid hex color: ${value}` })
    }
  }
  const spacing = input.spacing ?? []
  if (spacing.length > 0) {
    for (const value of spacing) {
      if (!(typeof value === 'number' && Number.isFinite(value) && value > 0)) {
        findings.push({ severity: 'error', rule: 'invalid-spacing', message: `spacing value must be a positive number: ${String(value)}` })
      }
    }
    for (let index = 1; index < spacing.length; index += 1) {
      const current = spacing[index]
      const previous = spacing[index - 1]
      if (current === undefined || previous === undefined || current <= previous) {
        findings.push({ severity: 'error', rule: 'spacing-order', message: `spacing must be strictly ascending at index ${index}: ${previous} -> ${current}` })
        break
      }
    }
    if (spacing.length < 4) findings.push({ severity: 'warning', rule: 'spacing-scale', message: 'spacing scale has fewer than 4 steps' })
  }
  for (const [name, size] of Object.entries(input.fontSizes ?? {})) {
    if (!(typeof size === 'number' && Number.isFinite(size) && size >= 10 && size <= 96)) {
      findings.push({ severity: 'error', rule: 'invalid-font-size', message: `font size "${name}" should be between 10 and 96 px: ${String(size)}` })
    }
  }
  let checkedPairs = 0
  const resolveColor = (value: string): string => {
    const direct = colors[value] ?? colors[value.replace(/^color\./u, '')]
    return direct ?? normalizeHex(value)
  }
  for (const [index, pair] of (input.contrastPairs ?? []).entries()) {
    const label = pair.label ?? `pair #${index + 1}`
    try {
      const result = checkContrast(resolveColor(pair.foreground), resolveColor(pair.background), pair.large === true ? { large: true } : {})
      checkedPairs += 1
      if (!result.passes) {
        findings.push({
          severity: 'error', rule: 'contrast', message: `${label}: ${result.foreground} on ${result.background} is ${result.ratio}:1, below required ${result.required}:1`,
        })
      }
    } catch (error) {
      findings.push({ severity: 'error', rule: 'contrast-color', message: `${label}: ${error instanceof Error ? error.message : String(error)}` })
    }
  }
  return { findings, passed: !findings.some(finding => finding.severity === 'error'), checkedPairs }
}
