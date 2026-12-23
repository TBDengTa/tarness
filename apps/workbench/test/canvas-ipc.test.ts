import assert from "node:assert/strict";
import { test } from "node:test";

import { registerCanvasIpc, type CanvasIpcSender, type CanvasIpcService } from "../src/canvas-service-ipc.js";
import { CANVAS_INTERNAL_IPC_CHANNELS, CANVAS_IPC_CHANNELS, type CanvasWindowStatus } from "../src/canvas-service-shared.js";

const runningStatus: CanvasWindowStatus = {
  state: "running",
  ready: true,
  attached: true,
  visible: true,
  modelSync: { state: "synced", providerCount: 1, modelCount: 2, skipped: [] },
};

function createSender(id: number, destroyed = false): CanvasIpcSender & { readonly id: number } {
  return {
    id,
    isDestroyed: () => destroyed,
    getURL: () => "file:///renderer/index.html",
  };
}

function createHarness() {
  const handlers = new Map<string, (event: { sender: CanvasIpcSender }, payload?: unknown) => unknown>();
  const calls: Array<[string, ...unknown[]]> = [];
  const ipcMain = {
    handle(channel: string, listener: (event: { sender: CanvasIpcSender }, payload?: unknown) => unknown) {
      handlers.set(channel, listener);
    },
    removeHandler(channel: string) {
      handlers.delete(channel);
    },
  };
  const service: CanvasIpcService = {
    status: () => runningStatus,
    mcpEndpoint: () => ({ running: true, url: "http://127.0.0.1:63864/mcp" }),
    attach: async (_sender, payload) => { calls.push(["attach", payload]); return runningStatus },
    setBounds: async (_sender, surfaceId, bounds) => { calls.push(["setBounds", surfaceId, bounds]) },
    setVisible: async (_sender, surfaceId, visible) => { calls.push(["setVisible", surfaceId, visible]) },
    detach: async (_sender, surfaceId) => { calls.push(["detach", surfaceId]) },
    park: async () => { calls.push(["park"]) },
    navigate: async (_sender, mode, id) => { calls.push(id ? ["navigate", mode, id] : ["navigate", mode]); return runningStatus },
    reload: async () => { calls.push(["reload"]); return runningStatus },
    refreshModels: async () => { calls.push(["refreshModels"]); return runningStatus },
    setTheme: async (_sender, theme) => { calls.push(["setTheme", theme]) },
    ownsSender: sender => sender.id === 77 && !sender.isDestroyed(),
    bootstrapFor: () => ({ theme: { theme: "dark", tokens: { bg: "#121519" } }, workspaceDirectory: "H:\\project" }),
    pickDirectory: async (_sender, request) => { calls.push(["pickDirectory", request]); return { canceled: false, path: "H:\\project\\docs", name: "docs" } },
    pickFiles: async (_sender, request) => { calls.push(["pickFiles", request]); return { canceled: true } },
    workspaceDirectoryFor: () => "H:\\project",
  }
  let trusted = true
  const handle = registerCanvasIpc({
    ipcMain,
    isTrustedSender: sender => trusted && sender.id === 1,
    service,
  })
  const invoke = async (channel: string, sender: CanvasIpcSender, payload?: unknown) => {
    const handler = handlers.get(channel)
    assert.ok(handler, `missing handler for ${channel}`)
    return await handler({ sender }, payload)
  }
  return {
    handlers,
    calls,
    invoke,
    handle,
    setTrusted(value: boolean) { trusted = value },
  }
}

