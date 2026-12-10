import type { SystemFileInfo } from "@tarness/client-contract";

export interface FileResourceTarget { targetId: string | null; workspaceId: string; path: string; source?: "system" }
export interface FileResource { id: string; url: string; file: SystemFileInfo }
export interface OfficeComponentState {
  id: "office-preview";
  status: "not-installed" | "ready" | "checking" | "downloading" | "installing" | "unsupported" | "error";
  installedVersion?: string;
  availableVersion?: string;
  downloadBytes?: number;
  receivedBytes?: number;
  message?: string;
}
export interface FileViewerDesktopApi {
  open(input: FileResourceTarget): Promise<FileResource>;
  release(id: string): Promise<void>;
  export(input: FileResourceTarget): Promise<boolean>;
  officeState(check?: boolean): Promise<OfficeComponentState>;
  officeInstall(): Promise<OfficeComponentState>;
  officeCancel(): Promise<void>;
  officeUninstall(): Promise<OfficeComponentState>;
  officePreview(id: string): Promise<{ url: string }>;
  onOfficeState(listener: (state: OfficeComponentState) => void): () => void;
  setDirty(count: number): Promise<void>;
  onCloseRequested(listener: (id: string) => void): () => void;
  finishClose(id: string, allow: boolean): Promise<void>;
}
export const FILE_VIEWER_CHANNELS = {
  open: "tarness:files-open", release: "tarness:files-release", export: "tarness:files-export",
  officeState: "tarness:office-state", officeInstall: "tarness:office-install", officeCancel: "tarness:office-cancel",
  officeUninstall: "tarness:office-uninstall", officePreview: "tarness:office-preview", officeChanged: "tarness:office-changed",
  dirty: "tarness:files-dirty", closeRequested: "tarness:files-close-requested", finishClose: "tarness:files-finish-close",
} as const;
