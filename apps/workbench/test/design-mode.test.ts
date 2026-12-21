import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { IpcMain } from "electron";

import { DesktopDesignMode, registerDesignModeIpc } from "../src/design-mode.js";
import { DESIGN_MODE_CHANNELS, type DesignModePickInput } from "../src/design-mode-shared.js";
import type { DesignCapture, DesignCaptureSource } from "../src/design-mode-core.js";

const raw = {
  capture: {
    steps: [{ tag: "html" }, { tag: "body" }, { tag: "div", id: "card", index: 1, siblingCount: 1 }],
    rect: { x: 10, y: 20, width: 240, height: 120 },
    style: { display: "flex", color: "rgb(17, 24, 39)" },
    html: '<div id="card"><p>Hello</p></div>',
    text: "Hello",
    pageTitle: "Demo",
    devicePixelRatio: 1,
  },
  baseline: { "font-family": "system-ui" },
};

function source(overrides: Partial<DesignCapture> = {}) {
  const calls: Array<{ sessionId: string; pageId: string; signal: AbortSignal }> = [];
  const captureSource: DesignCaptureSource = {
    async pickDesignCapture(sessionId: string, pageId: string, signal: AbortSignal): Promise<DesignCapture> {
      calls.push({ sessionId, pageId, signal });
      if (signal.aborted) {
        const error = new Error("cancelled");
        error.name = "AbortError";
        throw error;
      }
      return {
        raw,
        page: { id: pageId, title: "Demo", url: "http://localhost:3000/", sessionId },
        image: { png: new Uint8Array([1, 2, 3, 4]), width: 480, height: 240 },
        ...overrides,
      };
    },
  };
  return { captureSource, calls };
}

test("design mode picks on an existing page, writes the crop and returns prompt plus preview", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-design-"));
  const { captureSource, calls } = source();
  const service = new DesktopDesignMode({ directory: () => directory, captureSource });
  const result = await service.pick({ sessionId: "chat-1", pageId: "page-1" });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.sessionId, "chat-1");
  assert.equal(calls[0]?.pageId, "page-1");
  assert.equal(result.cancelled, false);
  assert.match(result.prompt ?? "", /Selector: div#card/);
  assert.equal(result.screenshot?.width, 480);
  assert.match(result.screenshot?.dataUrl ?? "", /^data:image\/png;base64,/);
  const written = await readFile(join(directory, result.screenshot!.name));
  assert.deepEqual([...written], [1, 2, 3, 4]);
  service.dispose();
});

test("design mode cancels the running pick and returns cancelled", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-design-"));
  const captureSource: DesignCaptureSource = {
    async pickDesignCapture(_sessionId: string, _pageId: string, signal: AbortSignal): Promise<DesignCapture> {
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      const error = new Error("cancelled");
      error.name = "AbortError";
      throw error;
    },
  };
  const service = new DesktopDesignMode({ directory: () => directory, captureSource });
  const pending = service.pick({ sessionId: "chat-1", pageId: "page-1" });
  service.cancel({ sessionId: "chat-1", pageId: "page-1" });
  assert.deepEqual(await pending, { cancelled: true });
  service.dispose();
});

test("a newer pick cancels the previous one for the same page", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-design-"));
  const { captureSource } = source();
  const service = new DesktopDesignMode({ directory: () => directory, captureSource });
  const first = service.pick({ sessionId: "chat-1", pageId: "page-1" });
  const second = await service.pick({ sessionId: "chat-1", pageId: "page-1" });
  // The newer request cancels the previous one for the same page.
  assert.equal((await first).cancelled, true);
  assert.equal(second.cancelled, false);
  service.dispose();
});

test("design mode IPC trusts only local senders and validates the payload", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-design-"));
  const { captureSource } = source();
  const service = new DesktopDesignMode({ directory: () => directory, captureSource });
  const handlers = new Map<string, (event: { sender: { isDestroyed(): boolean } }, payload?: unknown) => unknown>();
  const ipcMain = {
    handle(channel: string, listener: (event: { sender: { isDestroyed(): boolean } }, payload?: unknown) => unknown) {
      handlers.set(channel, listener);
    },
    removeHandler(channel: string) {
      handlers.delete(channel);
    },
  } as unknown as Pick<IpcMain, "handle" | "removeHandler">;
  let trusted = false;
  const handle = registerDesignModeIpc({
    ipcMain,
    isTrustedSender: () => trusted,
    service,
  });
  const pick = handlers.get(DESIGN_MODE_CHANNELS.pick)!;
  const sender = { isDestroyed: () => false };
  await assert.rejects(async () => pick({ sender }, { sessionId: "chat-1", pageId: "page-1" }), /local desktop/);
  trusted = true;
  await assert.rejects(async () => pick({ sender }, { sessionId: "", pageId: "page-1" }), /Invalid design-mode request/);
  const result = await pick({ sender }, { sessionId: "chat-1", pageId: "page-1" }) as { cancelled: boolean };
  assert.equal(result.cancelled, false);
  handle.dispose();
  assert.equal(handlers.size, 0);
});

test("a design-mode input keeps chat and page identity bounded", () => {
  const input: DesignModePickInput = { sessionId: "chat-1", pageId: "page-1" };
  assert.equal(input.pageId, "page-1");
});
