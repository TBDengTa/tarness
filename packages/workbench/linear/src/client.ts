/**
 * A small Linear GraphQL client: three queries, one error type, no SDK.
 *
 * Linear ships an official TypeScript SDK, and it is a fair choice for a server
 * that already depends on it. The workbench does not: it needs three reads and
 * has to run inside the desktop process, where every dependency is a thing that
 * has to be bundled, kept current, and audited. `fetch` is in Node, so this
 * file is the whole client.
 *
 * Everything goes through {@link LinearClient.request}, which is the one place
 * that owns the deadline, the header, and the mapping from Linear's three
 * different failure styles (HTTP status, GraphQL `errors`, and a 200 with a
 * body that does not match the query) onto {@link LinearFailure}. Callers get
 * one error type with a `kind`, so an expired key and an offline laptop are
 * distinguishable without string matching.
 *
 * @module @tarness/linear/client
 */

import {
  LinearFailure,
  normalizeIssue,
  oneLine,
  type LinearIssue,
  type LinearViewer,
  type RawLinearIssue,
} from './types.js'

/** Linear's public GraphQL endpoint. Region-pinned workspaces still use this host. */
export const DEFAULT_ENDPOINT = 'https://api.linear.app/graphql'

/** Deadline for one request. Linear's p99 is well under this; a hang means the network went away. */
export const DEFAULT_TIMEOUT_MS = 20_000

/** `issues(first:)` is capped at 50 by Linear; asking for more is silently clamped there, so clamp here. */
export const MAX_ISSUES_PER_PAGE = 50

/** Default page size, small enough to render without a scrollbar. */
const DEFAULT_ISSUES = 25

/**
 * The fetch signature this package needs.
 *
 * Narrower than the global so a test can pass a two-argument fake without
 * reconstructing undici's overloads; `globalThis.fetch` satisfies it.
 */
export type LinearFetch = (url: string, init: RequestInit) => Promise<Response>

/** How to reach Linear, and with which key. */
export interface LinearClientOptions {
  /** A Linear personal API key. Sent verbatim in `Authorization`; not prefixed with `Bearer`. */
  readonly token: string
  /** Override for tests or a proxy. */
  readonly endpoint?: string
  /** Injected for tests; defaults to the global. */
  readonly fetch?: LinearFetch
  /** Per-request deadline in milliseconds. */
  readonly timeoutMs?: number
}

/** Which issues to list. */
export interface IssueQuery {
  /** Team key such as `ENG`; omitted lists across the workspace. */
  readonly teamKey?: string
  /** Page size, clamped to 1–{@link MAX_ISSUES_PER_PAGE}. */
  readonly limit?: number
}

/** The fields every issue query selects. One copy, so normalisation never sees two shapes. */
const ISSUE_FIELDS = `
    id
    identifier
    title
    url
    description
    priority
    updatedAt
    team { key }
    state { name type }
    assignee { displayName name }
    labels { nodes { name } }
`

const VIEWER_QUERY = `query Viewer { viewer { id name email } }`

const ISSUES_QUERY = `query Issues($first: Int!, $filter: IssueFilter) {
  issues(first: $first, filter: $filter) {
    nodes {${ISSUE_FIELDS}  }
  }
}`

const ISSUE_QUERY = `query Issue($filter: IssueFilter!) {
  issues(first: 1, filter: $filter) {
    nodes {${ISSUE_FIELDS}  }
  }
}`

/** GraphQL error entries, as much of them as this client reads. */
interface GraphQLErrorBody {
  readonly errors?: readonly { readonly message?: unknown }[]
  readonly data?: unknown
}

/**
 * Shortest useful description of why a request failed, safe to log.
 * @param error - whatever `fetch` rejected with.
 * @returns one line, capped, with the API key removed if it somehow appears.
 */
function describeNetworkError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const flat = oneLine(raw, 200)
  return flat === '' ? 'the request failed without a message' : flat
}

/**
 * Linear reads `Authorization` as the raw key — no `Bearer` prefix.
 * @param token - a personal API key.
 * @returns the header value.
 */
function authorizationHeader(token: string): string {
  return token
}

/** Reads issues. One instance per key; it is stateless otherwise. */
export class LinearClient {
  readonly #token: string
  readonly #endpoint: string
  readonly #fetch: LinearFetch
  readonly #timeoutMs: number

