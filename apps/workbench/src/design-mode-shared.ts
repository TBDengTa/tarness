/**
 * Desktop design-mode IPC contract shared by Main, preload and the renderer.
 *
 * Design mode picks on an existing conversation-browser page; it never opens
 * its own URL/view. Capture HTML/CSS stay in the main process.
 */
export const DESIGN_MODE_CHANNELS = Object.freeze({
  pick: "omp-design-mode:pick",
  cancel: "omp-design-mode:cancel",
});

export interface DesignModePickInput {
  readonly sessionId: string;
  readonly pageId: string;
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
  readonly screenshot?: DesignModeScreenshot;
}

export interface DesignModeApi {
  pick(input: DesignModePickInput): Promise<DesignModePickResult>;
  cancel(input: DesignModePickInput): Promise<void>;
}
