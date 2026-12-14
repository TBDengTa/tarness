/**
 * What a Linear issue looks like once this package has normalised it.
 *
 * The workbench talks to Linear for one reason: to put a ticket's intent in
 * front of the agent without the user copying and pasting it. So the shape here
 * is deliberately flat and small — the fields a prompt (or an issue picker row)
 * actually needs — rather than a mirror of Linear's GraphQL schema. Anything
 * absent is represented by an absent property, never by a placeholder string:
 * a UI that shows "Unassigned" can decide that itself, but it cannot tell an
 * empty assignee from a team genuinely named "Unassigned".
 *
 * @module @tarness/linear/types
 */

/** How a request to Linear can fail. Callers switch on this, not on message text. */
export type LinearFailureKind =
  /** No usable API key. Raised before any request is sent. */
  | 'auth'
  /** 401/403 from Linear — the key was sent but rejected or lacks scope. */
  | 'unauthorized'
  /** Any other non-2xx HTTP status. */
  | 'http'
  /** HTTP 200 carrying a GraphQL `errors` array — the query itself was wrong. */
  | 'graphql'
  /** The request never completed: DNS, TLS, socket reset, offline. */
  | 'network'
  /** The request outlived the configured deadline. */
  | 'timeout'
  /** A 2xx response whose body does not have the shape the query asked for. */
  | 'shape'
  /** A single-issue lookup that found nothing. */
  | 'notfound'

/**
 * The only error this package throws.
 *
 * `kind` is the contract; `message` is for a log line and may be shown to the
 * user, so it never contains the API key or a request body.
 */
export class LinearFailure extends Error {
  /** Which class of failure happened, for callers that branch. */
  readonly kind: LinearFailureKind
  /** HTTP status, when the failure came from a response. */
  readonly status: number | undefined

  constructor(kind: LinearFailureKind, message: string, status?: number) {
    super(message)
    this.name = 'LinearFailure'
    this.kind = kind
    this.status = status
  }
}

/** The workspace state an issue is in, as Linear's coarse enum spells it. */
export type LinearStateType =
  | 'triage'
  | 'backlog'
  | 'unstarted'
  | 'started'
  | 'completed'
  | 'canceled'
  /** A state type this build does not know, kept rather than dropped. */
  | 'unknown'

/** A normalised issue. */
export interface LinearIssue {
  /** Linear's opaque UUID for the issue. */
  readonly id: string
  /** Human key such as `ENG-123`; what a person quotes. */
  readonly identifier: string
  readonly title: string
  /** Canonical web URL, so a panel can open it in the browser. */
  readonly url: string
  /** Team key such as `ENG`. */
  readonly teamKey: string
  /** Workflow state name, e.g. `In Progress`. */
  readonly stateName: string
  readonly stateType: LinearStateType
  /** Linear's 0–4 priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  readonly priority: number
  /** ISO timestamp of the last edit. */
  readonly updatedAt: string
  /** Display name of the assignee, when there is one. */
  readonly assignee?: string
  /** Plain-text description; markdown as authored. */
  readonly description?: string
  /** Label names, bounded — see {@link MAX_LABELS}. */
  readonly labels: readonly string[]
}

/** The account the API key belongs to. */
export interface LinearViewer {
  readonly id: string
  readonly name: string
  readonly email?: string
}

/** How many labels survive normalisation. Enough to read, few enough to not flood a prompt. */
export const MAX_LABELS = 12

/** Bound on any single string field taken off the wire. */
const MAX_TITLE = 400
const MAX_IDENTIFIER = 64
const MAX_STATE_NAME = 80
const MAX_TEAM_KEY = 32
const MAX_ASSIGNEE = 200
const MAX_LABEL = 64
/** Descriptions are kept whole here; the prompt builder is what truncates. */
const MAX_DESCRIPTION = 200_000