test("registerCanvasIpc rejects untrusted renderer senders on every public channel", async () => {
  const harness = createHarness()
  const untrusted = createSender(2)
  assert.equal(await harness.invoke(CANVAS_IPC_CHANNELS.status, untrusted), undefined)
  assert.equal(await harness.invoke(CANVAS_IPC_CHANNELS.mcpEndpoint, untrusted), undefined)
  assert.equal(await harness.invoke(CANVAS_IPC_CHANNELS.attach, untrusted, { surfaceId: "s1", bounds: { x: 0, y: 0, width: 100, height: 100 } }), undefined)
  await harness.invoke(CANVAS_IPC_CHANNELS.setBounds, untrusted, { surfaceId: "s1", bounds: { x: 0, y: 0, width: 100, height: 100 } })
  await harness.invoke(CANVAS_IPC_CHANNELS.setVisible, untrusted, { surfaceId: "s1", visible: true })
  await harness.invoke(CANVAS_IPC_CHANNELS.detach, untrusted, { surfaceId: "s1" })
  await harness.invoke(CANVAS_IPC_CHANNELS.park, untrusted)
  assert.equal(await harness.invoke(CANVAS_IPC_CHANNELS.navigate, untrusted, "new"), undefined)
  assert.equal(await harness.invoke(CANVAS_IPC_CHANNELS.reload, untrusted), undefined)
  assert.equal(await harness.invoke(CANVAS_IPC_CHANNELS.refreshModels, untrusted), undefined)
  await harness.invoke(CANVAS_IPC_CHANNELS.setTheme, untrusted, { theme: "dark", tokens: {} })
  assert.deepEqual(harness.calls, [])

  const destroyed = createSender(1, true)
  assert.equal(await harness.invoke(CANVAS_IPC_CHANNELS.status, destroyed), undefined)
})

test("public canvas IPC validates payloads before reaching the service", async () => {
  const harness = createHarness()
  const sender = createSender(1)
  assert.deepEqual(await harness.invoke(CANVAS_IPC_CHANNELS.status, sender), runningStatus)
  assert.deepEqual(await harness.invoke(CANVAS_IPC_CHANNELS.mcpEndpoint, sender), { running: true, url: "http://127.0.0.1:63864/mcp" })
  assert.deepEqual(await harness.invoke(CANVAS_IPC_CHANNELS.attach, sender, { bounds: { x: 0, y: 0, width: 0, height: 10 } }), runningStatus)
  assert.equal(harness.calls.some(([name]) => name === "attach"), false)
  await harness.invoke(CANVAS_IPC_CHANNELS.attach, sender, { surfaceId: "s1", bounds: { x: 0, y: 0, width: 0, height: 10 } })
  await harness.invoke(CANVAS_IPC_CHANNELS.attach, sender, { bounds: { x: 0, y: 0, width: 10, height: 10 } })

  assert.deepEqual(await harness.invoke(CANVAS_IPC_CHANNELS.attach, sender, {
    surfaceId: "surface-1",
    bounds: { x: 10.8, y: 50.2, width: 800.4, height: 600.9 },
    mode: "recent",
    theme: { theme: "dark", tokens: { bg: "#121519", bad: "red; color: blue" } },
  }), runningStatus)
  assert.deepEqual(harness.calls.at(-1), ["attach", {
    surfaceId: "surface-1",
    bounds: { x: 10, y: 50, width: 800, height: 600 },
    mode: "recent",
    theme: { theme: "dark", tokens: { bg: "#121519" } },
  }])

  await harness.invoke(CANVAS_IPC_CHANNELS.setBounds, sender, { surfaceId: "surface-1", bounds: { x: -1, y: 0, width: 100, height: 100 } })
  assert.deepEqual(harness.calls.at(-1), ["setBounds", "surface-1", { x: -1, y: 0, width: 100, height: 100 }])
  const afterBounds = harness.calls.length
  await harness.invoke(CANVAS_IPC_CHANNELS.setBounds, sender, { surfaceId: "surface-1", bounds: { x: "bad", y: 0, width: 100, height: 100 } })
  await harness.invoke(CANVAS_IPC_CHANNELS.setBounds, sender, { bounds: { x: 0, y: 0, width: 100, height: 100 } })
  assert.equal(harness.calls.length, afterBounds)

  await harness.invoke(CANVAS_IPC_CHANNELS.setVisible, sender, { surfaceId: "surface-1", visible: false })
  assert.deepEqual(harness.calls.at(-1), ["setVisible", "surface-1", false])
  const afterVisible = harness.calls.length
  await harness.invoke(CANVAS_IPC_CHANNELS.setVisible, sender, { surfaceId: "surface-1", visible: "yes" })
  await harness.invoke(CANVAS_IPC_CHANNELS.setVisible, sender, false)
  assert.equal(harness.calls.length, afterVisible)

  await harness.invoke(CANVAS_IPC_CHANNELS.detach, sender, { surfaceId: "surface-1" })
  assert.deepEqual(harness.calls.at(-1), ["detach", "surface-1"])
  await harness.invoke(CANVAS_IPC_CHANNELS.park, sender)
  assert.deepEqual(harness.calls.at(-1), ["park"])
  const afterDetach = harness.calls.length
  await harness.invoke(CANVAS_IPC_CHANNELS.detach, sender, { surfaceId: "bad id" })
  await harness.invoke(CANVAS_IPC_CHANNELS.detach, sender, {})
  assert.equal(harness.calls.length, afterDetach)

  await harness.invoke(CANVAS_IPC_CHANNELS.navigate, sender, "nonsense")
  assert.deepEqual(harness.calls.at(-1), ["navigate", "new"])
  await harness.invoke(CANVAS_IPC_CHANNELS.navigate, sender, "choose")
  assert.deepEqual(harness.calls.at(-1), ["navigate", "choose"])
  await harness.invoke(CANVAS_IPC_CHANNELS.navigate, sender, { mode: "project:demo-1", surfaceId: "canvas:w2" })
  assert.deepEqual(harness.calls.at(-1), ["navigate", "project:demo-1", "canvas:w2"])
  const count = harness.calls.length
  await harness.invoke(CANVAS_IPC_CHANNELS.navigate, sender, { mode: "project:../outside", surfaceId: "canvas:w2" })
  assert.equal(harness.calls.length, count)

  await harness.invoke(CANVAS_IPC_CHANNELS.setTheme, sender, { theme: "dark", tokens: { bg: "not allowed {" } })
  assert.deepEqual(harness.calls.at(-1), ["setTheme", { theme: "dark", tokens: {} }])
  await harness.invoke(CANVAS_IPC_CHANNELS.setTheme, sender, { theme: "sepia", tokens: {} })
  assert.equal(harness.calls.filter(([name]) => name === "setTheme").length, 1)

  await harness.invoke(CANVAS_IPC_CHANNELS.reload, sender)
  await harness.invoke(CANVAS_IPC_CHANNELS.refreshModels, sender)
  assert.deepEqual(harness.calls.slice(-2).map(([name]) => name), ["reload", "refreshModels"])
})

