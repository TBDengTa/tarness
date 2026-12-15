import type { ReactNode } from "react";
import type { Annotation, DiffFile, DiffLine, DiffReport, DiffSide } from "@tarness/review";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";

/**
 * Where a row of the patch lives, expressed the way `@tarness/review` reads it.
 * Carrying the side is not decoration: `4` alone names two different lines.
 */
export interface DiffAddress {
  readonly path: string;
  readonly side: DiffSide;
  readonly line: number;
}

/**
 * The single place that decides which address a row can be annotated at.
 *
 * Deleted lines only exist in the pre-image; added and context lines only get
 * annotated on the post-image. `annotate` rejects a context line addressed at
 * the old side, so deriving it here means the review surface cannot offer a
 * gesture the model will refuse.
 */
export function addressOf(path: string, line: DiffLine): DiffAddress | null {
  if (line.kind === "del") {
    return line.oldLine === null ? null : { path, side: "old", line: line.oldLine };
  }
  return line.newLine === null ? null : { path, side: "new", line: line.newLine };
}

export interface DiffViewerProps {
  /** A patch already parsed into addressable lines, not patch text. */
  readonly report: DiffReport;
  /** Line notes; each one is drawn directly under the line it addresses. */
  readonly annotations?: readonly Annotation[];
  /**
   * Called with an address the reviewer pointed at. Omitted means the diff is
   * read-only and no annotate affordance is drawn at all — a button that does
   * nothing is worse than no button.
   */
  readonly onAnnotate?: (address: DiffAddress) => void;
  /** Replaces the default "No changes" body when the patch is empty. */
  readonly empty?: ReactNode;
}

const MARKER: Readonly<Record<DiffLine["kind"], string>> = {
  context: " ",
  add: "+",
  del: "-",
};

function keyOf(path: string, side: DiffSide, line: number): string {
  return `${path}\u0000${side}\u0000${line}`;
}

/**
 * The diff layer: one fixed row height, one monospace face, and notes pinned to
 * the row instead of floating over it.
 *
 * Rows are grouped per file and per hunk, and every annotation is rendered
 * immediately after its own line, so scrolling never separates a complaint from
 * the code it is about. Annotations whose address is no longer in the patch are
 * not dropped silently and not drawn in the wrong place — they are counted
 * below the diff, because "your note moved to a line you cannot see" is exactly
 * the failure the line addressing was introduced to prevent.
 */
export function DiffViewer({ report, annotations = [], onAnnotate, empty }: DiffViewerProps) {
  if (report.files.length === 0) {
    return <>{empty ?? <EmptyState title="No changes" />}</>;
  }

  const byAddress = new Map<string, Annotation[]>();
  for (const annotation of annotations) {
    const key = keyOf(annotation.path, annotation.side, annotation.line);
    const bucket = byAddress.get(key);
    if (bucket === undefined) byAddress.set(key, [annotation]);
    else bucket.push(annotation);
  }
  const drawn = new Set<string>();

  return (
    <div className="tarness-diff">
      {report.files.map((file: DiffFile) => (
        <section className="tarness-diff-file" aria-label={file.path} key={`${file.path}\u0000${file.status}`}>
          <header className="tarness-diff-file-head">
            <span className="tarness-diff-path">{file.path}</span>
            {file.from === undefined ? null : (
              <span className="tarness-diff-from">from {file.from}</span>
            )}
            <span className="tarness-diff-status" data-status={file.status}>
              {file.status}
            </span>
            <span className="tarness-diff-count">
              +{file.added} −{file.removed}
            </span>
          </header>
          {file.hunks.map((hunk, hunkIndex) => (
            <div className="tarness-diff-hunk" key={`${hunk.header}\u0000${hunkIndex}`}>
              <div className="tarness-diff-hunk-head">{hunk.header}</div>
              {hunk.lines.map((line, lineIndex) => {
                const address = addressOf(file.path, line);
                const notes =
                  address === null
                    ? []
                    : (byAddress.get(keyOf(file.path, address.side, address.line)) ?? []);
                for (const note of notes) drawn.add(note.id);
                return (
                  <div className="tarness-diff-row" data-kind={line.kind} key={`${lineIndex}\u0000${line.kind}`}>
                    <div className="tarness-diff-line" data-kind={line.kind}>
                      <span className="tarness-diff-gutter" aria-hidden="true">
                        {line.oldLine ?? ""}
                      </span>
                      <span className="tarness-diff-gutter" aria-hidden="true">
                        {line.newLine ?? ""}
                      </span>
                      <span className="tarness-diff-marker" aria-hidden="true">
                        {MARKER[line.kind]}
                      </span>
                      <span className="tarness-diff-text">{line.text === "" ? "\u00a0" : line.text}</span>
                      {onAnnotate === undefined || address === null ? null : (
                        <Button
                          variant="outline"
                          size="small"
                          className="tarness-diff-annotate"
                          onClick={() => onAnnotate(address)}
                          aria-label={`Annotate ${file.path} ${address.side} line ${address.line}`}
                        >
                          Note
                        </Button>
                      )}
                    </div>
                    {notes.map(note => (
                      <div className="tarness-diff-annotation" role="note" key={note.id}>
                        <span className="tarness-diff-annotation-pin">
                          {note.side}:{note.line}
                        </span>
                        <span className="tarness-diff-annotation-body">{note.body}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      ))}
      {annotations.length === drawn.size ? null : (
        <p className="tarness-diff-orphans">
          {annotations.length - drawn.size} note{annotations.length - drawn.size === 1 ? "" : "s"} no longer
          address a line in this patch
        </p>
      )}
    </div>
  );
}