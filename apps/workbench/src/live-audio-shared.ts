export const LIVE_AUDIO_CHANNELS = {
  attach: "tarness:desktop:live-audio-attach",
  chunk: "tarness:desktop:live-audio-chunk",
  detach: "tarness:desktop:live-audio-detach",
} as const;
export interface LiveAudioResult { ok: boolean; message?: string }
export interface LiveAudioAttach { audioId: string; sessionId: string }
export interface LiveAudioChunk { audioId: string; sequence: number; bytes: ArrayBuffer }
