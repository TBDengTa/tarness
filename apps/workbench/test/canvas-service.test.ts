import assert from "node:assert/strict";
import { test } from "node:test";

import { CanvasEmbedController, clampCanvasBounds, type CanvasEmbedView, type CanvasEmbedWindow } from "../src/canvas-service-core.js";
import {
  mimeTypeForPath,
  normalizePickedPath,
  parseAcceptToFilters,
  pickedPathName,
  resolvePickerDefaultPath,
} from "../src/canvas-picker.js";
import { parseCanvasAttachPayload, parseCanvasBounds, parseCanvasThemePayload } from "../src/canvas-service-shared.js";

test("clampCanvasBounds clips position and size into window content", () => {
  assert.deepEqual(clampCanvasBounds({ x: -20, y: -5, width: 900, height: 600 }, { width: 800, height: 500 }), {
    x: 0,
    y: 0,
    width: 800,
    height: 500,
  });
  assert.deepEqual(clampCanvasBounds({ x: 700, y: 450, width: 300, height: 300 }, { width: 800, height: 500 }), {
    x: 700,
    y: 450,
    width: 100,
    height: 50,
  });
  assert.deepEqual(clampCanvasBounds({ x: 200.7, y: 46.2, width: 400.9, height: 0 }, { width: 800, height: 500 }), {
    x: 200,
    y: 46,
    width: 400,
    height: 1,
  });
});

function createHost(initial = { width: 1000, height: 700 }) {
  let size = { ...initial };
  let destroyed = false;
  const resizeListeners = new Set<() => void>();
  const closedListeners = new Set<() => void>();
  const view: CanvasEmbedView & {
    bounds: unknown[];
    visible: boolean[];
    colors: string[];
    urls: string[];
    reloads: number;
    closes: number;
    sent: unknown[][];
  } = {
    bounds: [],
    visible: [],
    colors: [],
    urls: [],
    reloads: 0,
    closes: 0,
    sent: [],
    setBounds(bounds) { this.bounds.push(bounds); },
    setVisible(visible) { this.visible.push(visible); },
    setBackgroundColor(color) { this.colors.push(color); },
    async loadURL(url) { this.urls.push(url); },
    reload() { this.reloads += 1; },
    close() { this.closes += 1; },
    send(channel, ...args) { this.sent.push([channel, ...args]); },
    isDestroyed: () => destroyed,
  };
  const attached: unknown[] = [];
  const detached: unknown[] = [];
  let focuses = 0;
  const hostWindow: CanvasEmbedWindow = {
    getContentSize: () => size,
    attachView: (entry) => { attached.push(entry); },
    detachView: (entry) => { detached.push(entry); },
    subscribeResize: (listener) => {
      resizeListeners.add(listener);
      return () => resizeListeners.delete(listener);
    },
    subscribeClosed: (listener) => {
      closedListeners.add(listener);
      return () => closedListeners.delete(listener);
    },
    focus: () => { focuses += 1; },
    isDestroyed: () => false,
  };
  return {
    view,
    hostWindow,
    attached,
    detached,
    get focuses() { return focuses; },
    setSize(next: { width: number; height: number }) { size = next; for (const listener of resizeListeners) listener(); },
    closeWindow() { for (const listener of closedListeners) listener(); },
    resizeListenerCount: () => resizeListeners.size,
    closedListenerCount: () => closedListeners.size,
    markDestroyed() { destroyed = true; },
  };
}

test("CanvasEmbedController manages attach, bounds, resize clamp, visibility and destroy", async () => {
  const host = createHost();
  const controller = new CanvasEmbedController(host.hostWindow, host.view);
  assert.equal(host.attached.length, 1);
  assert.equal(controller.visible, false);
  assert.deepEqual(host.view.visible, [false]);

  controller.setBounds({ x: 10, y: 50, width: 400, height: 300 });
  assert.deepEqual(controller.appliedBounds, { x: 10, y: 50, width: 400, height: 300 });

  host.setSize({ width: 500, height: 400 });
  assert.deepEqual(controller.appliedBounds, { x: 10, y: 50, width: 400, height: 300 });
  host.setSize({ width: 300, height: 200 });
  assert.deepEqual(controller.appliedBounds, { x: 10, y: 50, width: 290, height: 150 });
  assert.deepEqual(host.view.bounds.at(-1), { x: 10, y: 50, width: 290, height: 150 });

  controller.show();
  assert.equal(controller.visible, true);
  assert.equal(host.view.visible.at(-1), true);
  controller.hide();
  assert.equal(controller.visible, false);
  assert.equal(host.view.visible.at(-1), false);

  controller.setBackgroundColor("#1a1b1f");
  controller.send("tarness:canvas-internal:theme", { theme: "dark", tokens: {} });
  await controller.loadURL("http://127.0.0.1/canvas?mode=choose");
  controller.reload();
  controller.focusWindow();
  assert.deepEqual(host.view.colors, ["#1a1b1f"]);
  assert.equal(host.view.sent.length, 1);
  assert.deepEqual(host.view.urls, ["http://127.0.0.1/canvas?mode=choose"]);
  assert.equal(host.view.reloads, 1);
  assert.equal(host.focuses, 1);

  host.markDestroyed();
  controller.show();
  assert.equal(controller.visible, false);

  controller.destroy();
  assert.equal(controller.destroyed, true);
  assert.equal(host.detached.length, 1);
  assert.equal(host.view.closes, 1);
  assert.equal(host.resizeListenerCount(), 0);
  assert.equal(host.closedListenerCount(), 0);
  controller.setBounds({ x: 1, y: 1, width: 10, height: 10 });
  assert.equal(host.view.bounds.length, 3);
});

