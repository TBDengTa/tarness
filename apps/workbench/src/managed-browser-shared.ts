export const MANAGED_BROWSER_CHANNELS = {
  available: "tarness:managed-browser:available",
  read: "tarness:managed-browser:read",
  execute: "tarness:managed-browser:execute",
  present: "tarness:managed-browser:present",
  inspect: "tarness:managed-browser:inspect",
  openRelayExtensionDirectory: "tarness:managed-browser:open-relay-extension-directory",
  event: "tarness:managed-browser:event",
} as const;

// Download wire fields from OMP's browser/relay/protocol.ts.
export interface RelayDownloadItem {
  id: number;
  url: string;
  finalUrl: string;
  referrer: string;
  filename: string;
  suggestedFilename?: string;
  mime: string;
  totalBytes: number;
  fileSize: number;
  bytesReceived: number;
  state: "in_progress" | "interrupted" | "complete";
  error?: string;
  danger: string;
  startTime: string;
  endTime?: string;
}
