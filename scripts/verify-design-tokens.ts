/**
 * Keep the design tokens one layer, and keep hand-written colours from spreading.
 *
 * `apps/workbench-renderer/src/styles/tokens.css` already is the token layer: `:root` holds the
 * theme-independent scale, one block holds the light palette, one holds the dark palette, and a
 * trailing block aliases older names onto those. What was missing is anything that keeps the next
 * panel from starting a fifth style, so this gate enforces three properties of that file set:
 *
 * - `dangling-reference`: a `var(--x)` written inside `tokens.css` must name a property that file
 *   declares. A typo such as `var(--accent-softerr)` does not fail a build, does not fail lint and
 *   does not fail a screenshot in the theme someone happened to open; it renders as nothing.
 * - `light-only-colour`: a colour literal declared in a non-dark `:root` block must also be
 *   declared in the dark block. An alias (`--x: var(--y)`) is exempt: it is defined once and
 *   resolves per theme, which is the point of aliases. A literal that exists only in light leaves
 *   `var(--x)` empty in dark, and the declaration using it silently falls back to `inherit` or the
 *   initial value rather than to the colour someone validated.
 * - `colour-budget`: hand-written colour literals outside the palette files must not exceed the
 *   count recorded per file in `scripts/design-tokens.baseline.json`. The baseline only shrinks,
 *   which is how the queue becomes shorter instead of longer: a file that gains one has to pay
 *   for it by removing another. Mask declarations are exempt - `mask-image: linear-gradient(#000,
 *   transparent)` says "opaque to transparent", not "black"; counting those put 47 entries in the
 *   queue that no token could ever serve.
 *
 * Scope is every tracked `.css` file under the Renderer that is not vendored. Styles embedded in
 * TypeScript strings are out of scope, as they are for `verify-css-selectors`. Run with `--update`
 * to rewrite the baseline after removing literals.
 */

import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

/** Gate id, as `run-gates` reports it. */
export const GATE = 'verify-design-tokens'

/** Stylesheet whose declarations describe the token layer itself. */
export const TOKENS_FILE = 'apps/workbench-renderer/src/styles/tokens.css'

/**
 * Stylesheets allowed to state colour literals: the two palette files define what the tokens mean,
 * so a hex value there is the definition rather than a bypass.
 */
export const PALETTE_FILES: readonly string[] = [TOKENS_FILE, 'apps/workbench-renderer/src/styles/light.css']

/** Renderer root whose stylesheets are scanned for the colour budget. */
export const STYLES_ROOT = 'apps/workbench-renderer/src'

/** Where the per-file colour budget is recorded. */
export const BASELINE_FILE = 'scripts/design-tokens.baseline.json'

/** Why a stylesheet is rejected. */
export type DesignTokenDefect = 'dangling-reference' | 'light-only-colour' | 'colour-over-budget' | 'stale-baseline'

/** One finding, addressed to a file and line. */
export interface DesignTokenFinding {
  /** Repository-relative path with forward slashes. */
  readonly file: string
  /** One-based line of the declaration or reference. */
  readonly line: number
  readonly defect: DesignTokenDefect
  /** The property, reference or file the finding is about. */
  readonly subject: string
  /** One sentence a reader can act on. */
  readonly detail: string
}

/** One custom-property declaration. */
export interface Declaration {
  /** Property name, including the leading `--`. */
  readonly property: string
  /** Declared value, comments removed and whitespace collapsed. */
  readonly value: string
  /** One-based line of the declaration. */
  readonly line: number
}

/** One selector block, with the selector text that introduced it. */
export interface CssBlock {
  /** Selector list or at-rule prelude, comments removed and whitespace collapsed. */
  readonly selector: string
  /** One-based line of the block's opening brace. */
  readonly line: number
  /** Declarations of the block itself and of any nested block. */
  readonly declarations: readonly Declaration[]
}

