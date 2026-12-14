import type { ReactNode } from "react";

export interface EmptyStateProps {
  /** One line that says what is missing, not that something is missing. */
  readonly title: ReactNode;
  /** How to get out of the empty state. Omitted when there is nothing the reader can do. */
  readonly hint?: ReactNode;
  /** The action that leaves the state, usually a `Button`. */
  readonly action?: ReactNode;
  /** Decorative glyph; hidden from assistive tech because `title` already says it. */
  readonly icon?: ReactNode;
}

/**
 * The "nothing here yet" body for a panel.
 *
 * Only the class that already exists (`.empty`) is used, so an empty panel looks
 * the same whether it was written this month or two years ago. The icon is
 * `aria-hidden`: it repeats the title, and a screen reader reading "folder,
 * no files yet" twice is worse than once.
 */
export function EmptyState({ title, hint, action, icon }: EmptyStateProps) {
  return (
    <div className="empty">
      {icon === undefined ? null : <span aria-hidden="true">{icon}</span>}
      <div>{title}</div>
      {hint === undefined ? null : <div>{hint}</div>}
      {action}
    </div>
  );
}