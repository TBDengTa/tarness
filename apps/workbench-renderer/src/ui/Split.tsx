import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

export interface SplitProps {
  readonly first: ReactNode;
  readonly second: ReactNode;
  readonly direction?: "horizontal" | "vertical";
  /** Initial size of the first pane as a percentage of the container. */
  readonly initial?: number;
  readonly min?: number;
  readonly max?: number;
  readonly className?: string;
  readonly label?: string;
}

/** Two-pane splitter with a keyboard-focusable separator. */
export function Split({ first, second, direction = "horizontal", initial = 50, min = 20, max = 80, className = "", label = "Resize panes" }: SplitProps) {
  const clamp = useCallback((value: number) => Math.min(max, Math.max(min, value)), [min, max]);
  const [ratio, setRatio] = useState(() => clamp(initial));
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number } | null>(null);

  const move = (clientX: number, clientY: number) => {
    const rect = host.current?.getBoundingClientRect();
    if (!rect) return;
    const raw = direction === "horizontal"
      ? ((clientX - rect.left) / Math.max(rect.width, 1)) * 100
      : ((clientY - rect.top) / Math.max(rect.height, 1)) * 100;
    setRatio(clamp(Math.round(raw * 10) / 10));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = { pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    move(event.clientX, event.clientY);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 10 : 2;
    if (event.key === "ArrowLeft" && direction === "horizontal") { event.preventDefault(); setRatio((v) => clamp(v - step)); }
    if (event.key === "ArrowRight" && direction === "horizontal") { event.preventDefault(); setRatio((v) => clamp(v + step)); }
    if (event.key === "ArrowUp" && direction === "vertical") { event.preventDefault(); setRatio((v) => clamp(v - step)); }
    if (event.key === "ArrowDown" && direction === "vertical") { event.preventDefault(); setRatio((v) => clamp(v + step)); }
  };
  const firstStyle = direction === "horizontal" ? { width: `${ratio}%` } : { height: `${ratio}%` };
  return (
    <div ref={host} className={`tarness-split is-${direction} ${className}`.trim()}>
      <div className="tarness-split-pane" style={firstStyle}>{first}</div>
      <div
        className="tarness-split-divider"
        role="separator"
        aria-label={label}
        aria-orientation={direction === "horizontal" ? "vertical" : "horizontal"}
        aria-valuenow={Math.round(ratio)}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      />
      <div className="tarness-split-pane">{second}</div>
    </div>
  );
}
