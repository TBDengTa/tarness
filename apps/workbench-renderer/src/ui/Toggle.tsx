import { useId } from "react";

export interface ToggleProps {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  /** Visible text next to the switch. Omit only if the caller names it elsewhere. */
  readonly label?: string;
  readonly disabled?: boolean;
  readonly id?: string;
  readonly className?: string;
}

/**
 * An on/off switch.
 *
 * `role="switch"` on a button rather than a styled checkbox: the checked state
 * is then a single attribute assistive tech announces as "on"/"off", and Space
 * and Enter both work without a hidden input to keep in sync. The visible label
 * is a real `<label for>` so clicking the words works too - a switch whose text
 * is not clickable reads as broken even when the switch itself is fine.
 */
export function Toggle({ checked, onCheckedChange, label, disabled = false, id, className }: ToggleProps) {
  const generated = useId();
  const buttonId = id ?? `toggle-${generated.replace(/[^A-Za-z0-9_-]/gu, "")}`;
  return (
    <span className={className === undefined ? "tarness-toggle" : `tarness-toggle ${className}`}>
      <button
        type="button"
        role="switch"
        id={buttonId}
        className="tarness-toggle-track"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
      >
        <span className="tarness-toggle-thumb" aria-hidden="true" />
      </button>
      {label === undefined ? null : (
        <label className="tarness-toggle-label" htmlFor={buttonId}>
          {label}
        </label>
      )}
    </span>
  );
}