/** What the baseline records. */
export interface ColourBaseline {
  readonly version: 1
  /** Literals across every scanned file, for the summary line. */
  readonly total: number
  /** Per-file counts; a file at zero is omitted. */
  readonly files: Readonly<Record<string, number>>
}

/** Colour literal forms this gate counts. Named colours such as `transparent` are not colours a
 * theme would swap, and `color-mix()` is built from tokens, so neither counts. */
const COLOUR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/gu

/** A value that is exactly one `var()` alias, which resolves per theme. */
const ALIAS_ONLY = /^var\(\s*--[A-Za-z0-9_-]+\s*\)$/u

/**
 * Remove comments while keeping line numbers stable.
 * @param css - stylesheet source.
 * @returns the source with comment bodies replaced by spaces.
 */
export function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, comment => comment.replace(/[^\n]/gu, ' '))
}

/**
 * Parse the block structure, flattening nested blocks into their selector's declarations.
 *
 * Nested CSS is rare here and the gate only needs declarations and the block they sit in, so a
 * flat walk is enough; `@media` preludes are kept as the selector so a reader can see where a
 * declaration came from.
 *
 * @param css - stylesheet source, comments already stripped.
 * @returns blocks in source order.
 */
export function parseBlocks(css: string): CssBlock[] {
  const blocks: CssBlock[] = []
  const lineAt = (index: number): number => css.slice(0, index).split('\n').length
  let index = 0
  let selectorStart = 0
  while (index < css.length) {
    const open = css.indexOf('{', index)
    if (open === -1) break
    const selector = css.slice(selectorStart, open).trim().replace(/\s+/gu, ' ')
    let depth = 1
    let cursor = open + 1
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === '{') depth += 1
      else if (css[cursor] === '}') depth -= 1
      cursor += 1
    }
    const body = css.slice(open + 1, cursor - 1)
    blocks.push({ selector, line: lineAt(open), declarations: parseDeclarations(body, open + 1, lineAt) })
    // A nested block leaves its own selector text behind, so resume after the closing brace and
    // let the next selector start there; nested selectors therefore attach to the outer block,
    // which is what the flattening above is for.
    index = cursor
    selectorStart = cursor
  }
  return blocks
}

/**
 * Read the custom-property declarations of a block body.
 * @param body - block body, comments already stripped.
 * @param offset - index of `body` inside the stylesheet, for line numbers.
 * @param lineAt - line lookup for an absolute index.
 * @returns declarations in source order.
 */
function parseDeclarations(body: string, offset: number, lineAt: (index: number) => number): Declaration[] {
  const declarations: Declaration[] = []
  for (const match of body.matchAll(/(--[A-Za-z0-9_-]+)\s*:([^;{}]*)/gu)) {
    declarations.push({
      property: match[1]!,
      value: match[2]!.trim().replace(/\s+/gu, ' '),
      line: lineAt(offset + (match.index ?? 0)),
    })
  }
  return declarations
}

/**
 * Whether a selector belongs to the dark theme.
 * @param selector - selector list of a block.
 * @returns `true` when the block only applies with `data-theme="dark"`.
 */
export function isDarkSelector(selector: string): boolean {
  return /data-theme\s*=\s*["']?dark/u.test(selector)
}

/**
 * Whether a selector defines tokens for the document root.
 * @param selector - selector list of a block.
 * @returns `true` when the block declares on `:root`.
 */
export function isRootSelector(selector: string): boolean {
  return /(^|,)\s*:root\b/u.test(selector)
}

/**
 * Find `var(--x)` references that name no property declared in the same file.
 * @param css - stylesheet source.
 * @returns findings, one per dangling reference.
 */
export function findDanglingReferences(css: string, file = TOKENS_FILE): DesignTokenFinding[] {
  const stripped = stripComments(css)
  const declared = new Set(parseBlocks(stripped).flatMap(block => block.declarations.map(entry => entry.property)))
  const findings: DesignTokenFinding[] = []
  for (const match of stripped.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/gu)) {
    const property = match[1]!
    if (declared.has(property)) continue
    findings.push({
      file,
      line: stripped.slice(0, match.index ?? 0).split('\n').length,
      defect: 'dangling-reference',
      subject: property,
      detail: `${property} is referenced but never declared in this file; the declaration using it renders as nothing.`,
    })
  }
  return findings
}

