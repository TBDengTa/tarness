/**
 * 从 Tarness 渲染层读取设计 token 并生成画布可消费的主题载荷。
 *
 * 只读取 `document.documentElement` 的计算样式；不写死任何颜色值。
 */

import type {
  CanvasThemePayload,
  CanvasThemeTokenKey,
} from "../../../workbench/src/canvas-service-shared";

export const CANVAS_THEME_TOKEN_SELECTORS: Readonly<Record<CanvasThemeTokenKey, string>> = {
  bg: "--bg",
  bgInset: "--bg-inset",
  surface: "--surface",
  surface2: "--surface-2",
  surface3: "--surface-3",
  surfaceHover: "--surface-hover",
  surfaceActive: "--surface-active",
  border: "--border",
  borderStrong: "--border-strong",
  text: "--text",
  text2: "--text-2",
  text3: "--text-3",
  textFaint: "--text-faint",
  textOnAccent: "--text-on-accent",
  accent: "--accent",
  accentHover: "--accent-hover",
  accentSoft: "--accent-soft",
  accentBorder: "--accent-border",
  green: "--green",
  amber: "--amber",
  red: "--red",
  blue: "--blue",
  fontUi: "--font-ui-default",
  radius: "--r-8",
};

export function readCanvasThemePayload(doc: Document = document): CanvasThemePayload {
  const root = doc.documentElement;
  const theme: "light" | "dark" = root.getAttribute("data-theme") === "dark" ? "dark" : "light";
  const view = doc.defaultView;
  if (!view) return { theme, tokens: {} };
  const style = view.getComputedStyle(root);
  const tokens: Partial<Record<CanvasThemeTokenKey, string>> = {};
  for (const [key, cssVariable] of Object.entries(CANVAS_THEME_TOKEN_SELECTORS) as Array<[CanvasThemeTokenKey, string]>) {
    const value = style.getPropertyValue(cssVariable).trim();
    if (value.length > 0 && value.length <= 240) tokens[key] = value;
  }
  return { theme, tokens };
}

export function canvasThemeSignature(payload: CanvasThemePayload): string {
  return JSON.stringify(payload);
}

/** 与 Tarness 根元素外观切换保持同步的属性。 */
export const CANVAS_THEME_OBSERVED_ATTRIBUTES = [
  "data-theme",
  "data-palette",
  "data-density",
  "data-light",
  "data-backdrop",
  "class",
  "style",
] as const;