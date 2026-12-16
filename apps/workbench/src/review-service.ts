import { createHash, randomUUID } from "node:crypto";
import { annotate, lineSpan, parseUnifiedDiff } from "@tarness/review";
import type { ReviewAnnotateInput, ReviewAnnotateResult } from "@tarness/client-contract";

const MAX_PATCH_LENGTH = 120_000;
const MAX_BODY_LENGTH = 8_000;

function relativePath(path: string): void {
  if (path.length === 0 || path.length > 4096 || path.includes("\0")) throw new Error("Annotation path is invalid");
  if (/^(?:[A-Za-z]:|[\\/])/u.test(path) || path.split(/[\\/]/u).includes("..")) {
    throw new Error("Annotation path must be workspace-relative");
  }
}

/**
 * Host side of `review.annotate`.
 *
 * `@tarness/review` owns line addressing (`parseUnifiedDiff` / `annotate`) and
 * the UTF-16 range of the addressed patch line. Turning that into a source and
 * a note keeps the result usable by `annotations.prepare`: prompt wording lives
 * there and is never duplicated here.
 */
export interface ReviewService {
  annotate(input: ReviewAnnotateInput): ReviewAnnotateResult;
}

export function createReviewService(options: { readonly now?: () => Date } = {}): ReviewService {
  const now = options.now ?? (() => new Date());
  return {
    annotate(input) {
      if (typeof input.patch !== "string" || input.patch.length === 0 || input.patch.length > MAX_PATCH_LENGTH) {
        throw new Error("Diff patch is empty or too large to annotate");
      }
      if (typeof input.path !== "string") throw new Error("Annotation path is invalid");
      relativePath(input.path);
      if (typeof input.body !== "string" || input.body.trim().length === 0 || input.body.length > MAX_BODY_LENGTH) {
        throw new Error("An annotation needs a body within its size limit");
      }
      if (input.side !== "old" && input.side !== "new") throw new Error("Annotation side must be old or new");
      if (!Number.isSafeInteger(input.line) || input.line < 1) throw new Error("Annotation line must be a positive integer");

      const createdAt = input.createdAt ?? now().toISOString();
      if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) throw new Error("Annotation timestamp is invalid");
      const report = parseUnifiedDiff(input.patch);
      const [draft] = annotate(report, [], {
        path: input.path,
        side: input.side,
        line: input.line,
        body: input.body,
        createdAt,
      });
      const selection = lineSpan(input.patch, input.path, input.side, input.line);
      if (draft === undefined || selection === undefined || selection.end <= selection.start) {
        throw new Error(`${input.path}:${input.side}:${input.line} is not in this diff`);
      }

      const hash = createHash("sha256").update(input.patch).digest("hex");
      const id = `review-${randomUUID()}`;
      const source = {
        id: `diff:${hash.slice(0, 16)}:${createHash("sha256").update(input.path).digest("hex").slice(0, 8)}`,
        kind: "diff" as const,
        label: input.path,
        text: input.patch,
        version: `sha256:${hash}`,
        path: input.path,
      };
      return {
        annotation: {
          id,
          path: draft.path,
          side: draft.side,
          line: draft.line,
          body: draft.body,
          createdAt: draft.createdAt,
        },
        source,
        note: { id, sourceId: source.id, note: draft.body, selection: { start: selection.start, end: selection.end } },
      };
    },
  };
}
