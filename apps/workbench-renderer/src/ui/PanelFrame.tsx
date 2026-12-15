import { useId, type ReactNode } from "react";

export interface PanelFrameProps {
  /** The panel's name. Also the accessible name of the region. */
  readonly title: ReactNode;
  /** One line under the title: a count, a branch, a workspace path. */
  readonly subtitle?: ReactNode;
  /** Right-aligned controls that belong to the panel as a whole, not to its content. */
  readonly actions?: ReactNode;
  /** A strip under the header for filters, search or tabs. */
  readonly toolbar?: ReactNode;
  /** Shown instead of the body when the panel has nothing to list. */
  readonly empty?: ReactNode;
  /**
   * Drop the body padding so a table or list can reach the panel edges and own
   * its own scrolling. Both at once is the point: a padded body that also
   * scrolls puts a scrollbar 12px inside a border it should touch.
   */
  readonly flush?: boolean;
  readonly children?: ReactNode;
}

/**
 * The skeleton every panel is meant to share: header, optional toolbar, body, or
 * an empty state in place of the body.
 *
 * It exists so that switching between panels does not move the title bar or the
 * action row — the reason the panels felt unrelated was never the colour, it was
 * that each one negotiated its own height for the same three rows.
 *
 * `region` with a name (rather than a bare div) is what lets a keyboard user jump
 * between panels; the name comes from the title, so it cannot drift from what is
 * drawn. The empty slot is a prop instead of a conditional because a panel that
 * checks `items.length === 0` in six places eventually forgets one and renders a
 * header over blank space.
 */
export function PanelFrame({ title, subtitle, actions, toolbar, empty, flush = false, children }: PanelFrameProps) {
  const generated = useId();
  const titleId = `panel-${generated.replace(/[^A-Za-z0-9_-]/gu, "")}-title`;
  return (
    <section className="tarness-panel" aria-labelledby={titleId}>
      <header className="tarness-panel-head">
        <div className="tarness-panel-heading">
          <h2 className="tarness-panel-title" id={titleId}>{title}</h2>
          {subtitle === undefined ? null : <span className="tarness-panel-subtitle">{subtitle}</span>}
        </div>
        {actions === undefined ? null : <div className="tarness-panel-actions">{actions}</div>}
      </header>
      {toolbar === undefined ? null : <div className="tarness-panel-toolbar">{toolbar}</div>}
      <div className={flush ? "tarness-panel-body is-flush" : "tarness-panel-body"}>{empty ?? children}</div>
    </section>
  );
}