/**
 * Find colour literals stated only for the light theme.
 * @param css - stylesheet source.
 * @returns findings, one per literal missing a dark counterpart.
 */
export function findLightOnlyColours(css: string, file = TOKENS_FILE): DesignTokenFinding[] {
  const blocks = parseBlocks(stripComments(css))
  const dark = new Set(blocks.filter(block => isDarkSelector(block.selector)).flatMap(block => block.declarations.map(entry => entry.property)))
  const findings: DesignTokenFinding[] = []
  for (const block of blocks) {
    if (!isRootSelector(block.selector) || isDarkSelector(block.selector)) continue
    for (const entry of block.declarations) {
      if (ALIAS_ONLY.test(entry.value)) continue
      COLOUR_LITERAL.lastIndex = 0
      if (!COLOUR_LITERAL.test(entry.value)) continue
      if (dark.has(entry.property)) continue
      findings.push({
        file,
        line: entry.line,
        defect: 'light-only-colour',
        subject: entry.property,
        detail: `${entry.property} has a colour literal only in the light theme; in dark it resolves to nothing. Either declare it under [data-theme="dark"] or make it an alias of a themed token.`,
      })
    }
  }
  return findings
}

/** A mask declaration, whose colour literals mean opacity rather than colour. */
const MASK_DECLARATION = /(?<![\w-])(?:-webkit-)?mask(?:-image|-box-image|-border|-composite)?\s*:[^;}]*/gu

/**
 * Blank out mask declaration values, keeping offsets and line numbers.
 *
 * `#000` in `mask-image` is "fully opaque" and `#fff` is "fully transparent": both are the only
 * values that work, in either theme. A token there would be a token that must never be themed.
 *
 * @param css - stylesheet source, comments already stripped.
 * @returns the same source with mask values replaced by spaces.
 */
export function blankMaskValues(css: string): string {
  return css.replace(MASK_DECLARATION, match => match.replace(/[^\n]/gu, ' '))
}

/**
 * Count colour literals in one stylesheet, mask declarations included.
 * @param css - stylesheet source.
 * @returns the number of literals.
 */
export function countColourLiterals(css: string): number {
  const stripped = stripComments(css)
  return (stripped.match(COLOUR_LITERAL) ?? []).length
}

/**
 * Count the literals the budget is about: colours a theme would swap.
 * @param css - stylesheet source.
 * @returns the number of literals outside mask declarations.
 */
export function countBudgetLiterals(css: string): number {
  return countColourLiterals(blankMaskValues(stripComments(css)))
}

/**
 * Whether a stylesheet defines the palette rather than consuming it.
 * @param file - repository-relative path with forward slashes.
 * @returns `true` when the file is exempt from the budget.
 */
export function isPaletteFile(file: string): boolean {
  return PALETTE_FILES.includes(file)
}

/**
 * Count literals per scanned stylesheet.
 * @param files - repository-relative paths to scan.
 * @param read - reads a file, injectable for tests.
 * @returns counts, with zero-count files omitted, and the total.
 */
export function countByFile(
  files: readonly string[],
  read: (file: string) => string,
): { readonly total: number; readonly files: Record<string, number> } {
  const counts: Record<string, number> = {}
  let total = 0
  for (const file of files) {
    if (isPaletteFile(file)) continue
    const count = countBudgetLiterals(read(file))
    if (count === 0) continue
    counts[file] = count
    total += count
  }
  return { total, files: counts }
}

