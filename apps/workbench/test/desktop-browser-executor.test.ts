import assert from "node:assert/strict";
import { test } from "node:test";
import { connect } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DesktopBrowserExecutor, type DesktopBrowserWindow } from "../src/desktop-browser-executor.js";

function fakeWindow() {
  const calls: string[] = [];
  const inputs: Array<Record<string, unknown>> = [];
  let url = "about:blank";
  const listeners = new Map<string, Array<() => void>>();
  const window: DesktopBrowserWindow = {
    contents: {
      getURL: () => url,
      getTitle: () => "Fake page",
      loadURL: async (next: string) => { calls.push(`load:${next}`); url = next; },
      goBack: () => { calls.push("back"); },
      goForward: () => { calls.push("forward"); },
      reload: () => { calls.push("reload"); },
      stop: () => { calls.push("stop"); },
      capturePage: async () => ({ toJPEG: () => Buffer.from("fake-jpeg"), getSize: () => ({ width: 800, height: 600 }) }),
      sendInputEvent: (event: Record<string, unknown>) => { inputs.push(event); },
      on: (event: string, listener: (...args: never[]) => void) => {
        const list = listeners.get(event) ?? [];
        list.push(listener as () => void);
        listeners.set(event, list);
      },
    },
    close: () => { calls.push("close"); for (const listener of listeners.get("closed") ?? []) listener(); },
    onClose: listener => {
      const list = listeners.get("closed") ?? [];
      list.push(listener);
      listeners.set("closed", list);
    },
  };
  return { window, calls, inputs };
}

/** Reads newline-delimited JSON events from an observation socket. */
function reader(socket: ReturnType<typeof connect>) {
  const events: Array<Record<string, unknown>> = [];
  let pending = "";
  let ok = false;
  socket.on("data", chunk => {
    pending += chunk.toString("utf8");
    for (let index = pending.indexOf("\n"); index >= 0; index = pending.indexOf("\n")) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      if (!ok) { ok = line === "OK"; continue; }
      events.push(JSON.parse(line) as Record<string, unknown>);
    }
  });
  return {
    events,
    get ok() { return ok; },
    async waitFor(predicate: (event: Record<string, unknown>) => boolean, timeoutMs = 4000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = events.find(predicate);
        if (found) return found;
        if (Date.now() > deadline) throw new Error(`observation event not received: ${JSON.stringify(events)}`);
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    },
  };
}

test("desktop executor serves native tabs and the private observation protocol", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tarness-browser-executor-"));
  const { window, calls, inputs } = fakeWindow();
  const executor = new DesktopBrowserExecutor({
    directory: () => directory,
    socketDirectory: async () => directory,
    openWindow: async () => window,
  });
  try {
    const opened = await executor.command("browser.native.open", { sessionId: "s1", url: "https://example.test/" });
    assert.equal(opened.tab.observable, true);
    assert.equal(opened.tab.engine, "chromium");
    const tabs = await executor.command("browser.tabs.get", { sessionId: "s1" });
    assert.equal(tabs.tabs.length, 1);
    assert.equal(tabs.tabs[0]?.id, opened.tab.id);

    const prepared = await executor.command("browser.observe.prepare", { sessionId: "s1", tabId: opened.tab.id });
    const descriptor = JSON.parse(await readFile(join(directory, "browser", prepared.observationId + ".json"), "utf8")) as Record<string, unknown>;
    assert.equal(descriptor.version, 2);
    assert.equal(descriptor.observationId, prepared.observationId);
    assert.match(String(descriptor.token), /^[a-f0-9]{64}$/u);
    assert.ok(Number(descriptor.expiresAt) > Date.now());

    const socket = connect(String(descriptor.endpoint));
    const stream = reader(socket);
    await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    socket.write(String(descriptor.token) + "\n");
    const state = await stream.waitFor(event => event.kind === "state");
    assert.equal(state.observationId, prepared.observationId);
    assert.equal(state.control, "agent");

    socket.write(JSON.stringify({ kind: "visibility", visible: true, capture: true }) + "\n");
    socket.write(JSON.stringify({ kind: "take", generation: prepared.generation }) + "\n");
    const human = await stream.waitFor(event => event.kind === "state" && event.control === "human");
    assert.equal(human.control, "human");
    socket.write(JSON.stringify({ kind: "navigate", url: "https://example.test/next", generation: prepared.generation }) + "\n");
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(calls.includes("load:https://example.test/next"));

    const frame = await stream.waitFor(event => event.kind === "frame");
    assert.equal(frame.sequence, 1);
    assert.equal(frame.width, 800);
    socket.write(JSON.stringify({ kind: "ack", sequence: 1, generation: prepared.generation }) + "\n");
    const next = await stream.waitFor(event => event.kind === "frame" && Number(event.sequence) > 1);
    assert.ok(Number(next.sequence) > 1);

    socket.write(JSON.stringify({ kind: "click", sequence: 2, x: 10, y: 20, button: "left", generation: prepared.generation }) + "\n");
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(inputs.some(event => event.type === "mouseDown" && event.x === 10));

    socket.destroy();
    const closed = await executor.command("browser.native.close", { sessionId: "s1", tabId: opened.tab.id, generation: opened.tab.generation });
    assert.equal(closed.closed, true);
    assert.equal((await executor.command("browser.tabs.get", { sessionId: "s1" })).tabs.length, 0);
    await new Promise(resolve => setTimeout(resolve, 80));
    await assert.rejects(() => readFile(join(directory, "browser", prepared.observationId + ".json"), "utf8"));
  } finally {
    executor.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("control inputs are rejected without an explicit human take", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tarness-browser-executor-"));
  const { window, calls } = fakeWindow();
  const executor = new DesktopBrowserExecutor({
    directory: () => directory,
    socketDirectory: async () => directory,
    openWindow: async () => window,
  });
  try {
    const opened = await executor.command("browser.native.open", { sessionId: "s2", url: "https://example.test/" });
    const prepared = await executor.command("browser.observe.prepare", { sessionId: "s2", tabId: opened.tab.id });
    const descriptor = JSON.parse(await readFile(join(directory, "browser", prepared.observationId + ".json"), "utf8")) as Record<string, unknown>;
    const socket = connect(String(descriptor.endpoint));
    const stream = reader(socket);
    await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    socket.write(String(descriptor.token) + "\n");
    await stream.waitFor(event => event.kind === "state");
    socket.write(JSON.stringify({ kind: "navigate", url: "https://evil.test/", generation: prepared.generation }) + "\n");
    const error = await stream.waitFor(event => event.kind === "error");
    assert.match(String(error.message), /human control/iu);
    assert.equal(calls.some(call => call.startsWith("load:https://evil.test/")), false);
    socket.destroy();
  } finally {
    executor.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});