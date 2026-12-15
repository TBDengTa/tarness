import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem {
  readonly id: string;
  readonly label: ReactNode;
  /** Count or state shown after the label; not part of the accessible name unless textual. */
  readonly badge?: ReactNode;
  readonly disabled?: boolean;
}

export interface TabsProps {
  readonly tabs: readonly TabItem[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  /** Accessible name for the tab strip itself, e.g. "Repository views". */
  readonly label: string;
  readonly className?: string;
}

/**
 * A tab strip, keyboard complete.
 *
 * Roving tabindex, Arrow/Home/End, and selection following focus: the ARIA
 * authoring practice for tabs exists because a tab strip that only reacts to
 * clicks is unusable without a mouse, and one where Tab walks every tab is
 * unusable with one. Selection follows focus here because the panels are cheap
 * to render; if a panel ever becomes expensive this becomes manual activation,
 * which is a deliberate change and not a silent default.
 *
 * The strip renders no panel. Callers already own their bodies, and a component
 * that owns both would have to guess where the panel goes in their layout.
 */
export function Tabs({ tabs, value, onChange, label, className }: TabsProps) {
  const strip = useRef<HTMLDivElement>(null);

  function focusAt(index: number) {
    // DOM order, not `tabs` order: the two are the same list by construction and
    // the DOM one needs no id escaping to be found again.
    const enabled = [...(strip.current?.querySelectorAll<HTMLButtonElement>(".tarness-tab") ?? [])]
      .filter(node => !node.disabled);
    if (enabled.length === 0) return;
    const wrapped = ((index % enabled.length) + enabled.length) % enabled.length;
    const node = enabled[wrapped]!;
    onChange(node.dataset.tabId ?? "");
    node.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = tabs.filter(tab => tab.disabled !== true);
    const current = enabled.findIndex(tab => tab.id === value);
    const last = enabled.length - 1;
    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        focusAt(current + 1);
        break;
      case "ArrowLeft":
        event.preventDefault();
        focusAt(current - 1);
        break;
      case "Home":
        event.preventDefault();
        focusAt(0);
        break;
      case "End":
        event.preventDefault();
        focusAt(last);
        break;
      default:
        break;
    }
  }

  return (
    <div
      ref={strip}
      role="tablist"
      aria-label={label}
      className={className === undefined ? "tarness-tabs" : `tarness-tabs ${className}`}
      onKeyDown={onKeyDown}
    >
      {tabs.map(tab => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            data-tab-id={tab.id}
            className="tarness-tab"
            aria-selected={selected}
            // Only the selected tab is in the Tab order; the rest are reachable
            // with the arrow keys. Otherwise Tab walks the whole strip.
            tabIndex={selected ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => onChange(tab.id)}
          >
            <span className="tarness-tab-label">{tab.label}</span>
            {tab.badge === undefined ? null : <span className="tarness-tab-badge">{tab.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}