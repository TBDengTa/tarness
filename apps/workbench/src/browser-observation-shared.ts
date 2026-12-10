import type { BrowserObservationEvent, BrowserObservationInput } from "@tarness/studio-protocol";
export const BROWSER_OBSERVATION_CHANNELS = { attach: "tarness:desktop:browser-attach", input: "tarness:desktop:browser-input", detach: "tarness:desktop:browser-detach", event: "tarness:desktop:browser-event" } as const;
export interface BrowserObservationAttach { observationId: string; sessionId: string; tabId: string; generation?: string }
export interface BrowserObservationResult { ok: boolean; message?: string }
export interface BrowserObservationControl { observationId: string; input: BrowserObservationInput }
export type { BrowserObservationEvent };
