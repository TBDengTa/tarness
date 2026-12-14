/**
 * Design mode is string work over a capture, so all of it runs without a
 * browser: validation of untrusted IPC input, selector construction, style
 * pruning, markup sanitising, and the prompt block. The cases that matter are
 * the hostile ones — a tag that tries to inject a selector, a capture carrying a
 * script, a page whose markup is 400 KB.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MAX_STEPS,
  MAX_STYLE_ENTRIES,
  DesignFailure,
  baselineOverrides,
  cssSelector,
  describeElement,
  elementToPromptContext,
  escapeIdent,
  fenceFor,
  parseCapture,
  pathDepth,
  pruneStyle,
  sanitizeHtml,
  styleToCss,
  type ElementCapture,
} from '../src/index.js'

function captureFixture(overrides: Partial<ElementCapture> = {}): ElementCapture {
  return {
    steps: [
      { tag: 'main' },
      { tag: 'section', classes: ['card'], index: 2, siblingCount: 3 },
      { tag: 'button', classes: ['btn', 'btn-primary'], index: 1, siblingCount: 2 },
    ],
    rect: { x: 96, y: 240, width: 320, height: 148 },
    style: {
      display: 'flex',
      position: 'static',
      'background-color': 'rgb(255, 255, 255)',
      'border-radius': '12px',
      'font-weight': '400',
      opacity: '1',
      transform: 'none',
    },
    html: '<button class="btn btn-primary" onclick="save()">Save</button>',
    text: 'Save',
    ...overrides,
  }
}

function isFailure(kind: DesignFailure['kind']) {
  return (error: unknown): boolean => error instanceof DesignFailure && error.kind === kind
}

describe('parseCapture', () => {
  it('accepts a valid capture and copies it', () => {
    const input = captureFixture()
    const parsed = parseCapture(input)
    assert.deepEqual(parsed.steps, input.steps)
    assert.notEqual(parsed.style, input.style)
    assert.equal(parsed.rect.width, 320)
  })

  it('rejects a non-object and a missing step list', () => {
    assert.throws(() => parseCapture(null), isFailure('invalid'))
    assert.throws(() => parseCapture({}), isFailure('invalid'))
    assert.throws(() => parseCapture({ steps: {} }), isFailure('invalid'))
  })

  it('treats an empty path as empty, not invalid', () => {
    assert.throws(() => parseCapture({ ...captureFixture(), steps: [] }), isFailure('empty'))
  })

  it('caps the path length', () => {
    const steps = Array.from({ length: MAX_STEPS + 1 }, () => ({ tag: 'div' }))
    assert.throws(() => parseCapture({ ...captureFixture(), steps }), isFailure('too-large'))
  })

  it('rejects a non-finite or negative box', () => {
    assert.throws(
      () => parseCapture({ ...captureFixture(), rect: { x: 0, y: 0, width: Number.NaN, height: 1 } }),
      isFailure('invalid'),
    )
    assert.throws(
      () => parseCapture({ ...captureFixture(), rect: { x: 0, y: 0, width: -1, height: 1 } }),
      isFailure('invalid'),
    )
  })

  it('rejects a style that is not string-valued, and caps the count', () => {
    assert.throws(
      () => parseCapture({ ...captureFixture(), style: { display: 1 } }),
      isFailure('invalid'),
    )
    const style: Record<string, string> = {}
    for (let index = 0; index < MAX_STYLE_ENTRIES + 1; index += 1) style[`p${index}`] = 'v'
    assert.throws(() => parseCapture({ ...captureFixture(), style }), isFailure('too-large'))
  })

  it('omits absent optional fields instead of setting them to undefined', () => {
    const parsed = parseCapture({
      steps: [{ tag: 'div' }],
      rect: { x: 0, y: 0, width: 10, height: 10 },
      style: {},
      html: '',
    })
    assert.equal('text' in parsed, false)
    assert.equal('screenshot' in parsed, false)
    assert.equal('devicePixelRatio' in parsed, false)
  })

  it('validates a screenshot and a positive device pixel ratio', () => {
    const parsed = parseCapture({
      ...captureFixture(),
      screenshot: { name: 'shot.png', width: 640, height: 296 },
      devicePixelRatio: 2,
    })
    assert.deepEqual(parsed.screenshot, { name: 'shot.png', width: 640, height: 296 })
    assert.equal(parsed.devicePixelRatio, 2)
    assert.throws(
      () => parseCapture({ ...captureFixture(), devicePixelRatio: 0 }),
      isFailure('invalid'),
    )
  })

  it('rejects an over-long html payload', () => {
    assert.throws(
      () => parseCapture({ ...captureFixture(), html: 'x'.repeat(500_001) }),
      isFailure('too-large'),
    )
  })
})

describe('escapeIdent', () => {
  it('passes ordinary identifiers through', () => {
    assert.equal(escapeIdent('btn-primary_2'), 'btn-primary_2')
  })

  it('escapes spaces and punctuation, and a leading digit', () => {
    assert.equal(escapeIdent('a b'), 'a\\ b')
    assert.equal(escapeIdent('a:b'), 'a\\:b')
    assert.equal(escapeIdent('1abc'), '\\31 abc')
  })

  it('refuses an empty identifier', () => {
    assert.throws(() => escapeIdent(''), isFailure('invalid'))
  })
})

describe('cssSelector', () => {
  it('joins the chain with a child combinator', () => {
    assert.equal(
      cssSelector([
        { tag: 'main' },
        { tag: 'section', classes: ['card'], index: 2, siblingCount: 3 },
        { tag: 'button', classes: ['btn', 'btn-primary'], index: 1, siblingCount: 2 },
      ]),
      'main > section.card:nth-of-type(2) > button.btn.btn-primary',
    )
  })

  it('drops everything before the last id', () => {
    assert.equal(
      cssSelector([{ tag: 'main' }, { tag: 'div', id: 'app' }, { tag: 'span' }]),
      'div#app > span',
    )
  })

  it('lets an id win over classes on the same step', () => {
    assert.equal(cssSelector([{ tag: 'div', id: 'x', classes: ['y'] }]), 'div#x')
  })

  it('skips nth-of-type when the element is a lone child', () => {
    assert.equal(cssSelector([{ tag: 'ul' }, { tag: 'li', index: 3, siblingCount: 1 }]), 'ul > li')
    assert.equal(cssSelector([{ tag: 'ul' }, { tag: 'li', index: 1, siblingCount: 4 }]), 'ul > li')
  })

  it('refuses an empty path and a tag that would inject syntax', () => {
    assert.throws(() => cssSelector([]), isFailure('empty'))
    assert.throws(() => cssSelector([{ tag: 'div > script' }]), isFailure('invalid'))
  })

  it('counts depth', () => {
    assert.equal(pathDepth([{ tag: 'a' }, { tag: 'b' }]), 2)
  })
})

describe('pruneStyle', () => {
  it('keeps the allowlist in write order and drops restated defaults', () => {
    const entries = pruneStyle({
      'background-color': 'rgb(255, 255, 255)',
      display: 'flex',
      'font-weight': '400',
      opacity: '1',
      transform: 'none',
      'z-index': '2',
      'not-a-property': 'x',
    })
    assert.deepEqual(
      entries.map(entry => entry.property),
      ['display', 'z-index', 'background-color'],
    )
  })

  it('does not treat auto as noise, because it is a layout instruction', () => {
    assert.deepEqual(pruneStyle({ margin: 'auto' }), [{ property: 'margin', value: 'auto' }])
  })

  it('drops a value long enough to be a data URI, and collapses whitespace', () => {
    assert.deepEqual(pruneStyle({ 'background-image': `url("data:${'a'.repeat(300)}")` }), [])
    assert.deepEqual(pruneStyle({ border: '1px   solid  red' }), [{ property: 'border', value: '1px solid red' }])
  })

  it('honours baseline overrides for inherited type', () => {
    const overrides = baselineOverrides({ 'font-family': 'Inter', color: 'rgb(1, 2, 3)' })
    const entries = pruneStyle({ 'font-family': 'Inter', color: 'rgb(1, 2, 3)' }, overrides)
    assert.deepEqual(entries, [])
  })

  it('renders a block, and an empty block rather than a blank line', () => {
    assert.equal(
      styleToCss('div', [
        { property: 'display', value: 'flex' },
        { property: 'gap', value: '8px' },
      ]),
      'div {\n  display: flex;\n  gap: 8px;\n}',
    )
    assert.equal(styleToCss('div', []), 'div {}')
  })
})

describe('describeElement', () => {
  it('prefers visible text, then id, then class, then tag', () => {
    assert.equal(describeElement([{ tag: 'button', id: 'go' }], '  Save\n now '), '"Save now"')
    assert.equal(describeElement([{ tag: 'button', id: 'go' }]), '#go')
    assert.equal(describeElement([{ tag: 'button', classes: ['btn'] }]), '.btn')
    assert.equal(describeElement([{ tag: 'button' }]), 'button')
  })

  it('truncates a long label', () => {
    const label = describeElement([{ tag: 'p' }], 'x'.repeat(100))
    assert.ok(label.length <= 62)
    assert.ok(label.endsWith('…"'))
  })
})

describe('sanitizeHtml', () => {
  it('removes script and iframe blocks with their contents', () => {
    const result = sanitizeHtml('<div><script>alert(1)</script><iframe src="x"></iframe>ok</div>')
    assert.equal(result.html, '<div>ok</div>')
    assert.equal(result.removedBlocks, 2)
  })

  it('removes inline handlers, quoted or not', () => {
    const result = sanitizeHtml('<a href="/x" onclick="go()" onmouseover=hover()>x</a>')
    assert.equal(result.html, '<a href="/x">x</a>')
    assert.equal(result.removedHandlers, 2)
  })

  it('replaces inline data images with an empty attribute', () => {
    const result = sanitizeHtml('<img src="data:image/png;base64,AAA" alt="a">')
    assert.equal(result.html, '<img src="" alt="a">')
    assert.equal(result.removedDataImages, 1)
  })

  it('drops comments', () => {
    assert.equal(sanitizeHtml('<div><!-- build:abc --><p>x</p></div>').html, '<div><p>x</p></div>')
  })

  it('truncates at a tag boundary and says how much it dropped', () => {
    const result = sanitizeHtml(`<div>${'<p>line</p>'.repeat(50)}</div>`, { maxChars: 120 })
    assert.match(result.html, /<!-- \d+ more characters -->$/u)
    assert.ok(result.omitted > 0)
    assert.equal(result.html.includes('</p>\n<!--'), true)
  })

  it('leaves ordinary markup alone', () => {
    assert.equal(sanitizeHtml('<p class="a">hi</p>').html, '<p class="a">hi</p>')
  })
})

describe('fenceFor', () => {
  it('outgrows any backtick run', () => {
    assert.equal(fenceFor('plain'), '```')
    assert.equal(fenceFor('a ``` b'), '````')
  })
})

describe('elementToPromptContext', () => {
  it('lays out header, selector, box, text, css and html in order', () => {
    const block = elementToPromptContext(captureFixture())
    const lines = block.split('\n')
    assert.equal(lines[0], 'Design element — "Save"')
    assert.equal(lines[1], 'Selector: main > section.card:nth-of-type(2) > button.btn.btn-primary')
    assert.equal(lines[2], 'Box: 320 × 148 at (96, 240)')
    assert.equal(lines[3], 'Text: Save')
    assert.equal(lines[4], 'CSS:')
    assert.equal(lines[5], '```css')
    assert.ok(block.includes('button.btn.btn-primary {\n  display: flex;'))
    assert.ok(block.includes('```html'))
    assert.equal(block.includes('onclick'), false)
    assert.match(block, /Notes: 1 inline handler\(s\) removed/u)
  })

  it('omits the text line when asked, and includes the page title only when present', () => {
    const withoutText = elementToPromptContext(captureFixture({ pageTitle: 'Dashboard' }), {
      includeText: false,
    })
    assert.equal(withoutText.includes('Text:'), false)
    assert.ok(withoutText.includes('Page: Dashboard'))
    assert.equal(elementToPromptContext(captureFixture()).includes('Page:'), false)
  })

  it('drops whole declarations over the css budget and counts them', () => {
    const style: Record<string, string> = {}
    for (const property of ['display', 'position', 'overflow', 'gap', 'color', 'border-radius']) {
      style[property] = 'something-quite-long'
    }
    const block = elementToPromptContext(captureFixture({ style }), { maxCssChars: 40 })
    assert.match(block, /\/\* \d+ more declarations omitted \*\//u)
    assert.ok(block.includes('display: something-quite-long;'))
  })

  it('truncates html to its budget and reports it', () => {
    const block = elementToPromptContext(captureFixture({ html: `<div>${'<p>x</p>'.repeat(100)}</div>` }), {
      maxHtmlChars: 80,
    })
    assert.match(block, /<!-- \d+ more characters omitted -->/u)
  })

  it('describes the screenshot with its pixel size and scale', () => {
    const block = elementToPromptContext(
      captureFixture({ screenshot: { name: 'shot.png', width: 640, height: 296 }, devicePixelRatio: 2 }),
    )
    assert.ok(block.includes('Screenshot: shot.png (640 × 296, 2× scale)'))
  })

  it('grows the fence when the markup contains backticks', () => {
    const block = elementToPromptContext(captureFixture({ html: '<pre>```</pre>' }))
    assert.ok(block.includes('````html'))
  })

  it('drops inherited type when a baseline is supplied', () => {
    const block = elementToPromptContext(
      captureFixture({ style: { 'font-family': 'Inter', display: 'block' } }),
      { baseline: { 'font-family': 'Inter' } },
    )
    assert.equal(block.includes('font-family: Inter'), false)
    assert.ok(block.includes('display: block;'))
  })
})