test("CanvasEmbedController destroys itself when the owner window closes", () => {
  const host = createHost();
  const controller = new CanvasEmbedController(host.hostWindow, host.view);
  host.closeWindow();
  assert.equal(controller.destroyed, true);
  assert.equal(host.detached.length, 1);
  assert.equal(host.view.closes, 1);
});

test("picker default path falls back from last folder to workspace to home", () => {
  const existing = new Set(["C:\\work\\project", "C:\\Users\\demo"]);
  const existsDirectory = (path: string) => existing.has(path);
  assert.equal(
    resolvePickerDefaultPath({
      lastDirectory: "C:\\deleted\\old",
      workspaceDirectory: "C:\\work\\project",
      home: "C:\\Users\\demo",
      existsDirectory,
    }),
    "C:\\work\\project",
  );
  assert.equal(
    resolvePickerDefaultPath({
      lastDirectory: "C:\\work\\project",
      workspaceDirectory: "C:\\missing",
      home: "C:\\Users\\demo",
      existsDirectory,
    }),
    "C:\\work\\project",
  );
  assert.equal(
    resolvePickerDefaultPath({
      workspaceDirectory: "C:\\missing",
      home: "C:\\Users\\demo",
      existsDirectory,
    }),
    "C:\\Users\\demo",
  );
  assert.equal(
    resolvePickerDefaultPath({
      workspaceDirectory: "C:\\missing",
      home: "C:\\missing",
      existsDirectory,
    }),
    undefined,
  );
});

test("accept filter and mime helpers understand common media types", () => {
  assert.deepEqual(parseAcceptToFilters("image/*,video/mp4,.MP3"), [
    { name: "支持的文件", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif", "heic", "mp4", "mp3"] },
  ]);
  assert.deepEqual(parseAcceptToFilters("audio/mpeg,audio/wav,.wav"), [
    { name: "支持的文件", extensions: ["mp3", "wav"] },
  ]);
  assert.equal(parseAcceptToFilters(""), undefined);
  assert.equal(parseAcceptToFilters("application/x-unknown"), undefined);
  assert.equal(mimeTypeForPath("C:\\tmp\\clip.MP4"), "video/mp4");
  assert.equal(mimeTypeForPath("/tmp/photo.jpeg"), "image/jpeg");
  assert.equal(mimeTypeForPath("/tmp/blob.bin"), "application/octet-stream");
  assert.equal(normalizePickedPath("  H:\\project\\folder  "), "H:\\project\\folder");
  assert.equal(pickedPathName("H:\\project\\folder"), "folder");
});

test("shared parsers validate canvas payloads and strip unsafe theme values", () => {
  assert.deepEqual(parseCanvasBounds({ x: 1.9, y: 2.2, width: 300.8, height: 200.1 }), { x: 1, y: 2, width: 300, height: 200 });
  assert.equal(parseCanvasBounds({ x: 0, y: 0, width: 0, height: 10 }), undefined);
  assert.equal(parseCanvasBounds({ x: Number.NaN, y: 0, width: 10, height: 10 }), undefined);
  assert.equal(parseCanvasBounds({ x: 999_999, y: 0, width: 10, height: 10 }), undefined);
  assert.deepEqual(parseCanvasAttachPayload({ bounds: { x: 0, y: 44, width: 800, height: 600 }, mode: "choose" }), {
    bounds: { x: 0, y: 44, width: 800, height: 600 },
    mode: "choose",
  });
  assert.equal(parseCanvasAttachPayload({ bounds: { x: 0, y: 44, width: 0, height: 600 } }), undefined);
  const theme = parseCanvasThemePayload({
    theme: "dark",
    tokens: { bg: "#121519", accent: "rgb(158, 140, 252)", red: "red; } body { display: none", text: "x".repeat(300), unknown: "ignored" },
  });
  assert.deepEqual(theme, { theme: "dark", tokens: { bg: "#121519", accent: "rgb(158, 140, 252)" } });
  assert.equal(parseCanvasThemePayload({ theme: "blue", tokens: {} }), undefined);
});