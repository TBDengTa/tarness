import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BrowserWindow, WebContentsView, type BrowserWindow as BrowserWindowType, type IpcMain, type WebContents } from "electron";
import { buildDesignPick, captureRectPixels, DESIGN_PICKER_SCRIPT, designScreenshotName } from "./design-mode-core.js";
import type { DesignModeBounds, DesignModeOpenInput, DesignModePickResult } from "./design-mode-shared.js";
import { DESIGN_MODE_CHANNELS } from "./design-mode-shared.js";

interface LiveDesignSession {
  readonly id: string;
  readonly view: WebContentsView;
  readonly window: BrowserWindowType;
  readonly detachWindow: () => void;
}

/** Owns the embedded WebContentsView used by design mode (one session per owner window). */
export class DesktopDesignMode {
  readonly #directory: () => string;
  #session: LiveDesignSession | undefined;

  constructor(options: { readonly directory: () => string }) {
    this.#directory = options.directory;
  }

  async open(owner: WebContents, input: DesignModeOpenInput): Promise<{ readonly sessionId: string }> {
    const url = new URL(input.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Design mode only opens http(s) pages");
    const window = BrowserWindow.fromWebContents(owner);
    if (!window) throw new Error("Design mode requires a desktop window");
    this.dispose();
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
    });
    const id = randomUUID();
    const onClosed = () => { if (this.#session?.id === id) this.#session = undefined; };
    window.once("closed", onClosed);
    const session: LiveDesignSession = {
      id, view, window,
      detachWindow: () => { window.removeListener("closed", onClosed); },
    };
    this.#session = session;
    view.setBounds(this.#bounds(input.bounds, window));
    window.contentView.addChildView(view);
    try {
      await view.webContents.loadURL(url.toString());
    } catch (error) {
      this.#dispose(session);
      throw error;
    }
    if (this.#session?.id !== id) {
      this.#dispose(session);
      throw new Error("Design mode view was closed while loading");
    }
    return { sessionId: id };
  }

  setBounds(sessionId: string, bounds: DesignModeBounds): void {
    const session = this.#require(sessionId);
    session.view.setBounds(this.#bounds(bounds, session.window));
  }

  async pick(sessionId: string): Promise<DesignModePickResult> {
    const session = this.#require(sessionId);
    const raw = await session.view.webContents.executeJavaScript(DESIGN_PICKER_SCRIPT, true) as unknown;
    if (raw === null || raw === undefined) return { cancelled: true };
    const record = typeof raw === "object" ? raw as Record<string, unknown> : {};
    const rect = typeof record.capture === "object" && record.capture !== null
      ? (record.capture as Record<string, unknown>).rect
      : undefined;
    const clip = captureRectPixels(typeof rect === "object" && rect !== null ? rect as Record<string, unknown> : {});
    let image;
    try {
      image = await session.view.webContents.capturePage(clip);
    } catch {
      image = await session.view.webContents.capturePage();
    }
    if (image.isEmpty()) throw new Error("Design mode screenshot is empty");
    const size = image.getSize();
    const name = designScreenshotName(new Date(), randomUUID());
    const directory = this.#directory();
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, name), image.toPNG());
    const built = buildDesignPick(raw, { name, width: size.width, height: size.height });
    return {
      cancelled: false,
      prompt: built.prompt,
      capture: built.capture,
      screenshot: { name, width: size.width, height: size.height, dataUrl: image.toDataURL() },
    };
  }

  close(sessionId: string): void {
    if (this.#session?.id === sessionId) this.dispose();
  }

  dispose(): void {
    if (this.#session) this.#dispose(this.#session);
  }

  #require(sessionId: string): LiveDesignSession {
    if (!this.#session || this.#session.id !== sessionId) throw new Error("Design mode view is not open");
    if (this.#session.view.webContents.isDestroyed()) {
      this.dispose();
      throw new Error("Design mode view is no longer available");
    }
    return this.#session;
  }

  #bounds(bounds: DesignModeBounds, window: BrowserWindowType): { x: number; y: number; width: number; height: number } {
    const content = window.getContentBounds();
    const round = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback);
    const x = Math.max(0, Math.min(content.width, round(bounds.x, 0)));
    const y = Math.max(0, Math.min(content.height, round(bounds.y, 0)));
    const width = Math.max(1, Math.min(content.width - x, round(bounds.width, 1)));
    const height = Math.max(1, Math.min(content.height - y, round(bounds.height, 1)));
    return { x, y, width, height };
  }

  #dispose(session: LiveDesignSession): void {
    if (this.#session?.id === session.id) this.#session = undefined;
    session.detachWindow();
    try { session.window.contentView.removeChildView(session.view); } catch { /* window may be closing */ }
    try { if (!session.view.webContents.isDestroyed()) session.view.webContents.close(); } catch { /* already gone */ }
  }
}

export function registerDesignModeIpc(options: {
  readonly ipcMain: Pick<IpcMain, "handle" | "removeHandler">;
  readonly isTrustedSender: (sender: WebContents) => boolean;
  readonly service: DesktopDesignMode;
}): { dispose(): void } {
  const trusted = (sender: WebContents): void => {
    if (sender.isDestroyed() || !options.isTrustedSender(sender)) throw new Error("Design mode is available to the local desktop only");
  };
  const validBounds = (value: unknown): DesignModeBounds => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid design-mode bounds");
    const record = value as Record<string, unknown>;
    const numbers = ["x", "y", "width", "height"].map(key => record[key]);
    if (numbers.some(raw => typeof raw !== "number" || !Number.isFinite(raw))) throw new Error("Invalid design-mode bounds");
    const [x, y, width, height] = numbers as number[];
    if (x! < 0 || y! < 0 || width! <= 0 || height! <= 0) throw new Error("Invalid design-mode bounds");
    return { x: x!, y: y!, width: width!, height: height! };
  };
  options.ipcMain.handle(DESIGN_MODE_CHANNELS.open, async (event, payload: unknown) => {
    trusted(event.sender);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new Error("Invalid design-mode request");
    const record = payload as Record<string, unknown>;
    if (typeof record.url !== "string" || record.url.length === 0 || record.url.length > 2048) throw new Error("Invalid design-mode URL");
    return options.service.open(event.sender, { url: record.url, bounds: validBounds(record.bounds) });
  });
  options.ipcMain.handle(DESIGN_MODE_CHANNELS.bounds, (event, payload: unknown) => {
    trusted(event.sender);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new Error("Invalid design-mode request");
    const record = payload as Record<string, unknown>;
    if (typeof record.sessionId !== "string") throw new Error("Invalid design-mode session");
    options.service.setBounds(record.sessionId, validBounds(record.bounds));
  });
  options.ipcMain.handle(DESIGN_MODE_CHANNELS.pick, (event, payload: unknown) => {
    trusted(event.sender);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new Error("Invalid design-mode request");
    const record = payload as Record<string, unknown>;
    if (typeof record.sessionId !== "string") throw new Error("Invalid design-mode session");
    return options.service.pick(record.sessionId);
  });
  options.ipcMain.handle(DESIGN_MODE_CHANNELS.close, (event, payload: unknown) => {
    trusted(event.sender);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new Error("Invalid design-mode request");
    const record = payload as Record<string, unknown>;
    if (typeof record.sessionId !== "string") throw new Error("Invalid design-mode session");
    options.service.close(record.sessionId);
  });
  return {
    dispose() {
      options.service.dispose();
      for (const channel of Object.values(DESIGN_MODE_CHANNELS)) options.ipcMain.removeHandler(channel);
    },
  };
}
