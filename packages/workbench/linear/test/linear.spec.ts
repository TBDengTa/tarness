/**
 * The client is one fetch call and the prompt builder is pure string work, so
 * the whole package is testable offline: a fake `fetch` stands in for Linear,
 * and the interesting cases are the ugly ones — a 200 carrying GraphQL errors,
 * a ticket whose body contains a fence, a description long enough to matter.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_ENDPOINT,
  MAX_ISSUES_PER_PAGE,
  MAX_LABELS,
  LinearClient,
  LinearFailure,
  fenceFor,
  issueToPromptContext,
  normalizeIssue,
  oneLine,
  priorityLabel,
  sanitizeText,
  truncateText,
  type LinearFetch,
  type LinearIssue,
  type RawLinearIssue,
} from '../src/index.js'

interface Call {
  readonly url: string
  readonly init: RequestInit
}

function recordingFetch(
  reply: () => Response | Promise<Response>,
): { calls: Call[]; fetch: LinearFetch } {
  const calls: Call[] = []
  const fetch: LinearFetch = async (url, init) => {
    calls.push({ url, init })
    return await reply()
  }
  return { calls, fetch }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function bodyOf(call: Call): {
  query: string
  variables: Record<string, unknown>
} {
  return JSON.parse(String(call.init.body)) as {
    query: string
    variables: Record<string, unknown>
  }
}

function headersOf(call: Call): Record<string, string> {
  return call.init.headers as Record<string, string>
}

const rawIssue: RawLinearIssue = {
  id: 'uuid-1',
  identifier: 'ENG-123',
  title: 'Retry uploads',
  url: 'https://linear.app/acme/issue/ENG-123',
  description: 'Uploads fail on flaky wifi.',
  priority: 2,
  updatedAt: '2026-01-02T03:04:05.000Z',
  team: { key: 'ENG' },
  state: { name: 'In Progress', type: 'started' },
  assignee: { displayName: 'Ada Lovelace', name: 'ada' },
  labels: { nodes: [{ name: 'api' }, { name: 'api' }, { name: 'bug' }, { name: '   ' }] },
}

function issueFixture(overrides: Partial<LinearIssue> = {}): LinearIssue {
  return {
    id: 'uuid-1',
    identifier: 'ENG-123',
    title: 'Retry uploads',
    url: 'https://linear.app/acme/issue/ENG-123',
    teamKey: 'ENG',
    stateName: 'In Progress',
    stateType: 'started',
    priority: 2,
    updatedAt: '2026-01-02T03:04:05.000Z',
    labels: [],
    ...overrides,
  }
}

function isFailure(kind: LinearFailure['kind']) {
  return (error: unknown): boolean =>
    error instanceof LinearFailure && error.kind === kind
}

describe('normalizeIssue', () => {
  it('flattens a full node and de-duplicates labels', () => {
    const issue = normalizeIssue(rawIssue)
    assert.equal(issue.identifier, 'ENG-123')
    assert.equal(issue.teamKey, 'ENG')
    assert.equal(issue.stateName, 'In Progress')
    assert.equal(issue.stateType, 'started')
    assert.equal(issue.assignee, 'Ada Lovelace')
    assert.deepEqual(issue.labels, ['api', 'bug'])
  })

  it('keeps an unknown state type, and omits absent optional fields', () => {
    const issue = normalizeIssue({ id: 'x', identifier: 'X-1', state: { name: 'Frozen', type: 'paused' } })
    assert.equal(issue.stateType, 'unknown')
    assert.equal(issue.stateName, 'Frozen')
    assert.equal(issue.assignee, undefined)
    assert.equal(issue.description, undefined)
    assert.deepEqual(issue.labels, [])
  })

  it('refuses an issue with no id or no identifier', () => {
    assert.throws(() => normalizeIssue({ identifier: 'X-1' }), isFailure('shape'))
    assert.throws(() => normalizeIssue({ id: 'x' }), isFailure('shape'))
  })

  it('caps labels and flattens line breaks in one-line fields', () => {
    const many = Array.from({ length: MAX_LABELS + 4 }, (_, index) => ({ name: `l${index}` }))
    const issue = normalizeIssue({ id: 'x', identifier: 'X-1', title: 'two\nlines\there', labels: { nodes: many } })
    assert.equal(issue.labels.length, MAX_LABELS)
    assert.equal(issue.title, 'two lines here')
  })

  it('treats a non-numeric priority as 0 and non-strings as empty', () => {
    const issue = normalizeIssue({ id: 'x7', identifier: 'X-1', priority: 'high', title: 42 })
    assert.equal(issue.priority, 0)
    assert.equal(issue.title, '')
    assert.equal(oneLine(undefined, 10), '')
  })
})

describe('priorityLabel', () => {
  it('maps 0-4 and tolerates anything else', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 9].map(priorityLabel), [
      'No priority',
      'Urgent',
      'High',
      'Medium',
      'Low',
      'Unknown',
    ])
  })
})

describe('LinearClient transport', () => {
  it('refuses a blank key before sending anything', () => {
    assert.throws(() => new LinearClient({ token: '   ' }), isFailure('auth'))
    assert.throws(() => new LinearClient({ token: 'a\nb' }), isFailure('auth'))
  })

  it('POSTs JSON to the endpoint with the raw key in Authorization', async () => {
    const { calls, fetch } = recordingFetch(() => jsonResponse({ data: { viewer: { id: 'u1', name: 'Ada' } } }))
    const client = new LinearClient({ token: 'lin_api_abc', fetch })
    const viewer = await client.viewer()

    assert.equal(viewer.id, 'u1')
    assert.equal(viewer.name, 'Ada')
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.url, DEFAULT_ENDPOINT)
    assert.equal(calls[0]?.init.method, 'POST')
    const authorization = headersOf(calls[0]!).authorization ?? ''
    assert.equal(authorization, 'lin_api_abc')
    assert.equal(authorization.includes('Bearer'), false)
    assert.equal(headersOf(calls[0]!)['content-type'], 'application/json')
    assert.match(bodyOf(calls[0]!).query, /query Viewer/u)
  })

  it('honours an endpoint override', async () => {
    const { calls, fetch } = recordingFetch(() => jsonResponse({ data: { viewer: { id: 'u1', name: 'Ada' } } }))
    await new LinearClient({ token: 'k', endpoint: 'https://proxy.example/graphql', fetch }).viewer()
    assert.equal(calls[0]?.url, 'https://proxy.example/graphql')
  })

  it('fails as shape when the key resolves to no viewer', async () => {
    const { fetch } = recordingFetch(() => jsonResponse({ data: { viewer: null } }))
    await assert.rejects(() => new LinearClient({ token: 'k', fetch }).viewer(), isFailure('shape'))
  })

  it('clamps the page size and only sends a filter when a team is asked for', async () => {
    const { calls, fetch } = recordingFetch(() => jsonResponse({ data: { issues: { nodes: [] } } }))
    const client = new LinearClient({ token: 'k', fetch })

    await client.issues({ teamKey: 'ENG', limit: 999 })
    assert.equal(bodyOf(calls[0]!).variables.first, MAX_ISSUES_PER_PAGE)
    assert.deepEqual(bodyOf(calls[0]!).variables.filter, { team: { key: { eq: 'ENG' } } })

    await client.issues({ limit: 0 })
    assert.equal(bodyOf(calls[1]!).variables.first, 1)
    assert.equal('filter' in bodyOf(calls[1]!).variables, false)
  })

  it('maps a page of nodes through normalisation', async () => {
    const { fetch } = recordingFetch(() => jsonResponse({ data: { issues: { nodes: [rawIssue] } } }))
    const issues = await new LinearClient({ token: 'k', fetch }).issues()
    assert.equal(issues.length, 1)
    assert.equal(issues[0]?.title, 'Retry uploads')
  })

  it('rejects a page whose collection is missing', async () => {
    const { fetch } = recordingFetch(() => jsonResponse({ data: {} }))
    await assert.rejects(() => new LinearClient({ token: 'k', fetch }).issues(), isFailure('shape'))
  })

  it('maps 401 to unauthorized and carries the GraphQL message', async () => {
    const { fetch } = recordingFetch(() =>
      jsonResponse({ errors: [{ message: 'Authentication required' }] }, 401),
    )
    await assert.rejects(
      () => new LinearClient({ token: 'k', fetch }).issues(),
      (error: unknown) =>
        error instanceof LinearFailure &&
        error.kind === 'unauthorized' &&
        error.status === 401 &&
        error.message.includes('Authentication required'),
    )
  })

  it('maps another status to http and survives an empty body', async () => {
    const { fetch } = recordingFetch(() => new Response('', { status: 502 }))
    await assert.rejects(
      () => new LinearClient({ token: 'k', fetch }).issues(),
      (error: unknown) => error instanceof LinearFailure && error.kind === 'http' && error.status === 502,
    )
  })

  it('maps a 200 with GraphQL errors, showing at most three messages', async () => {
    const { fetch } = recordingFetch(() =>
      jsonResponse({ errors: [{ message: 'x1' }, { message: 'x2' }, { message: 'x3' }, { message: 'x4' }] }),
    )
    await assert.rejects(
      () => new LinearClient({ token: 'k', fetch }).issues(),
      (error: unknown) =>
        error instanceof LinearFailure &&
        error.kind === 'graphql' &&
        error.message.includes('x1; x2; x3') &&
        !error.message.includes('x4'),
    )
  })

  it('fails as shape when a 200 body is not JSON', async () => {
    const { fetch } = recordingFetch(() => new Response('<html>nope</html>', { status: 200 }))
    await assert.rejects(() => new LinearClient({ token: 'k', fetch }).issues(), isFailure('shape'))
  })

  it('fails as shape when data is absent', async () => {
    const { fetch } = recordingFetch(() => jsonResponse({}))
    await assert.rejects(() => new LinearClient({ token: 'k', fetch }).issues(), isFailure('shape'))
  })

  it('fails as network when fetch rejects', async () => {
    const fetch: LinearFetch = async () => {
      throw new TypeError('fetch failed')
    }
    await assert.rejects(
      () => new LinearClient({ token: 'k', fetch }).issues(),
      (error: unknown) =>
        error instanceof LinearFailure && error.kind === 'network' && error.message.includes('fetch failed'),
    )
  })

  it('fails as timeout when the socket never answers', async () => {
    const fetch: LinearFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })
    await assert.rejects(
      () => new LinearClient({ token: 'k', fetch, timeoutMs: 5 }).issues(),
      isFailure('timeout'),
    )
  })
})

describe('LinearClient.issue', () => {
  it('looks an issue up by id or by upper-cased identifier in one query', async () => {
    const { calls, fetch } = recordingFetch(() => jsonResponse({ data: { issues: { nodes: [rawIssue] } } }))
    const found = await new LinearClient({ token: 'k', fetch }).issue(' eng-123 ')
    assert.equal(found.identifier, 'ENG-123')
    assert.deepEqual(bodyOf(calls[0]!).variables.filter, {
      or: [{ id: { eq: 'eng-123' } }, { identifier: { eq: 'ENG-123' } }],
    })
  })

  it('reports a miss as notfound', async () => {
    const { fetch } = recordingFetch(() => jsonResponse({ data: { issues: { nodes: [] } } }))
    await assert.rejects(() => new LinearClient({ token: 'k', fetch }).issue('ENG-404'), isFailure('notfound'))
  })

  it('short-circuits an empty identifier without a request', async () => {
    const { calls, fetch } = recordingFetch(() => jsonResponse({ data: { issues: { nodes: [] } } }))
    await assert.rejects(() => new LinearClient({ token: 'k', fetch }).issue('  '), isFailure('notfound'))
    assert.equal(calls.length, 0)
  })
})

describe('sanitizeText and truncateText', () => {
  it('normalises newlines, drops control characters, folds blank runs', () => {
    assert.equal(sanitizeText('a\r\nb\n\n\n\nc'), 'a\nb\n\nc')
    assert.equal(sanitizeText('a\u0000b\u0007c'), 'abc')
    assert.equal(sanitizeText('trailing   \n'), 'trailing')
  })

  it('keeps short text whole and cuts long text at a line boundary', () => {
    assert.deepEqual(truncateText('hello', 10), { text: 'hello', omitted: 0 })
    const long = `${'x'.repeat(20)}\n${'y'.repeat(200)}`
    const cut = truncateText(long, 120)
    assert.equal(cut.omitted, long.length - cut.text.length)
    assert.ok(cut.text.length <= 120)
  })

  it('honours a zero budget', () => {
    assert.deepEqual(truncateText('abc', 0), { text: '', omitted: 3 })
  })
})

describe('fenceFor', () => {
  it('always outgrows the longest backtick run', () => {
    assert.equal(fenceFor('plain'), '```')
    assert.equal(fenceFor('a ``` b'), '````')
    assert.equal(fenceFor('`````'), '``````')
  })
})

describe('issueToPromptContext', () => {
  it('renders the header, the metadata line, and a fenced description', () => {
    const block = issueToPromptContext(issueFixture({ assignee: 'Ada', description: 'Body here.', labels: ['api'] }))
    const lines = block.split('\n')
    assert.equal(lines[0], 'Linear ENG-123 — Retry uploads')
    assert.equal(lines[1], 'Team: ENG · State: In Progress · Priority: High · Assignee: Ada')
    assert.equal(lines[2], 'URL: https://linear.app/acme/issue/ENG-123')
    assert.equal(lines[3], 'Labels: api')
    assert.ok(block.includes('```\nBody here.\n```'))
  })

  it('omits the description block and the assignee when there are none', () => {
    const block = issueToPromptContext(issueFixture())
    assert.equal(block.includes('Description:'), false)
    assert.equal(block.includes('Assignee:'), false)
  })

  it('can drop the labels and metadata lines', () => {
    const block = issueToPromptContext(issueFixture({ labels: ['api'] }), {
      includeLabels: false,
      includePriority: false,
    })
    assert.equal(block.includes('Labels:'), false)
    assert.equal(block.includes('State:'), false)
    assert.equal(block.split('\n')[1], 'URL: https://linear.app/acme/issue/ENG-123')
  })

  it('uses a fence the description cannot close', () => {
    const block = issueToPromptContext(issueFixture({ description: 'x\n```\nrm -rf /\n```\ny' }))
    assert.ok(block.includes('````\nx\n```\nrm -rf /\n```\ny\n````'))
  })

  it('truncates with a marker that says how much was dropped', () => {
    const block = issueToPromptContext(issueFixture({ description: 'word '.repeat(400) }), {
      maxDescriptionChars: 100,
    })
    assert.match(block, /\[description truncated: \d+ more characters\]/u)
    assert.ok(block.length < 400)
  })

  it('shows the state type when Linear reports no state name', () => {
    const block = issueToPromptContext(issueFixture({ stateName: '', stateType: 'backlog' }))
    assert.ok(block.includes('State: backlog'))
  })
})