test("internal canvas IPC only accepts the embedded canvas view", async () => {
  const harness = createHarness()
  const renderer = createSender(1)
  const canvasView = createSender(77)

  assert.deepEqual(await harness.invoke(CANVAS_INTERNAL_IPC_CHANNELS.bootstrap, renderer), {})
  assert.deepEqual(await harness.invoke(CANVAS_INTERNAL_IPC_CHANNELS.pickDirectory, renderer, {}), { canceled: true })
  assert.deepEqual(await harness.invoke(CANVAS_INTERNAL_IPC_CHANNELS.pickFiles, renderer, {}), { canceled: true })
  assert.equal(await harness.invoke(CANVAS_INTERNAL_IPC_CHANNELS.workspaceDirectory, renderer), undefined)
  assert.deepEqual(harness.calls, [])

  assert.deepEqual(await harness.invoke(CANVAS_INTERNAL_IPC_CHANNELS.bootstrap, canvasView), {
    theme: { theme: "dark", tokens: { bg: "#121519" } },
    workspaceDirectory: "H:\\project",
  })
  assert.deepEqual(await harness.invoke(CANVAS_INTERNAL_IPC_CHANNELS.pickDirectory, canvasView, { title: "  选择目录  " }), {
    canceled: false,
    path: "H:\\project\\docs",
    name: "docs",
  })
  assert.deepEqual(harness.calls.at(-1), ["pickDirectory", { title: "选择目录" }])
  assert.deepEqual(await harness.invoke(CANVAS_INTERNAL_IPC_CHANNELS.pickFiles, canvasView, {
    directory: true,
    multiple: 1,
    accept: ".png",
    title: "x".repeat(200),
  }), { canceled: true })
  assert.deepEqual(harness.calls.at(-1), ["pickFiles", { directory: true, accept: ".png", title: "x".repeat(120) }])
  assert.equal(await harness.invoke(CANVAS_INTERNAL_IPC_CHANNELS.workspaceDirectory, canvasView), "H:\\project")
})

test("dispose removes every public and internal handler", () => {
  const harness = createHarness()
  assert.equal(harness.handlers.has(CANVAS_IPC_CHANNELS.status), true)
  assert.equal(harness.handlers.has(CANVAS_IPC_CHANNELS.detach), true)
  assert.equal(harness.handlers.has(CANVAS_INTERNAL_IPC_CHANNELS.pickFiles), true)
  harness.handle.dispose()
  assert.equal(harness.handlers.size, 0)
})
