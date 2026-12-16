import { useId, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";

import { Button } from "./Button";
import { Field } from "./Field";

/** One editable value inside a {@link PromptRequest}. */
export interface PromptField {
  /** Key under which the trimmed value is returned. */
  readonly name: string;
  readonly label: string;
  readonly initialValue?: string;
  readonly placeholder?: string;
  readonly hint?: string;
  readonly required?: boolean;
  /** Render a textarea instead of a single-line input. */
  readonly multiline?: boolean;
  /** Return an error message to block submission, or undefined when the value is acceptable. */
  readonly validate?: (value: string) => string | undefined;
}

/** Everything the dialog needs to draw itself; callers supply their own localized strings. */
export interface PromptRequest {
  readonly title: string;
  readonly description?: string;
  readonly fields: readonly PromptField[];
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  /** Message shown under a required field left empty. Defaults to "Required". */
  readonly requiredMessage?: string;
  /** Style the confirm button as a destructive action. */
  readonly danger?: boolean;
}

export type PromptValues = Readonly<Record<string, string>>;

export interface PromptDialogProps {
  readonly request: PromptRequest;
  readonly onSubmit: (values: PromptValues) => void;
  readonly onCancel: () => void;
}

/**
 * In-app replacement for `window.prompt`, which Electron never implements.
 *
 * One or more fields are collected in a single modal — sequential prompts would
 * make multi-value actions (add remote, create PR) cancel half-way in the middle
 * of a gesture. Uses the shared modal classes and the Field / Button atoms so it
 * looks and behaves like every other dialog in the workbench.
 */
export function PromptDialog({ request, onSubmit, onCancel }: PromptDialogProps) {
  const headingId = useId();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(request.fields.map((field) => [field.name, field.initialValue ?? ""])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});

  const setValue = (name: string, value: string) => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => {
      if (current[name] === undefined) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const collected: Record<string, string> = {};
    const nextErrors: Record<string, string> = {};
    for (const field of request.fields) {
      const value = (values[field.name] ?? "").trim();
      collected[field.name] = value;
      if (field.required && value === "") {
        nextErrors[field.name] = request.requiredMessage ?? "Required";
        continue;
      }
      const failure = field.validate?.(value);
      if (failure !== undefined) nextErrors[field.name] = failure;
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    onSubmit(collected);
  };

  const dialog = (
    <div
      className="modal-backdrop prompt-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <section
        className="modal prompt-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        onMouseDown={(event) => { event.stopPropagation(); }}
      >
        <form onSubmit={submit} noValidate>
          <header className="modal-head" id={headingId}>{request.title}</header>
          <div className="modal-body">
            {request.description === undefined ? null : <p className="prompt-description">{request.description}</p>}
            <div className="prompt-fields">
              {request.fields.map((field, index) => (
                <Field
                  key={field.name}
                  label={field.label}
                  {...(field.hint === undefined ? {} : { hint: field.hint })}
                  {...(errors[field.name] === undefined ? {} : { error: errors[field.name] })}
                >
                  {(control) =>
                    field.multiline ? (
                      <textarea
                        {...control}
                        className="input"
                        rows={4}
                        autoFocus={index === 0}
                        value={values[field.name] ?? ""}
                        {...(field.placeholder === undefined ? {} : { placeholder: field.placeholder })}
                        onChange={(event) => { setValue(field.name, event.target.value); }}
                      />
                    ) : (
                      <input
                        {...control}
                        className="input"
                        type="text"
                        autoFocus={index === 0}
                        value={values[field.name] ?? ""}
                        {...(field.placeholder === undefined ? {} : { placeholder: field.placeholder })}
                        onChange={(event) => { setValue(field.name, event.target.value); }}
                      />
                    )
                  }
                </Field>
              ))}
            </div>
          </div>
          <footer className="modal-foot">
            <Button variant="outline" onClick={onCancel}>{request.cancelLabel}</Button>
            <Button type="submit" variant={request.danger ? "danger-solid" : "primary"}>{request.confirmLabel}</Button>
          </footer>
        </form>
      </section>
    </div>
  );

  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}
