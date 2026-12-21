import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { IpcMain, WebContents } from "electron";
import { buildDesignPick, designScreenshotName, type DesignCaptureSource } from "./design-mode-core.js";
import type { DesignModePickInput, DesignModePickResult } from "./design-mode-shared.js";
import { DESIGN_MODE_CHANNELS } from "./design-mode-shared.js";

function aborted(): Error {
  const error = new Error("Design pick cancelled");
  error.name = "AbortError";
  return error;
}

/**
 * Browser-backed design mode. Picks on the existing embedded page owned by the
 * conversation browser, writes the crop to design-captures, validates/generates
 * the prompt, and returns only prompt + preview to the calling window.
 */
export class DesktopDesignMode {
  readonly #directory: () => string;
  readonly #source: DesignCaptureSource;
  readonly #active = new Map<string, AbortController>();

  constructor(options: { readonly directory: () => string; readonly captureSource: DesignCaptureSource }) {
    this.#directory = options.directory;
    this.#source = options.captureSource;
  }

  #key(input: DesignModePickInput): string {
    return input.sessionId + ":" + input.pageId;
  }

  async pick(input: DesignModePickInput): Promise<DesignModePickResult> {
    const key = this.#key(input);
    this.#active.get(key)?.abort();
    const controller = new AbortController();
    this.#active.set(key, controller);
    try {
      const captured = await this.#source.pickDesignCapture(input.sessionId, input.pageId, controller.signal);
      if (controller.signal.aborted) return { cancelled: true };
      const name = designScreenshotName(new Date(), randomUUID());
      const width = captured.image.width;
      const height = captured.image.height;
      const built = buildDesignPick(captured.raw, { name, width, height });
      const directory = this.#directory();
      await mkdir(directory, { recursive: true });
      const bytes = Buffer.from(captured.image.png);
      await writeFile(join(directory, name), bytes);
      return {
        cancelled: false,
        prompt: built.prompt,
        screenshot: {
          name,
          width,
          height,
          dataUrl: "data:image/png;base64," + bytes.toString("base64"),
        },
      };
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) return { cancelled: true };
      throw error;
    } finally {
      if (this.#active.get(key) === controller) this.#active.delete(key);
    }
  }

  cancel(input: DesignModePickInput): void {
    this.#active.get(this.#key(input))?.abort();
  }

  dispose(): void {
    for (const controller of this.#active.values()) controller.abort();
    this.#active.clear();
  }
}

function parsePickInput(value: unknown): DesignModePickInput | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  const pageId = typeof record.pageId === "string" ? record.pageId.trim() : "";
  if (!sessionId || sessionId.length > 200 || /\s/u.test(sessionId)) return undefined;
  if (!pageId || pageId.length > 240 || /\s/u.test(pageId)) return undefined;
  return { sessionId, pageId };
}

export function registerDesignModeIpc(options: {
  readonly ipcMain: Pick<IpcMain, "handle" | "removeHandler">;
  readonly isTrustedSender: (sender: WebContents) => boolean;
  readonly service: DesktopDesignMode;
}): { dispose(): void } {
  const trusted = (sender: WebContents): void => {
    if (sender.isDestroyed() || !options.isTrustedSender(sender)) throw new Error("Design mode is available to the local desktop only");
  };
  options.ipcMain.handle(DESIGN_MODE_CHANNELS.pick, async (event, payload: unknown) => {
    trusted(event.sender);
    const input = parsePickInput(payload);
    if (!input) throw new Error("Invalid design-mode request");
    return await options.service.pick(input);
  });
  options.ipcMain.handle(DESIGN_MODE_CHANNELS.cancel, (event, payload: unknown) => {
    trusted(event.sender);
    const input = parsePickInput(payload);
    if (!input) throw new Error("Invalid design-mode request");
    options.service.cancel(input);
  });
  return {
    dispose() {
      options.service.dispose();
      for (const channel of Object.values(DESIGN_MODE_CHANNELS)) options.ipcMain.removeHandler(channel);
    },
  };
}
