/**
 * `history.list` paging: a keyset cursor must not repeat or skip a session when
 * the list shifts underneath the operator.
 *
 * The panel pages while sessions start and finish turns, so a row that moves to
 * the top between two requests is the normal case, not the edge case.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicAuthorityIdentity, SessionHistoryReadModel } from "@tarness/client-contract";
import type { HostBackend } from "@tarness/studio-host";
import { StudioHostClientFacade, createDefaultHostDiagnosticsFactory, type HostCatalogEntry } from "../src/index.js";
import {
  HistoryCursorError,
  compareHistoryCursorKeys,
  decodeHistoryCursor,
  encodeHistoryCursor,
  firstIndexAfter,
  type HistoryCursorKey,
} from "../src/history-cursor.js";

function entry(sessionId: string, at: string, pinned = false): HostCatalogEntry {
  return { sessionId, modifiedAt: at, lastActivityAt: at, messageCount: 1, status: "active", pinned };
}

function facadeWith(entries: () => HostCatalogEntry[]): StudioHostClientFacade {
  return new StudioHostClientFacade({
    authority: {
      authorityId: "authority" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    catalog: { list: () => entries() },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "verified" }),
  });
}

async function page(facade: StudioHostClientFacade, input: { limit: number; cursor?: string }): Promise<SessionHistoryReadModel> {
  const response = await facade.query({ queryName: "history.list", input });
  assert.equal(response.ok, true, response.ok ? "" : JSON.stringify(response.error));
  if (!response.ok) throw new Error("unreachable");
  return response.result;
}

test("cursor round-trips and rejects anything it did not issue", () => {
  const key: HistoryCursorKey = { pinned: true, at: "2026-12-14T08:00:00.000Z", id: "session-a" };
  assert.deepEqual(decodeHistoryCursor(encodeHistoryCursor(key)), key);
  for (const bad of ["", "h1.", "h1.not-base64!!", "h2.abc", "x".repeat(513)]) {
    assert.throws(() => decodeHistoryCursor(bad), HistoryCursorError, `accepted ${JSON.stringify(bad.slice(0, 12))}`);
  }
  const forged = Buffer.from(JSON.stringify({ v: 1, p: true, a: "x", i: "y", extra: 1 }), "utf8").toString("base64url");
  assert.throws(() => decodeHistoryCursor(`h1.${forged}`), HistoryCursorError);
});

test("the key order is pinned, then activity, then id", () => {
  const pinnedOld = { pinned: true, at: "2026-01-01T00:00:00.000Z", id: "b" };
  const fresh = { pinned: false, at: "2026-12-14T00:00:00.000Z", id: "a" };
  const sameTime = { pinned: false, at: "2026-12-14T00:00:00.000Z", id: "b" };
  const sorted = [fresh, pinnedOld, sameTime].sort(compareHistoryCursorKeys);
  assert.deepEqual(sorted.map(key => `${key.pinned ? "p" : "u"}:${key.id}`), ["p:b", "u:a", "u:b"]);
});

test("firstIndexAfter skips exactly the rows already served", () => {
  const rows = [entry("a", "2026-12-14T03:00:00.000Z"), entry("b", "2026-12-14T02:00:00.000Z"), entry("c", "2026-12-14T01:00:00.000Z")];
  const keyOf = (row: HostCatalogEntry) => ({ pinned: row.pinned === true, at: row.lastActivityAt ?? row.modifiedAt, id: row.sessionId });
  assert.equal(firstIndexAfter(rows, keyOf(rows[0]!), keyOf), 1);
  assert.equal(firstIndexAfter(rows, keyOf(rows[2]!), keyOf), 3);
});

test("pages cover the list once, in order, and stop offering a cursor", async () => {
  const entries = [
    entry("s1", "2026-12-14T05:00:00.000Z"),
    entry("s2", "2026-12-14T04:00:00.000Z"),
    entry("s3", "2026-12-14T03:00:00.000Z"),
    entry("s4", "2026-12-14T02:00:00.000Z"),
    entry("s5", "2026-12-14T01:00:00.000Z"),
  ];
  const facade = facadeWith(() => entries);
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let round = 0; round < 5; round += 1) {
    const result = await page(facade, cursor === undefined ? { limit: 2 } : { limit: 2, cursor });
    seen.push(...result.entries.map(row => row.sessionId ?? ""));
    assert.equal(result.total, 5);
    if (result.nextCursor === undefined) break;
    cursor = result.nextCursor;
  }
  assert.deepEqual(seen, ["s1", "s2", "s3", "s4", "s5"]);
});

test("a session that moves to the top does not make the next page repeat a row", async () => {
  const entries = [
    entry("s1", "2026-12-14T05:00:00.000Z"),
    entry("s2", "2026-12-14T04:00:00.000Z"),
    entry("s3", "2026-12-14T03:00:00.000Z"),
    entry("s4", "2026-12-14T02:00:00.000Z"),
  ];
  const facade = facadeWith(() => entries);
  const first = await page(facade, { limit: 2 });
  assert.deepEqual(first.entries.map(row => row.sessionId), ["s1", "s2"]);
  // s3 finishes a turn mid-paging and jumps above everything already served.
  entries[2] = entry("s3", "2026-12-14T09:00:00.000Z");
  const second = await page(facade, { limit: 2, cursor: first.nextCursor! });
  assert.deepEqual(second.entries.map(row => row.sessionId), ["s4"]);
  assert.equal(second.nextCursor, undefined);
});

test("cursor and offset are refused together, and a foreign cursor is refused alone", async () => {
  const facade = facadeWith(() => [entry("s1", "2026-12-14T05:00:00.000Z")]);
  const both = await facade.query({ queryName: "history.list", input: { limit: 2, offset: 0, cursor: encodeHistoryCursor({ pinned: false, at: "x", id: "y" }) } });
  assert.equal(both.ok, false);
  const foreign = await facade.query({ queryName: "history.list", input: { limit: 2, cursor: "h1.%%%" } });
  assert.equal(foreign.ok, false);
  if (foreign.ok) return;
  assert.equal(foreign.error.code, "INVALID_ARGUMENT");
});