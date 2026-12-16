/**
 * Desktop design-mode IPC contract shared by Main, preload and the renderer.
 * Contains no Electron imports so it can be typechecked and tested in Node.
 */
import type { ElementCapture } from "@tarness/design-mode";

export const DESIGN_MODE_CHANNELS = Object.freeze({
  open: "omp-design-mode:open",
  bounds: "omp-design-mode:bounds",
  pick: "omp-design-mode:pick",
  close: "omp-design-mode:close",
});

export interface DesignModeBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DesignModeOpenInput {
  readonly url: string;
  readonly bounds: DesignModeBounds;
}

export interface DesignModeScreenshot {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly dataUrl: string;
}

export interface DesignModePickResult {
  readonly cancelled: boolean;
  readonly prompt?: string;
  readonly capture?: ElementCapture;
  readonly screenshot?: DesignModeScreenshot;
}

export interface DesignModeApi {
  open(input: DesignModeOpenInput): Promise<{ readonly sessionId: string }>;
  setBounds(sessionId: string, bounds: DesignModeBounds): Promise<void>;
  pick(sessionId: string): Promise<DesignModePickResult>;
  close(sessionId: string): Promise<void>;
}