/** The raw slice of Linear's schema this package reads. */
export interface RawLinearIssue {
  readonly id?: unknown
  readonly identifier?: unknown
  readonly title?: unknown
  readonly url?: unknown
  readonly description?: unknown
  readonly priority?: unknown
  readonly updatedAt?: unknown
  readonly team?: { readonly key?: unknown } | null
  readonly state?: { readonly name?: unknown; readonly type?: unknown } | null
  readonly assignee?: { readonly displayName?: unknown; readonly name?: unknown } | null
  readonly labels?: { readonly nodes?: readonly { readonly name?: unknown }[] } | null
}

const STATE_TYPES: ReadonlySet<string> = new Set([
  'triage',
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
])

/**
 * Trim, cap, and strip line breaks from a scalar that is expected on one line.
 *
 * GraphQL returns whatever a user typed. A title containing `\n` would break
 * every single-line row in the agent panel, so the break is folded here rather
 * than patched at each call site.
 *
 * @param value - the wire value; anything that is not a string becomes `''`.
 * @param max - hard character cap.
 * @returns a single-line string, never longer than `max`.
 */
export function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const flat = value.replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim()
  return flat.length > max ? flat.slice(0, max) : flat
}

/**
 * Turn one GraphQL issue node into a {@link LinearIssue}.
 *
 * The only fields allowed to be missing are the optional ones; an issue without
 * an id or identifier cannot be opened, linked, or referred to, so it is a
 * shape failure rather than a row with blank cells.
 *
 * @param node - the raw node, possibly from an older or newer schema.
 * @returns the normalised issue.
 * @throws {@link LinearFailure} `shape` when id or identifier is missing.
 */
export function normalizeIssue(node: RawLinearIssue): LinearIssue {
  const id = oneLine(node.id, 64)
  const identifier = oneLine(node.identifier, MAX_IDENTIFIER)
  if (id === '') throw new LinearFailure('shape', 'a Linear issue arrived without an id')
  if (identifier === '') {
    throw new LinearFailure('shape', `Linear issue ${id} arrived without an identifier`)
  }

  const stateName = oneLine(node.state?.name, MAX_STATE_NAME)
  const rawStateType = oneLine(node.state?.type, 32).toLowerCase()
  const stateType: LinearStateType = STATE_TYPES.has(rawStateType)
    ? (rawStateType as LinearStateType)
    : 'unknown'

  const priority = typeof node.priority === 'number' && Number.isFinite(node.priority) ? node.priority : 0

  const assignee = oneLine(node.assignee?.displayName ?? node.assignee?.name, MAX_ASSIGNEE)
  const rawDescription = typeof node.description === 'string' ? node.description : ''

  const labels: string[] = []
  for (const label of node.labels?.nodes ?? []) {
    const name = oneLine(label.name, MAX_LABEL)
    if (name === '' || labels.includes(name)) continue
    labels.push(name)
    if (labels.length === MAX_LABELS) break
  }

  return {
    id,
    identifier,
    title: oneLine(node.title, MAX_TITLE),
    url: oneLine(node.url, 2048),
    teamKey: oneLine(node.team?.key, MAX_TEAM_KEY),
    stateName,
    stateType,
    priority,
    updatedAt: oneLine(node.updatedAt, 40),
    ...(assignee === '' ? {} : { assignee }),
    ...(rawDescription === '' ? {} : { description: rawDescription.slice(0, MAX_DESCRIPTION) }),
    labels,
  }
}

/**
 * Linear's numeric priority as a word, for a prompt line or a badge.
 * @param priority - 0–4 as Linear defines it.
 * @returns `No priority`, `Urgent`, `High`, `Medium`, `Low`, or `Unknown`.
 */
export function priorityLabel(priority: number): string {
  switch (priority) {
    case 0:
      return 'No priority'
    case 1:
      return 'Urgent'
    case 2:
      return 'High'
    case 3:
      return 'Medium'
    case 4:
      return 'Low'
    default:
      return 'Unknown'
  }
}