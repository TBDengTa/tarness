import type { WorkspaceId } from "@tarness/client-contract";

export const MOBILE_ACCESS_CHANNELS = {
  status: "tarness:mobile:status",
  start: "tarness:mobile:start",
  stop: "tarness:mobile:stop",
  pair: "tarness:mobile:pair",
  revoke: "tarness:mobile:revoke",
  exportCertificate: "tarness:mobile:certificate",
} as const;

export interface MobileAccessStatus {
  addresses: string[];
  projects: { id: WorkspaceId; name: string }[];
  active?: { origin: string; workspaceName: string; fingerprint: string; paired: boolean };
}

export interface MobileAccessApi {
  status(): Promise<MobileAccessStatus>;
  start(ip: string, workspaceId: WorkspaceId): Promise<void>;
  stop(): Promise<void>;
  pair(): Promise<{ url: string; qr: string; expiresAt: number }>;
  revoke(): Promise<void>;
  exportCertificate(): Promise<boolean>;
}
