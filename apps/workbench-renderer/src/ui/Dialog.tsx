import { useEffect, useId, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface DialogProps {
  readonly open?: boolean;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
  readonly onClose?: () => void;
  readonly className?: string;
}

/** Unified modal surface built on the shared `.modal*` classes. */
export function Dialog({ open = true, title, description, children, footer, onClose, className = "" }: DialogProps) {
  const headingId = useId();
  useEffect(() => {
    if (!open || !onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  const dialog = (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <section
        className={`modal tarness-dialog ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head" id={headingId}>{title}</header>
        <div className="modal-body">
          {description === undefined ? null : <p className="prompt-description">{description}</p>}
          {children}
        </div>
        {footer === undefined ? null : <footer className="modal-foot">{footer}</footer>}
      </section>
    </div>
  );
  return typeof document === "undefined" ? dialog : createPortal(dialog, document.body);
}
