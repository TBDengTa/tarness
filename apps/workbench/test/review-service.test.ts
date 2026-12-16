import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { createReviewService } from "../src/review-service.js";

const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,3 @@",
  " const a = 1",
  "-const b = 2",
  "+const b = 3",
  " const c = 4",
  "",
].join("\n");

const service = createReviewService({ now: () => new Date("2026-12-16T00:00:00.000Z") });

describe("review service", () => {
  it("annotates an added line and returns bundle-shaped source and note", () => {
    const result = service.annotate({ patch: PATCH, path: "src/app.ts", side: "new", line: 2, body: "  explain 3  " });
    assert.equal(result.annotation.body, "explain 3");
    assert.equal(result.annotation.side, "new");
    assert.equal(result.annotation.line, 2);
    assert.equal(result.annotation.createdAt, "2026-12-16T00:00:00.000Z");
    const hash = createHash("sha256").update(PATCH).digest("hex");
    assert.equal(result.source.version, `sha256:${hash}`);
    assert.equal(result.source.kind, "diff");
    assert.equal(result.source.text, PATCH);
    assert.equal(result.source.path, "src/app.ts");
    assert.equal(result.note.sourceId, result.source.id);
    assert.equal(result.note.selection.end > result.note.selection.start, true);
    assert.equal(PATCH.slice(result.note.selection.start, result.note.selection.end), "+const b = 3");
  });

  it("annotates a deleted line on the old side", () => {
    const result = service.annotate({ patch: PATCH, path: "src/app.ts", side: "old", line: 2, body: "removed too much" });
    assert.equal(PATCH.slice(result.note.selection.start, result.note.selection.end), "-const b = 2");
  });

  it("refuses a line address that is not in the patch", () => {
    assert.throws(
      () => service.annotate({ patch: PATCH, path: "src/app.ts", side: "new", line: 99, body: "stale" }),
      /not in this diff/u,
    );
  });

  it("refuses a context line addressed on the old side", () => {
    assert.throws(
      () => service.annotate({ patch: PATCH, path: "src/app.ts", side: "old", line: 1, body: "context" }),
      /context line/u,
    );
  });

  it("refuses invalid paths, bodies and oversized patches", () => {
    assert.throws(() => service.annotate({ patch: PATCH, path: "/abs/app.ts", side: "new", line: 2, body: "x" }), /workspace-relative/u);
    assert.throws(() => service.annotate({ patch: PATCH, path: "src/app.ts", side: "new", line: 2, body: "   " }), /needs a body/u);
    assert.throws(
      () => service.annotate({ patch: "x".repeat(120_001), path: "src/app.ts", side: "new", line: 2, body: "x" }),
      /too large/u,
    );
  });
});
