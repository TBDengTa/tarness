/**
 * The atom layer: components that only assemble what `styles/tokens.css` and
 * `styles/components.css` already define.
 *
 * Nothing here states a colour, a radius or a spacing value. If an atom needs a
 * look that does not exist yet, the class goes into `styles/components.css` next
 * to its siblings — `verify-design-tokens` keeps the colour count from growing,
 * and a second stylesheet would make the token layer optional again.
 */

export { Badge, type BadgeProps, type BadgeTone } from "./Badge";
export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from "./Button";
export { DiffViewer, addressOf, type DiffAddress, type DiffViewerProps } from "./DiffViewer";
export { EmptyState, type EmptyStateProps } from "./EmptyState";
export { Field, type FieldControlProps, type FieldProps } from "./Field";
export { IconButton, type IconButtonProps, type IconButtonVariant } from "./IconButton";
export { PanelFrame, type PanelFrameProps } from "./PanelFrame";
export { PatchView, type PatchViewProps } from "./PatchView";
export { PromptDialog, type PromptDialogProps, type PromptField, type PromptRequest, type PromptValues } from "./PromptDialog";
export { Tabs, type TabItem, type TabsProps } from "./Tabs";
export { Toggle, type ToggleProps } from "./Toggle";
export { Select, type SelectProps } from "./Select";
export { Dialog, type DialogProps } from "./Dialog";
export { Toast, type ToastAction, type ToastProps } from "./Toast";
export { Table, type TableColumn, type TableProps } from "./Table";
export { Split, type SplitProps } from "./Split";
