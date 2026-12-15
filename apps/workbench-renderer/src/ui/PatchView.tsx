import { useMemo, type ReactNode } from "react";
import { parseUnifiedDiff, type Annotation, type DiffReport } from "@tarness/review";
import { DiffViewer, type DiffAddress } from "./DiffViewer";

export type PatchViewProps = {
  /** Patch text, exactly as `git` printed it. */
  readonly patch: string;
  readonly split?: boolean;
  readonly annotations?: readonly Annotation[];
  readonly onAnnotate?: (address: DiffAddress) => void;
  readonly empty?: ReactNode;
};

/**
 * A patch string, drawn by the one diff renderer.
 *
 * The panels upstream are fed whatever `git` printed — a truncated hunk, a
 * fragment with the `diff --git` line sliced off, binary noise. Parsing is
 * therefore not allowed to be the thing that empties the panel: a failed parse
 * falls back to the raw text, which is still readable and still selectable,
 * which beats a blank box with a stack trace behind it.
 */
export function PatchView({ patch, split, annotations, onAnnotate, empty }: PatchViewProps) {
  const report = useMemo<DiffReport | null>(() => {
    try {
      return parseUnifiedDiff(patch);
    } catch {
      return null;
    }
  }, [patch]);

  if (report === null) {
    return <pre className="tarness-diff-raw">{patch}</pre>;
  }
  return (
    <DiffViewer report={report} split={split} annotations={annotations} onAnnotate={onAnnotate} empty={empty} />
  );
}
