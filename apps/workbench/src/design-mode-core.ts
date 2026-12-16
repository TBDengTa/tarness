import {
  elementToPromptContext,
  parseCapture,
  type CaptureScreenshot,
  type ElementCapture,
} from "@tarness/design-mode";

/** Injected into the embedded page; highlights hovered elements and resolves one click (or null on Escape). */
export const DESIGN_PICKER_SCRIPT = String.raw`(() => new Promise((resolve) => {
  const previous = document.getElementById("__tarness_design_overlay__");
  if (previous) previous.remove();
  const overlay = document.createElement("div");
  overlay.id = "__tarness_design_overlay__";
  overlay.style.cssText = [
    "position:fixed", "pointer-events:none", "z-index:2147483647", "box-sizing:border-box",
    "border:2px solid #2563eb", "background:rgba(37,99,235,0.12)", "border-radius:2px",
    "transition:all 40ms linear", "top:0", "left:0", "width:0", "height:0",
  ].join(";");
  const badge = document.createElement("div");
  badge.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:2147483647;pointer-events:none;padding:4px 8px;border-radius:4px;background:#111827;color:#f9fafb;font:12px/1.4 system-ui,sans-serif;";
  badge.textContent = "Tarness design mode: click an element, Esc cancels";
  document.documentElement.appendChild(overlay);
  document.documentElement.appendChild(badge);

  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const step = { tag };
    const id = el.getAttribute && el.getAttribute("id");
    if (id) step.id = id;
    else if (el.classList && el.classList.length) step.classes = Array.from(el.classList).slice(0, 24);
    const parent = el.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter((node) => node.tagName === el.tagName);
      step.index = siblings.indexOf(el) + 1;
      step.siblingCount = siblings.length;
    }
    return step;
  };
  const styleOf = (el) => {
    const computed = getComputedStyle(el);
    const style = {};
    for (let i = 0; i < computed.length && i < 500; i += 1) {
      const property = computed[i];
      style[property] = computed.getPropertyValue(property);
    }
    return style;
  };
  let hovered = null;
  const show = (el) => {
    const rect = el.getBoundingClientRect();
    overlay.style.left = rect.left + "px";
    overlay.style.top = rect.top + "px";
    overlay.style.width = rect.width + "px";
    overlay.style.height = rect.height + "px";
  };
  const onMove = (event) => {
    const target = event.target;
    if (!(target instanceof Element) || target === overlay || target === badge) return;
    hovered = target;
    show(target);
  };
  const cleanup = () => {
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    badge.remove();
  };
  const onKey = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cleanup();
    resolve(null);
  };
  const onClick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const el = hovered || (event.target instanceof Element ? event.target : document.documentElement);
    cleanup();
    const rect = el.getBoundingClientRect();
    const steps = [];
    for (let node = el; node; node = node.parentElement) steps.unshift(describe(node));
    let html = el.outerHTML || "";
    if (html.length > 500000) html = html.slice(0, 500000);
    const text = ((el.innerText || el.textContent || "") + "").trim().slice(0, 2000);
    const capture = {
      steps: steps.slice(-64),
      rect: { x: rect.left, y: rect.top, width: Math.max(0, rect.width), height: Math.max(0, rect.height) },
      style: styleOf(el),
      html,
      text,
      pageTitle: (document.title || "").slice(0, 300),
      devicePixelRatio: window.devicePixelRatio || 1,
    };
    resolve({ capture, baseline: styleOf(document.documentElement) });
  };
  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);
}))()`;

export function captureRectPixels(rect: { readonly x?: unknown; readonly y?: unknown; readonly width?: unknown; readonly height?: unknown }): { x: number; y: number; width: number; height: number } {
  const value = (raw: unknown, fallback: number): number => (typeof raw === "number" && Number.isFinite(raw) ? raw : fallback);
  const x = Math.max(0, Math.floor(value(rect.x, 0)));
  const y = Math.max(0, Math.floor(value(rect.y, 0)));
  const width = Math.min(100_000, Math.max(1, Math.ceil(value(rect.width, 1))));
  const height = Math.min(100_000, Math.max(1, Math.ceil(value(rect.height, 1))));
  return { x, y, width, height };
}

function baselineOf(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const baseline: Record<string, string> = {};
  let count = 0;
  for (const [property, value] of Object.entries(raw)) {
    if (count >= 500) break;
    if (typeof value !== "string" || value.length > 4_000) continue;
    baseline[property] = value;
    count += 1;
  }
  return baseline;
}

export interface DesignPickBuild {
  readonly capture: ElementCapture;
  readonly prompt: string;
}

/** Validate an IPC pick result with `@tarness/design-mode` and render the composer prompt. */
export function buildDesignPick(raw: unknown, screenshot: CaptureScreenshot): DesignPickBuild {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("Design capture is empty");
  const record = raw as Record<string, unknown>;
  const nested = typeof record.capture === "object" && record.capture !== null && !Array.isArray(record.capture)
    && !Array.isArray(record.steps)
    ? record.capture as Record<string, unknown>
    : undefined;
  const source = nested ?? record;
  const baseline = baselineOf(record.baseline ?? source.baseline);
  const candidate: Record<string, unknown> = { ...source, screenshot };
  delete candidate.baseline;
  delete candidate.capture;
  const capture = parseCapture(candidate);
  const prompt = elementToPromptContext(capture, { baseline });
  return { capture, prompt };
}

export function designScreenshotName(now: Date, token: string): string {
  const stamp = now.toISOString().replace(/[-:]/gu, "").replace(/\.\d+Z$/u, "Z");
  return `design-${stamp}-${token.slice(0, 8)}.png`;
}
