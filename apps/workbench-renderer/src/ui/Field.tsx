import { useId, type ReactNode } from "react";

/** Handed to the control so the label, hint and error point at the same element. */
export interface FieldControlProps {
  readonly id: string;
  readonly "aria-describedby"?: string;
  readonly "aria-invalid"?: true;
}

export interface FieldProps {
  readonly label: ReactNode;
  /** One line under the control, for the normal case. Replaced by `error` when both are set. */
  readonly hint?: ReactNode;
  readonly error?: ReactNode;
  /** Stable id for the control. Generated when omitted, which is the usual case. */
  readonly id?: string;
  /**
   * Renders the control. A render prop rather than `cloneElement`: the caller
   * keeps every prop it sets, nothing is rewritten behind its back, and a control
   * that is not a single element (a textarea plus a counter, a group of radios)
   * works the same way.
   */
  readonly children: (control: FieldControlProps) => ReactNode;
}

/**
 * Label, control, hint and error, wired so that the association survives
 * copying the markup: `htmlFor` and `id` come from one value, and the hint and
 * error are named in `aria-describedby` only while they are on screen.
 */
export function Field({ label, hint, error, id, children }: FieldProps) {
  const generated = useId();
  // React's generated ids contain characters that are legal in an id but awkward
  // in selectors and in `aria-labelledby` lists; keep the readable ones.
  const controlId = id ?? `field-${generated.replace(/[^A-Za-z0-9_-]/gu, "")}`;
  const hintId = `${controlId}-hint`;
  const errorId = `${controlId}-error`;
  const describedBy = [hint === undefined ? undefined : hintId, error === undefined ? undefined : errorId]
    .filter((value): value is string => value !== undefined)
    .join(" ");
  return (
    <div className="field">
      <label htmlFor={controlId}>{label}</label>
      {children({
        id: controlId,
        ...(describedBy === "" ? {} : { "aria-describedby": describedBy }),
        ...(error === undefined ? {} : { "aria-invalid": true as const }),
      })}
      {hint === undefined ? null : <span className="desc" id={hintId}>{hint}</span>}
      {error === undefined ? null : <span className="error" id={errorId} role="alert">{error}</span>}
    </div>
  );
}