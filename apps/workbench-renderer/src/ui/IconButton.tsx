import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "../icons";

export type IconButtonVariant = "ghost" | "outline" | "danger";

const VARIANT_CLASS: Readonly<Record<IconButtonVariant, string | undefined>> = {
  ghost: undefined,
  outline: "outline",
  danger: "danger",
};

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className"> {
  /**
   * Required, unlike `Button`: an icon-only control has no text for a screen
   * reader to fall back on, and "button" is not a name. Making it optional here
   * is how a toolbar ends up with eight unlabelled buttons.
   */
  readonly label: string;
  readonly icon: IconName;
  readonly variant?: IconButtonVariant;
  readonly size?: "small" | "medium";
  readonly className?: string;
}

/**
 * A square, icon-only button.
 *
 * `title` defaults to `label`: the visible tooltip and the accessible name must
 * say the same thing, or a sighted user and a screen-reader user are told
 * different things about the same control.
 */
export function IconButton({
  label,
  icon,
  variant = "ghost",
  size = "medium",
  type = "button",
  title = label,
  className,
  ...rest
}: IconButtonProps) {
  const classes = ["tarness-icon-btn", VARIANT_CLASS[variant], size === "small" ? "small" : undefined, className]
    .filter((part): part is string => part !== undefined)
    .join(" ");
  return (
    <button {...rest} type={type} className={classes} aria-label={label} title={title}>
      <Icon name={icon} extra="sm" />
    </button>
  );
}

/** Re-exported so a caller can type a toolbar entry without importing `icons`. */
export type { IconName };