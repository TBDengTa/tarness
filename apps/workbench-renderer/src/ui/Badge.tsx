import type { ReactNode } from "react";

/**
 * What the colour says. The five names cover the meanings the new panels need:
 * a neutral count, "this is the active thing", done, needs attention, failed.
 */
export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

export interface BadgeProps {
  readonly tone?: BadgeTone;
  /** Full text for a badge whose own label is abbreviated, such as a branch short id. */
  readonly title?: string;
  readonly children: ReactNode;
}

/**
 * A short status word or count.
 *
 * The colours come from the tint tokens rather than from literals, so a badge is
 * legible in both themes without anyone re-checking it per theme; `data-tone` is
 * the only thing that varies, which also means a caller can style one tone
 * without matching on markup.
 */
export function Badge({ tone = "neutral", title, children }: BadgeProps) {
  return (
    <span className="tarness-badge" data-tone={tone} {...(title === undefined ? {} : { title })}>
      {children}
    </span>
  );
}