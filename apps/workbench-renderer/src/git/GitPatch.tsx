import { useMemo } from "react";
import { parseUnifiedDiff, type DiffReport } from "@tarness/review";
import { DiffLine, type ChangesDiffLine } from "../conversation/ChangesPanel";

type PatchRow = ChangesDiffLine | { kind: "header"; text: string };

const MARK: Readonly<Record<"add" | "del" | "context", "+" | "-" | " ">> = {
  add: "+",
  del: "-",
  context: " ",
};

/** Every line as a header row, used when the patch cannot be addressed. */
function rawRows(patch: string): PatchRow[] {
  return patch.split(/\r?\n/u).map(line => ({ kind: "header", text: line }));
}

/**
 * Patch text to render rows, addressed by `@tarness/review`.
 *
 * This used to be a third copy of hunk walking (the second lives in the review
 * package, the first in the changes panel). A local copy drifts: this one had
 * already grown its own trailing-newline guard — the same bug the review parser
 * carried for months without anybody noticing. One parser, one set of addresses.
 *
 * A failed parse is not an exception here: this surface is fed whatever `git`
 * printed. Falling back to the raw text keeps the diff visible, which is
 * strictly better than an empty panel with a stack trace behind it.
 */
function patchRows(patch: string): PatchRow[] {
  let report: DiffReport;
  try {
    report = parseUnifiedDiff(patch);
  } catch {
    return rawRows(patch);
  }
  const rows: PatchRow[] = [];
  for (const file of report.files) {
    if (file.path !== "") {
      const from = file.from ?? file.path;
      rows.push({ kind: "header", text: `diff --git a/${from} b/${file.path}` });
    }
    for (const hunk of file.hunks) {
      rows.push({ kind: "header", text: hunk.header });
      for (const line of hunk.lines) {
        rows.push({
          kind: "row",
          mark: MARK[line.kind],
          oldLn: line.oldLine === null ? "" : String(line.oldLine),
          newLn: line.newLine === null ? "" : String(line.newLine),
          text: line.text,
        });
      }
    }
  }
  return rows.length === 0 ? rawRows(patch) : rows;
}

export function GitPatch({ patch, split }: { patch: string; split: boolean }) {
  const rows = useMemo(() => patchRows(patch), [patch]);
  return rows.map((row, index) => row.kind === "header"
    ? <div key={index} className="diff-head-row">{row.text}</div>
    : <DiffLine key={index} line={row} split={split} />);
}