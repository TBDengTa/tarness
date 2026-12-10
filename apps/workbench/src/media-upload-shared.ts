import type { ArtifactRecord } from "@tarness/studio-protocol";
export const MEDIA_UPLOAD_CHANNELS = { begin: "tarness:desktop:media-upload-begin", chunk: "tarness:desktop:media-upload-chunk", finish: "tarness:desktop:media-upload-finish", abort: "tarness:desktop:media-upload-abort" } as const;
export interface MediaUploadInput { kind: "image" | "video" | "audio"; name: string; mimeType: string; workspaceId?: string; sessionId?: string }
export type MediaUploadResult = { ok: true; uploadId?: string; artifact?: ArtifactRecord } | { ok: false; message: string };
