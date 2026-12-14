import type { ButtonHTMLAttributes, ReactNode } from "react";

/**
 * Visual weight. Each name maps onto a class that already exists in
 * `styles/components.css`; this layer adds types and behaviour, not a second look.
 */
export type ButtonVariant = "default" | "primary" | "outline" | "danger" | "danger-solid";

/** Height step. `medium` is the 28px default the rest of the app uses. */
export type ButtonSize = "small" | "medium" | "large";

const VARIANT_CLASS: Readonly<Record<ButtonVariant, string | undefined>> = {
  default: undefined,
  primary: "primary",
  outline: "outline",
  danger: "danger",
  "danger-solid": "danger solid",
};

const SIZE_CLASS: Readonly<Record<ButtonSize, string | undefined>> = {
  small: "small",
  medium: undefined,
  large: "lg",
};

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children"> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  /**
   * Marks the action as running. The button stays at its width (so a row does not
   * jump) but cannot be pressed again, and `aria-busy` tells assistive tech why.
   */
  readonly loading?: boolean;
  readonly className?: string;
  readonly children?: ReactNode;
}

/**
 * A button in the shared visual language.
 *
 * `type` defaults to `button`: inside a form, the default `submit` turns a
 * "cancel" into a submit as soon as someone forgets the attribute, and that bug
 * is invisible until it fires.
 */
export function Button({
  variant = "default",
  size = "medium",
  loading = false,
  type = "button",
  disabled = false,
  className,
  children,
  ...rest
}: ButtonProps) {
  const classes = ["btn", VARIANT_CLASS[variant], SIZE_CLASS[size], className]
    .filter((part): part is string => part !== undefined && part !== "")
    .join(" ");
  return (
    <button
      {...rest}
      type={type}
      className={classes}
      disabled={disabled || loading}
      {...(loading ? { "aria-busy": true, "data-loading": "" } : {})}
    >
      {children}
    </button>
  );
}