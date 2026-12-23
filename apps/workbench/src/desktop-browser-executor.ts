/**
 * Desktop executor for the browser.* observation family.
 *
 * The built-in DSH Runtime kernel exposes no browser port, so the Host executes
 * these operations itself against native Desktop browser windows and serves the
 * private observation transport (descriptor file + authenticated socket) that
 * `DesktopBrowserObservation` already consumes. Frames, input and inspection
 * never enter a transcript: they stay on the window-owned socket.
 */
import { randomUUID, createHash } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  BROWSER_FRAME_MAX_BASE64,
  type BrowserObservationEvent,
  type BrowserObservationInput,
  type BrowserObservationOperation,
  type BrowserObservationResultMap,
  type BrowserPageCapabilities,
  type StudioBrowserTab,
} from "@tarness/studio-protocol";

/** Minimal WebContents surface the executor needs; Electron adapters satisfy it. */
export interface DesktopBrowserContents {
  getURL(): string;
  getTitle(): string;
  loadURL(url: string): Promise<void>;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  capturePage(): Promise<{ toJPEG(quality: number): Buffer; getSize(): { width: number; height: number } }>;
  sendInputEvent(event: Record<string, unknown>): void;
  on(event: string, listener: (...args: never[]) => void): void;
}
export interface DesktopBrowserWindow {
  readonly contents: DesktopBrowserContents;
  close(): void;
  onClose(listener: () => void): void;
}
export interface DesktopBrowserExecutorOptions {
  /** Directory holding `browser/<observationId>.json` descriptors (Runtime-owned layout). */
  directory(): string;
  socketDirectory(): Promise<string>;
  openWindow(sessionId: string, url: string): Promise<DesktopBrowserWindow>;
  log?: (level: "info" | "warn", code: string, detail: string) => void;
}

const PAGE_CAPABILITIES: BrowserPageCapabilities = {
  observe: true, control: true, nativeViewer: true, history: true,
  console: false, network: false, downloads: false, webmcp: false, pdf: false,
  cdp: false, tracing: false, zoom: false, find: false, pick: false, devtools: false, settings: false,
  reasons: {
    console: "Desktop native window executor does not capture console yet",
    network: "Desktop native window executor does not capture network yet",
    downloads: "Desktop native window executor does not capture downloads yet",
  },
};

interface NativeTab {
  tabId: string;
  sessionId: string;
  generation: string;
  window: DesktopBrowserWindow;
  busy: boolean;
}

interface Observation {
  id: string;
  tabId: string;
  sessionId: string;
  generation: string;
  token: string;
  server: Server;
  socket?: Socket;
  sequence: number;
  inFlight: number;
  visible: boolean;
  capture: boolean;
  control: "agent" | "human";
  expiresAt: number;
  refresh: NodeJS.Timeout;
  pump: NodeJS.Timeout;
  closed: boolean;
}

/**
 * Executes browser.managed.prepare / tabs.get / observe.prepare / native.open /
 * native.close on the Desktop and serves observation sockets for native tabs.
 */
export class DesktopBrowserExecutor {
  readonly #tabs = new Map<string, NativeTab>();
  readonly #observations = new Map<string, Observation>();
  constructor(private readonly options: DesktopBrowserExecutorOptions) {}

