import { afterEach, describe, expect, it } from "vitest";

import { canvasThemeSignature, readCanvasThemePayload } from "./canvasTheme";

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
});

describe("canvasTheme", () => {
  it("reads theme mode and CSS tokens from the document root", () => {
    const root = document.documentElement;
    root.setAttribute("data-theme", "dark");
    root.style.setProperty("--bg", "#121519");
    root.style.setProperty("--surface", "#1a1b1f");
    root.style.setProperty("--accent", "#9e8cfc");
    root.style.setProperty("--font-ui-default", "Inter, sans-serif");
    root.style.setProperty("--r-8", "12px");
    const payload = readCanvasThemePayload(document);
    expect(payload.theme).toBe("dark");
    expect(payload.tokens.bg).toBe("#121519");
    expect(payload.tokens.surface).toBe("#1a1b1f");
    expect(payload.tokens.accent).toBe("#9e8cfc");
    expect(payload.tokens.fontUi).toBe("Inter, sans-serif");
    expect(payload.tokens.radius).toBe("12px");
    expect(payload.tokens.text).toBeUndefined();
    expect(canvasThemeSignature(payload)).toBe(JSON.stringify(payload));
  });

  it("defaults to light when no theme attribute is present", () => {
    expect(readCanvasThemePayload(document).theme).toBe("light");
  });
});