  /**
   * @param options - key, endpoint, and deadline.
   * @throws {@link LinearFailure} `auth` when the key is blank — before any request, so a
   *   missing key never turns into a network round trip and a 401 that hides the real cause.
   */
  constructor(options: LinearClientOptions) {
    const token = options.token.trim()
    if (token === '') {
      throw new LinearFailure('auth', 'a Linear API key is required; set one in the workbench settings')
    }
    if (/[\r\n]/u.test(token)) {
      throw new LinearFailure('auth', 'a Linear API key cannot contain line breaks')
    }
    this.#token = token
    this.#endpoint = (options.endpoint ?? DEFAULT_ENDPOINT).trim()
    this.#fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init))
    this.#timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  }

  /**
   * Whose key this is. Used as a cheaper "is the key valid" check than listing issues.
   * @returns the viewer.
   */
  async viewer(): Promise<LinearViewer> {
    const data = await this.request<{ viewer?: { id?: unknown; name?: unknown; email?: unknown } }>(
      VIEWER_QUERY,
      {},
    )
    const id = oneLine(data.viewer?.id, 64)
    if (id === '') throw new LinearFailure('shape', 'Linear returned no viewer for this API key')
    const email = oneLine(data.viewer?.email, 320)
    return { id, name: oneLine(data.viewer?.name, 200), ...(email === '' ? {} : { email }) }
  }

  /**
   * List issues, newest edit first.
   * @param query - optional team filter and page size.
   * @returns issues in Linear's order; an empty array is a valid answer.
   */
  async issues(query: IssueQuery = {}): Promise<LinearIssue[]> {
    const first = Math.min(MAX_ISSUES_PER_PAGE, Math.max(1, Math.trunc(query.limit ?? DEFAULT_ISSUES)))
    const teamKey = query.teamKey?.trim()
    const filter = teamKey ? { team: { key: { eq: teamKey } } } : undefined
    const data = await this.request<{ issues?: { nodes?: readonly RawLinearIssue[] } }>(ISSUES_QUERY, {
      first,
      ...(filter ? { filter } : {}),
    })
    const nodes = data.issues?.nodes
    if (!Array.isArray(nodes)) throw new LinearFailure('shape', 'Linear returned no issues collection')
    return nodes.map(node => normalizeIssue(node))
  }

  /**
   * One issue, by `ENG-123` or by UUID.
   *
   * Matched with `or` rather than picking one field: the caller usually has the
   * human key, but a deep link carries the UUID, and guessing wrong turns a
   * valid lookup into an empty result.
   *
   * @param identifier - `ENG-123` or a Linear UUID.
   * @returns the issue.
   * @throws {@link LinearFailure} `notfound` when nothing matches.
   */
  async issue(identifier: string): Promise<LinearIssue> {
    const key = identifier.trim()
    if (key === '') throw new LinearFailure('notfound', 'no Linear issue identifier was given')
    const filter = { or: [{ id: { eq: key } }, { identifier: { eq: key.toUpperCase() } }] }
    const data = await this.request<{ issues?: { nodes?: readonly RawLinearIssue[] } }>(ISSUE_QUERY, {
      filter,
    })
    const node = data.issues?.nodes?.[0]
    if (!node) throw new LinearFailure('notfound', `Linear issue ${key} was not found, or this key cannot see it`)
    return normalizeIssue(node)
  }

  /**
   * POST one GraphQL document and unwrap `data`.
   *
   * Linear reports a bad query as HTTP 200 with an `errors` array, and a bad key
   * as 400 with the same body shape — so status is checked first, then `errors`,
   * then the body shape. The deadline is an `AbortController` because a socket
   * that never answers is otherwise indistinguishable from a slow one.
   *
   * @param query - the GraphQL document.
   * @param variables - variables for it.
   * @returns `data` from the response.
   * @throws {@link LinearFailure} for every failure mode listed on {@link LinearFailureKind}.
   */
  private async request<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs)

    let response: Response
    try {
      response = await this.#fetch(this.#endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: authorizationHeader(this.#token),
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
      })
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError'
      throw new LinearFailure(
        aborted ? 'timeout' : 'network',
        aborted
          ? `Linear did not answer within ${this.#timeoutMs}ms`
          : `could not reach Linear: ${describeNetworkError(error)}`,
      )
    } finally {
      clearTimeout(timer)
    }

    if (!response.ok) {
      const status = response.status
      const body = await this.#readBody(response)
      const detail = this.#firstGraphQLError(body)
      throw new LinearFailure(
        status === 401 || status === 403 ? 'unauthorized' : 'http',
        detail === ''
          ? `Linear answered HTTP ${status}`
          : `Linear answered HTTP ${status}: ${detail}`,
        status,
      )
    }

    const body = await this.#readBody(response)
    if (body === undefined) {
      throw new LinearFailure('shape', 'Linear answered with a body that is not JSON')
    }
    if (body.errors !== undefined && body.errors.length > 0) {
      const messages = body.errors
        .slice(0, 3)
        .map(entry => oneLine(entry.message, 200))
        .filter(message => message !== '')
      throw new LinearFailure(
        'graphql',
        `Linear rejected the query: ${messages.length > 0 ? messages.join('; ') : 'no message'}`,
      )
    }
    if (body.data === undefined || body.data === null) {
      throw new LinearFailure('shape', 'Linear answered without a data field')
    }
    return body.data as T
  }

  /** Parse a body without throwing: a non-JSON error page is a `shape`/HTTP failure, not a crash. */
  async #readBody(response: Response): Promise<GraphQLErrorBody | undefined> {
    try {
      const text = await response.text()
      if (text.trim() === '') return {}
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed !== 'object' || parsed === null) return undefined
      return parsed as GraphQLErrorBody
    } catch {
      return undefined
    }
  }

  /** First GraphQL message in a body, or `''`. Linear puts the useful text here even on 400. */
  #firstGraphQLError(body: GraphQLErrorBody | undefined): string {
    const first = body?.errors?.[0]?.message
    return oneLine(first, 200)
  }
}