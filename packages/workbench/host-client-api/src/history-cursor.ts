/**
 * Keyset cursor for `history.list`.
 *
 * The offset the history panel used before this module drifts: a session that
 * starts or finishes a turn while the operator is paging moves to the top of
 * the list, so page two either repeats a row or skips one. A keyset cursor
 * encodes the sort key of the last row already served, which makes paging
 * stable under insertion and deletion.
 *
 * The key is `(pinned, activity, sessionId)` — exactly the order the history
 * list sorts by. It is opaque to the client on purpose: the encoding is a Host
 * detail and may change, so the only contract is "pass `nextCursor` back".
 *
 * @module
 */

/** Sort key of one history row. */
export interface HistoryCursorKey {
  /** Pinned rows sort before unpinned ones. */
  readonly pinned: boolean;
  /** `lastActivityAt ?? modifiedAt`, compared as a string (ISO-8601). */
  readonly at: string;
  /** Session id, the tiebreak that makes the order total. */
  readonly id: string;
}

/** Prefix so a cursor from another product cannot be mistaken for ours. */
const CURSOR_PREFIX = "h1.";

/** Bound on the accepted cursor length; a real one is under 200 bytes. */
const CURSOR_MAX_LENGTH = 512;

/** A cursor the Host refuses to interpret. */
export class HistoryCursorError extends Error {
  /** Stable code the facade maps to `INVALID_ARGUMENT`. */
  readonly code = "INVALID_CURSOR" as const;

  constructor(message: string) {
    super(message);
    this.name = "HistoryCursorError";
  }
}

/**
 * Encode the sort key of the last served row.
 * @param key - sort key of that row.
 * @returns an opaque, URL-safe cursor.
 */
export function encodeHistoryCursor(key: HistoryCursorKey): string {
  const payload = JSON.stringify({ v: 1, p: key.pinned, a: key.at, i: key.id });
  return CURSOR_PREFIX + Buffer.from(payload, "utf8").toString("base64url");
}

/**
 * Decode a cursor issued by {@link encodeHistoryCursor}.
 * @param raw - the opaque string the client echoed back.
 * @returns the sort key it encodes.
 * @throws HistoryCursorError when the value is not a cursor this Host issued.
 */
export function decodeHistoryCursor(raw: string): HistoryCursorKey {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > CURSOR_MAX_LENGTH) {
    throw new HistoryCursorError("history cursor is malformed");
  }
  if (!raw.startsWith(CURSOR_PREFIX)) throw new HistoryCursorError("history cursor is not a Tarness cursor");
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw.slice(CURSOR_PREFIX.length), "base64url").toString("utf8"));
  } catch {
    throw new HistoryCursorError("history cursor payload is not readable");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HistoryCursorError("history cursor payload is not an object");
  }
  const row = parsed as Record<string, unknown>;
  const keys = Object.keys(row).sort();
  if (keys.join(",") !== "a,i,p,v") throw new HistoryCursorError("history cursor payload has unknown fields");
  if (row.v !== 1) throw new HistoryCursorError("history cursor version is not supported");
  if (typeof row.p !== "boolean") throw new HistoryCursorError("history cursor pinned flag is not a boolean");
  if (typeof row.a !== "string" || row.a.length === 0 || row.a.length > 64 || row.a.includes("\0")) {
    throw new HistoryCursorError("history cursor activity stamp is not a timestamp");
  }
  if (typeof row.i !== "string" || row.i.length === 0 || row.i.length > 256 || row.i.includes("\0")) {
    throw new HistoryCursorError("history cursor session id is not an id");
  }
  return { pinned: row.p, at: row.a, id: row.i };
}

/**
 * Total order over keys: pinned first, then most recent activity, then id.
 * @returns negative when `left` sorts before `right`.
 */
export function compareHistoryCursorKeys(left: HistoryCursorKey, right: HistoryCursorKey): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  const activity = right.at.localeCompare(left.at);
  if (activity !== 0) return activity;
  return left.id.localeCompare(right.id);
}

/**
 * Index of the first row that sorts strictly after `key`.
 *
 * Binary search over an already-sorted array, so a page of a large catalog does
 * not pay a full comparison pass per row.
 *
 * @param sorted - rows ordered by {@link compareHistoryCursorKeys}.
 * @param key - cursor key of the last row already served.
 * @param keyOf - projection from a row to its key.
 * @returns index in `[0, sorted.length]`.
 */
export function firstIndexAfter<T>(
  sorted: readonly T[],
  key: HistoryCursorKey,
  keyOf: (row: T) => HistoryCursorKey,
): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const row = sorted[middle] as T;
    if (compareHistoryCursorKeys(keyOf(row), key) <= 0) low = middle + 1;
    else high = middle;
  }
  return low;
}