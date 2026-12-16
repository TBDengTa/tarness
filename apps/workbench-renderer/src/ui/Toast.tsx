import type { ReactNode } from "react";
import { Icon, type IconName } from "../icons";

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

export interface ToastProps {
  readonly message: string;
  readonly icon?: IconName;
  readonly sticky?: boolean;
  readonly leaving?: boolean;
  readonly variant?: "default" | "capsule";
  readonly action?: ToastAction | undefined;
  readonly onAction?: () => void;
  readonly children?: ReactNode;
}

/** Presentational toast row; queues and timers stay in `ToastHost`. */
export function Toast({ message, icon = "info", sticky = false, leaving = false, variant = "default", action, onAction }: ToastProps) {
  const classes = [
    "toast",
    sticky ? "is-busy" : "",
    leaving ? "leaving" : "",
    variant === "capsule" ? "is-capsule" : "",
    action ? "has-action" : "",
  ].filter(Boolean).join(" ");
  return (
    <div className={classes}>
      {sticky ? <span className="spinner" aria-hidden="true" /> : <Icon name={icon} extra="sm" />}
      <span>{message}</span>
      {action ? (
        <button type="button" className="toast-action" onClick={() => { action.onClick(); onAction?.(); }}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}
