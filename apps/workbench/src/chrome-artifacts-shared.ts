import type { ArtifactKind, ArtifactRecord, ArtifactStorageState } from "@tarness/studio-protocol";

export const CHROME_ARTIFACT_CHANNELS = {
  chooseDirectory: "tarness:desktop:artifacts-directory",
  import: "tarness:desktop:artifacts-import",
  export: "tarness:desktop:artifacts-export",
} as const;
export type ArtifactFileResult = { ok: true; cancelled: boolean; artifact?: ArtifactRecord; storage?: ArtifactStorageState } | { ok: false; message: string };
export interface ArtifactImportInput { kind: ArtifactKind; sessionId?: string; workspaceId?: string }
export interface ArtifactDesktopApi {
  chooseArtifactDirectory(): Promise<ArtifactFileResult>;
  importArtifact(input: ArtifactImportInput): Promise<ArtifactFileResult>;
  exportArtifact(input: { artifactId: string }): Promise<ArtifactFileResult>;
}
