import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  BASELINE_FILE,
  TOKENS_FILE,
  check,
  compareColourBaseline,
  countByFile,
  countBudgetLiterals,
  countColourLiterals,
  findDanglingReferences,
  findLightOnlyColours,
  parseBlocks,
  type ColourBaseline,
} from './verify-design-tokens.ts'

const root = resolve(import.meta.dirname, '..')
const read = (file: string): string => readFileSync(resolve(root, file), 'utf8')
const baseline = JSON.parse(read(BASELINE_FILE)) as ColourBaseline

function defects(source: string): string[] {
  return [...findDanglingReferences(source), ...findLightOnlyColours(source)].map(finding => `${finding.defect} ${finding.subject}`)
}

describe('verify-design-tokens', () => {
  it('reads declarations with their line numbers', () => {
    const blocks = parseBlocks(':root {\n  --a: 1px;\n  --b: var(--a);\n}\n.dark { --c: red }\n')
    expect(blocks.map(block => block.selector)).toEqual([':root', '.dark'])
    expect(blocks[0]!.declarations).toEqual([
      { property: '--a', value: '1px', line: 2 },
      { property: '--b', value: 'var(--a)', line: 3 },
    ])
    expect(blocks[1]!.declarations).toEqual([{ property: '--c', value: 'red', line: 5 }])
  })

  it('resolves nested blocks into the selector that opened them', () => {
    const blocks = parseBlocks(':root { --a: 1px }\n@media (prefers-contrast) { :root { --a: 2px } }\n')
    expect(blocks.map(block => block.selector)).toEqual([':root', '@media (prefers-contrast)'])
    expect(blocks[1]!.declarations).toEqual([{ property: '--a', value: '2px', line: 2 }])
  })

  it('keeps line numbers stable through comments', () => {
    const source = ':root {\n  /* 两行\n     注释 */\n  --a: 1px;\n}\n'
    expect(parseBlocks(source.replace(/\/\*[\s\S]*?\*\//gu, comment => comment.replace(/[^\n]/gu, ' ')))[0]!.declarations)
      .toEqual([{ property: '--a', value: '1px', line: 4 }])
  })

  it.each([
    [':root { --a: 1px } .x { color: var(--a) }', []],
    [':root { --a: 1px } .x { color: var(--a, red) }', []],
    [':root { --a: 1px } .x { color: var(--b) }', ['dangling-reference --b']],
    [':root { --a: var(--b); --b: 1px }', []],
    [':root { --a: var(--typo-name) }', ['dangling-reference --typo-name']],
  ])('reports dangling references in %s', (source, expected) => {
    expect(defects(source)).toEqual(expected)
  })

  it('ignores references that only appear inside comments', () => {
    expect(defects(':root { --a: 1px }\n/* color: var(--gone) */\n')).toEqual([])
  })

  it('requires a dark counterpart for every light colour literal', () => {
    const source = [
      ':root {',
      '  --bg: #ffffff;',
      '  --text: #111111;',
      '  --alias: var(--text);',
      '  --radius: 6px;',
      '}',
      ':root[data-theme="dark"] {',
      '  --bg: #121519;',
      '}',
    ].join('\n')
    expect(defects(source)).toEqual(['light-only-colour --text'])
  })

  it('does not ask for a dark counterpart of a literal that is not a colour', () => {
    expect(defects(':root { --radius: 6px; --font: ui-monospace }\n:root[data-theme="dark"] { --bg: #000 }')).toEqual([])
  })

  it('accepts a light literal that the dark block also states', () => {
    expect(defects(':root { --bg: #fff }\n:root[data-theme="dark"] { --bg: #000 }')).toEqual([])
  })

  it.each([
    ['color: #fff', 1],
    ['color: #ffffff80', 1],
    ['color: rgb(1 2 3)', 1],
    ['color: rgba(1, 2, 3, 0.5)', 1],
    ['color: oklch(0.7 0.1 200)', 1],
    ['color: color-mix(in srgb, var(--a) 10%, transparent)', 0],
    ['color: transparent', 0],
    ['color: var(--text)', 0],
    ['background: linear-gradient(#fff, #000)', 2],
  ])('counts %s as %i literal(s)', (declaration, expected) => {
    expect(countColourLiterals(`.x { ${declaration} }`)).toBe(expected)
  })

  it.each([
    ['mask-image: linear-gradient(#000, transparent)', 0],
    ['-webkit-mask-image: radial-gradient(#fff 20%, transparent 70%)', 0],
    ['mask: linear-gradient(#000, #fff) padding-box', 0],
    ['background: linear-gradient(#fff, #000)', 2],
    ['box-shadow: inset 0 0 0 1px #0003', 1],
  ])('counts %s as %i budget literal(s)', (declaration, expected) => {
    expect(countBudgetLiterals(`.x { ${declaration} }`)).toBe(expected)
  })

  it('does not count literals inside comments', () => {
    expect(countColourLiterals('/* #fff #000 */ .x { color: var(--a) }')).toBe(0)
  })

  it('skips palette files and files with no literals', () => {
    const files = ['a.css', 'styles/light.css', TOKENS_FILE, 'b.css']
    const source = new Map([['a.css', '.a { color: #fff }'], ['b.css', '.b { color: var(--x) }'], [TOKENS_FILE, ':root { --a: #fff }']])
    expect(countByFile(files, file => source.get(file) ?? '')).toEqual({ total: 1, files: { 'a.css': 1 } })
  })

  it('reports a file over its budget and an entry that shrank', () => {
    const findings = compareColourBaseline(
      { total: 5, files: { 'a.css': 3, 'b.css': 2 } },
      { version: 1, total: 4, files: { 'a.css': 1, 'c.css': 2 } },
    )
    expect(findings.map(finding => `${finding.defect} ${finding.file}`)).toEqual([
      'colour-over-budget a.css',
      'colour-over-budget b.css',
      'stale-baseline c.css',
    ])
    expect(findings[0]!.detail).toContain('3 colour literals, budget 1')
    expect(findings[1]!.detail).toContain('budget 0')
  })

  it('accepts counts exactly at budget', () => {
    expect(compareColourBaseline({ total: 3, files: { 'a.css': 3 } }, { version: 1, total: 3, files: { 'a.css': 3 } })).toEqual([])
  })

  it('records a baseline whose total is the sum of its entries', () => {
    // The gate itself measures the tree; this only keeps a hand-edited baseline honest.
    expect(baseline.version).toBe(1)
    expect(baseline.total).toBe(Object.values(baseline.files).reduce((sum, count) => sum + count, 0))
    expect(Object.keys(baseline.files).every(file => file.startsWith('apps/workbench-renderer/src/'))).toBe(true)
    expect(baseline.files[TOKENS_FILE]).toBeUndefined()
  })
})