/**
 * Compare measured counts with the recorded baseline.
 * @param found - counts per file from {@link countByFile}.
 * @param baseline - recorded counts.
 * @returns findings for files over budget and for entries that no longer exist.
 */
export function compareColourBaseline(
  found: { readonly total: number; readonly files: Readonly<Record<string, number>> },
  baseline: ColourBaseline,
): DesignTokenFinding[] {
  const findings: DesignTokenFinding[] = []
  for (const [file, count] of Object.entries(found.files).sort(([a], [b]) => a.localeCompare(b))) {
    const allowed = baseline.files[file] ?? 0
    if (count <= allowed) continue
    findings.push({
      file,
      line: 0,
      defect: 'colour-over-budget',
      subject: String(count),
      detail: `${count} colour literals, budget ${allowed}. Use a token, or remove ${count - allowed} existing literal${count - allowed === 1 ? '' : 's'} in this file.`,
    })
  }
  for (const [file, allowed] of Object.entries(baseline.files).sort(([a], [b]) => a.localeCompare(b))) {
    const count = found.files[file] ?? 0
    if (count >= allowed) continue
    findings.push({
      file,
      line: 0,
      defect: 'stale-baseline',
      subject: String(allowed),
      detail: `baseline records ${allowed}, file now has ${count}. Run this gate with --update to lower it.`,
    })
  }
  return findings
}

/**
 * Every stylesheet in scope.
 * @returns repository-relative paths with forward slashes.
 */
export function stylesheetsInScope(repoRoot = root): string[] {
  // `verify-css-selectors` exempts this app wholesale, so its discovery cannot be reused: the
  // files this gate needs are exactly the ones that gate skips.
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return [...new Set(listed.split('\0').map(file => file.replaceAll('\\', '/')))]
    .filter(file => file.startsWith(`${STYLES_ROOT}/`) && file.endsWith('.css') && !file.includes('/vendor/'))
    .filter(file => (lstatSync(resolve(repoRoot, file), { throwIfNoEntry: false })?.isFile() ?? false))
    .sort()
}

/**
 * Run every check.
 * @param read - reads a repository-relative file, injectable for tests.
 * @param baseline - recorded counts.
 * @param files - stylesheets to measure; defaults to {@link stylesheetsInScope}.
 * @returns findings in a stable order.
 */
export function check(
  read: (file: string) => string,
  baseline: ColourBaseline,
  files: readonly string[] = stylesheetsInScope(),
): DesignTokenFinding[] {
  const tokens = read(TOKENS_FILE)
  const found = countByFile(files, read)
  return [
    ...findDanglingReferences(tokens),
    ...findLightOnlyColours(tokens),
    ...compareColourBaseline(found, baseline),
  ]
}

function main(): void {
  const read = (file: string): string => readFileSync(resolve(root, file), 'utf8')
  const update = process.argv.includes('--update')
  if (update) {
    const found = countByFile(stylesheetsInScope(), read)
    const baseline: ColourBaseline = { version: 1, total: found.total, files: found.files }
    writeFileSync(resolve(root, BASELINE_FILE), `${JSON.stringify(baseline, null, 2)}\n`)
    console.log(`${GATE}: baseline updated to ${found.total} literals across ${Object.keys(found.files).length} files`)
    return
  }
  const baseline = JSON.parse(read(BASELINE_FILE)) as ColourBaseline
  const findings = check(read, baseline)
  const measured = countByFile(stylesheetsInScope(), read)
  if (findings.length === 0) {
    console.log(`${GATE}: ${measured.total} colour literals across ${Object.keys(measured.files).length} files, all within budget`)
    return
  }
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line} ${finding.defect} ${finding.subject}\n  ${finding.detail}`)
  }
  console.error(`\n${GATE}: ${findings.length} finding${findings.length === 1 ? '' : 's'}`)
  process.exitCode = 1
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) main()