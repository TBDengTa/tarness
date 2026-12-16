import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDesignPick, captureRectPixels, DESIGN_PICKER_SCRIPT, designScreenshotName } from "../src/design-mode-core.js";

const raw = {
  capture: {
    steps: [
      { tag: "html" },
      { tag: "body" },
      { tag: "div", id: "card", index: 1, siblingCount: 1 },
    ],
    rect: { x: 10, y: 20, width: 240.5, height: 120.2 },
    style: { display: "flex", color: "rgb(17, 24, 39)", "font-family": "system-ui" },
    html: '<div id="card"><script>alert(1)</script><p>Hello</p></div>',
    text: "Hello",
    pageTitle: "Demo",
    devicePixelRatio: 1,
  },
  baseline: { "font-family": "system-ui", "color": "rgb(0, 0, 0)" },
};

describe("design mode core", () => {
  it("validates a pick through @tarness/design-mode and renders a clean prompt", () => {
    const built = buildDesignPick(raw, { name: "design-a.png", width: 480, height: 240 });
    assert.equal(built.capture.steps[2]?.id, "card");
    assert.deepEqual(built.capture.screenshot, { name: "design-a.png", width: 480, height: 240 });
    assert.match(built.prompt, /^Design element — "Hello"/m);
    assert.match(built.prompt, /Selector: div#card/);
    assert.match(built.prompt, /Box: 241 × 120 at \(10, 20\)/);
    assert.match(built.prompt, /`display: flex`|display: flex/);
    assert.doesNotMatch(built.prompt, /<script>/);
    assert.match(built.prompt, /Screenshot: design-a\.png \(480 × 240, 1× scale\)/);
  });

  it("rejects captures that fail validation", () => {
    assert.throws(() => buildDesignPick(null, { name: "a.png", width: 1, height: 1 }), /empty/);
    assert.throws(() => buildDesignPick({ capture: { steps: [], rect: { x: 0, y: 0, width: 1, height: 1 }, style: {}, html: "<p/>" } }, { name: "a.png", width: 1, height: 1 }), /steps/);
    assert.throws(() => buildDesignPick({ ...raw, capture: { ...raw.capture, rect: { x: 0, y: 0, width: -4, height: 10 } } }, { name: "a.png", width: 1, height: 1 }), /negative/);
  });

  it("clamps screenshot clip rectangles and names PNG files", () => {
    assert.deepEqual(captureRectPixels({ x: -3, y: 2.7, width: 100.1, height: 0 }), { x: 0, y: 2, width: 101, height: 1 });
    assert.equal(designScreenshotName(new Date("2026-12-16T08:09:10.123Z"), "12345678-abcd"), "design-20261216T080910Z-12345678.png");
    assert.match(DESIGN_PICKER_SCRIPT, /__tarness_design_overlay__/);
    assert.match(DESIGN_PICKER_SCRIPT, /Escape/);
  });
});