  async command<K extends BrowserObservationOperation["kind"]>(
    kind: K,
    input: Omit<Extract<BrowserObservationOperation, { kind: K }>, "kind">,
  ): Promise<BrowserObservationResultMap[K]> {
    switch (kind) {
      case "browser.managed.prepare": {
        const request = input as unknown as Extract<BrowserObservationOperation, { kind: "browser.managed.prepare" }>;
        return { sessionId: request.sessionId, descriptorId: `desktop-managed-${request.sessionId}` } as BrowserObservationResultMap[K];
      }
      case "browser.tabs.get": {
        const request = input as unknown as Extract<BrowserObservationOperation, { kind: "browser.tabs.get" }>;
        return { tabs: [...this.#tabs.values()].filter(tab => tab.sessionId === request.sessionId).map(tab => this.#tabView(tab)) } as BrowserObservationResultMap[K];
      }
      case "browser.native.open": {
        const request = input as unknown as Extract<BrowserObservationOperation, { kind: "browser.native.open" }>;
        const window = await this.options.openWindow(request.sessionId, request.url);
        const tab: NativeTab = { tabId: randomUUID(), sessionId: request.sessionId, generation: randomUUID(), window, busy: true };
        this.#tabs.set(tab.tabId, tab);
        window.onClose(() => { this.#tabs.delete(tab.tabId); this.#closeObservationsFor(tab.tabId); });
        window.contents.on("did-start-loading", () => { tab.busy = true; });
        window.contents.on("did-stop-loading", () => { tab.busy = false; });
        return { tab: this.#tabView(tab) } as BrowserObservationResultMap[K];
      }
      case "browser.native.close": {
        const request = input as unknown as Extract<BrowserObservationOperation, { kind: "browser.native.close" }>;
        const tab = this.#tabs.get(request.tabId);
        if (!tab || tab.generation !== request.generation) return { closed: false } as BrowserObservationResultMap[K];
        this.#tabs.delete(tab.tabId);
        this.#closeObservationsFor(tab.tabId);
        tab.window.close();
        return { closed: true } as BrowserObservationResultMap[K];
      }
      case "browser.observe.prepare": {
        const request = input as unknown as Extract<BrowserObservationOperation, { kind: "browser.observe.prepare" }>;
        const tab = this.#tabs.get(request.tabId);
        if (!tab || tab.sessionId !== request.sessionId) throw new Error("Browser tab is not owned by this session");
        const observation = await this.#serve(tab);
        return {
          observationId: observation.id,
          sessionId: tab.sessionId,
          tabId: tab.tabId,
          generation: observation.generation,
          expiresAt: observation.expiresAt,
        } as BrowserObservationResultMap[K];
      }
    }
  }

  dispose(): void {
    for (const observation of [...this.#observations.values()]) this.#stopObservation(observation);
    for (const tab of [...this.#tabs.values()]) tab.window.close();
    this.#tabs.clear();
  }

  #tabView(tab: NativeTab): StudioBrowserTab {
    const url = tab.window.contents.getURL();
    return {
      id: tab.tabId,
      targetId: tab.tabId,
      ownerSessionId: tab.sessionId,
      sessionId: tab.sessionId,
      generation: tab.generation,
      ownership: "owned",
      engine: "chromium",
      transport: "frames",
      capabilities: PAGE_CAPABILITIES,
      name: tab.window.contents.getTitle() || url,
      title: tab.window.contents.getTitle(),
      url,
      kind: "native",
      busy: tab.busy,
      frozen: false,
      observable: true,
    };
  }

  #closeObservationsFor(tabId: string): void {
    for (const observation of [...this.#observations.values()]) {
      if (observation.tabId === tabId) this.#stopObservation(observation);
    }
  }

  async #endpoint(id: string): Promise<string> {
    return process.platform === "win32"
      ? "\\\\.\\pipe\\tarness-browser-" + id
      : join(await this.options.socketDirectory(), "b-" + createHash("sha256").update(id).digest("hex").slice(0, 16) + ".sock");
  }

  async #writeDescriptor(observation: Observation): Promise<void> {
    const dir = join(this.options.directory(), "browser");
    await mkdir(dir, { recursive: true });
    const descriptor = {
      version: 2,
      observationId: observation.id,
      sessionId: observation.sessionId,
      tabId: observation.tabId,
      generation: observation.generation,
      endpoint: await this.#endpoint(observation.id),
      token: observation.token,
      expiresAt: observation.expiresAt,
    };
    await writeFile(join(dir, observation.id + ".json"), JSON.stringify(descriptor), "utf8");
  }

  async #serve(tab: NativeTab): Promise<Observation> {
    const id = randomUUID();
    const endpoint = await this.#endpoint(id);
    const observation: Observation = {
      id,
      tabId: tab.tabId,
      sessionId: tab.sessionId,
      generation: randomUUID(),
      token: createHash("sha256").update(randomUUID()).digest("hex"),
      server: createServer(),
      sequence: 0,
      inFlight: 0,
      visible: false,
      capture: false,
      control: "agent",
      expiresAt: Date.now() + 60_000,
      refresh: setInterval(() => {
        observation.expiresAt = Date.now() + 60_000;
        void this.#writeDescriptor(observation).catch(() => undefined);
      }, 20_000),
      pump: setInterval(() => { void this.#frame(observation, tab); }, 250),
      closed: false,
    };
    observation.server.on("connection", socket => this.#connection(observation, tab, socket));
    observation.server.on("error", error => {
      this.options.log?.("warn", "browser.observation.server", `${id} ${error instanceof Error ? error.message : String(error)}`);
    });
    await new Promise<void>((resolve, reject) => {
      observation.server.once("error", reject);
      observation.server.listen(endpoint, () => resolve());
    });
    await this.#writeDescriptor(observation);
    this.#observations.set(id, observation);
    return observation;
  }

  #connection(observation: Observation, tab: NativeTab, socket: Socket): void {
    let authenticated = false;
    let pending = "";
    const send = (event: BrowserObservationEvent) => {
      if (!socket.destroyed) socket.write(JSON.stringify(event) + "\n");
    };
    const state = () => send({
      kind: "state",
      observationId: observation.id,
      tabId: tab.tabId,
      generation: observation.generation,
      title: tab.window.contents.getTitle(),
      url: tab.window.contents.getURL(),
      frozen: false,
      busy: tab.busy,
      control: observation.control,
      viewerVisible: observation.visible,
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      if (observation.socket === socket) observation.socket = undefined;
    });
    socket.on("data", chunk => {
      pending += chunk.toString("utf8");
      if (pending.length > 4 * 1024 * 1024) { socket.destroy(); return; }
      for (let index = pending.indexOf("\n"); index >= 0; index = pending.indexOf("\n")) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        if (!authenticated) {
          if (line !== observation.token) { socket.destroy(); return; }
          authenticated = true;
          observation.socket = socket;
          socket.write("OK\n");
          state();
          continue;
        }
        let input: BrowserObservationInput;
        try { input = JSON.parse(line) as BrowserObservationInput; } catch { socket.destroy(); return; }
        this.#input(observation, tab, input, send, state);
      }
    });
  }

  #input(
    observation: Observation,
    tab: NativeTab,
    input: BrowserObservationInput,
    send: (event: BrowserObservationEvent) => void,
    state: () => void,
  ): void {
    const contents = tab.window.contents;
    switch (input.kind) {
      case "ping": return;
      case "take": observation.control = "human"; state(); return;
      case "release": observation.control = "agent"; state(); return;
      case "visibility":
        observation.visible = input.visible;
        observation.capture = input.visible && input.capture !== false;
        if (!observation.capture) observation.inFlight = 0;
        state();
        return;
      case "ack":
        if (observation.inFlight === input.sequence) observation.inFlight = 0;
        return;
      case "inspect":
        send({
          kind: "inspection",
          observationId: observation.id,
          tabId: tab.tabId,
          generation: observation.generation,
          inspection: input.view === "console"
            ? { view: "console", rows: [], reason: "Desktop native window executor does not capture console yet" }
            : input.view === "network"
              ? { view: "network", rows: [], reason: "Desktop native window executor does not capture network yet" }
              : { view: "downloads", rows: [], reason: "Desktop native window executor does not capture downloads yet" },
        });
        return;
      default: break;
    }
    if (observation.control !== "human") {
      send({ kind: "error", observationId: observation.id, message: "Explicit human control is required" });
      return;
    }
    if ("generation" in input && input.generation !== undefined && input.generation !== observation.generation) {
      send({ kind: "error", observationId: observation.id, message: "Browser observation generation changed" });
      return;
    }
    switch (input.kind) {
      case "navigate": void contents.loadURL(input.url).catch(() => undefined); state(); return;
      case "back": contents.goBack(); return;
      case "forward": contents.goForward(); return;
      case "reload": contents.reload(); return;
      case "stop": contents.stop(); return;
      case "viewer": return;
      case "click":
        contents.sendInputEvent({ type: "mouseDown", x: input.x, y: input.y, button: input.button, clickCount: 1 });
        contents.sendInputEvent({ type: "mouseUp", x: input.x, y: input.y, button: input.button, clickCount: 1 });
        return;
      case "wheel":
        contents.sendInputEvent({ type: "mouseWheel", x: input.x, y: input.y, deltaX: input.deltaX, deltaY: input.deltaY });
        return;
      case "key":
        contents.sendInputEvent({ type: "keyDown", keyCode: input.code });
        contents.sendInputEvent({ type: "keyUp", keyCode: input.code });
        return;
      case "text":
        contents.sendInputEvent({ type: "char", keyCode: input.text });
        return;
    }
  }

  async #frame(observation: Observation, tab: NativeTab): Promise<void> {
    if (observation.closed || observation.inFlight || !observation.visible || !observation.capture) return;
    const socket = observation.socket;
    if (!socket || socket.destroyed) return;
    try {
      const image = await tab.window.contents.capturePage();
      const data = image.toJPEG(60).toString("base64");
      if (data.length > BROWSER_FRAME_MAX_BASE64) return;
      const size = image.getSize();
      observation.sequence += 1;
      observation.inFlight = observation.sequence;
      socket.write(JSON.stringify({
        kind: "frame",
        observationId: observation.id,
        tabId: tab.tabId,
        generation: observation.generation,
        sequence: observation.sequence,
        data,
        width: size.width,
        height: size.height,
        cssWidth: size.width,
        cssHeight: size.height,
        timestamp: Date.now(),
      } satisfies BrowserObservationEvent) + "\n");
    } catch {
      // A hidden or destroyed page simply skips this tick.
    }
  }

  #stopObservation(observation: Observation): void {
    if (observation.closed) return;
    observation.closed = true;
    clearInterval(observation.refresh);
    clearInterval(observation.pump);
    observation.socket?.destroy();
    observation.server.close();
    this.#observations.delete(observation.id);
    void rm(join(this.options.directory(), "browser", observation.id + ".json"), { force: true }).catch(() => undefined);
  }
}