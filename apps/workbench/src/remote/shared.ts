import type { ClientBootstrap, ClientCommandAccepted, ClientCommandRequest, ClientEvent, ClientQueryRequest, ClientQueryResponse, CommandName, QueryName, WorkspaceListReadModel } from "@tarness/client-contract";

export const REMOTE_CHANNELS = {
  openContext: "tarness:remote:open-context", closeContext: "tarness:remote:close-context",
  installRuntime: "tarness:remote:install-runtime",
  approve: "tarness:remote:approve", retryNetwork: "tarness:remote:retry-network",
  wslDistributions: "tarness:remote:wsl-distributions", ensureWsl: "tarness:remote:ensure-wsl",
  list: "tarness:remote:list", save: "tarness:remote:save", remove: "tarness:remote:remove", connect: "tarness:remote:connect", disconnect: "tarness:remote:disconnect", select: "tarness:remote:select",
  bootstrap: "tarness:remote:bootstrap", query: "tarness:remote:query", command: "tarness:remote:command", directories: "tarness:remote:directories", register: "tarness:remote:register", event: "tarness:remote:event", changed: "tarness:remote:changed",
} as const;
export type RemoteNetworkMode = "remote-first" | "remote-only" | "local-only";
export type RemotePreparationStage = "probe" | "confirmation" | "download" | "upload" | "install" | "verify" | "configure" | "connect";
export type RemoteTargetKind = "ssh" | "wsl";
export interface WslDistribution { name: string; version: 1 | 2; running: boolean; isDefault: boolean; }
export interface WslInventory { available: boolean; distributions: WslDistribution[]; }
export function targetNoun(profile?: { kind?: RemoteTargetKind }): "SSH" | "WSL" { return profile?.kind === "wsl" ? "WSL" : "SSH"; }
export interface RemoteConnectionProfile {
  kind?: RemoteTargetKind; distro?: string;
  id: string; name: string; host: string; user?: string; port?: number;
  /** Detected information retained for display; never a user-supplied requirement. */
  platform?: "linux" | "win32" | "darwin";
  arch?: string; authMode?: "agent" | "password";
  installRoot?: string; networkMode?: RemoteNetworkMode; localProxyUrl?: string;
  installationApproved?: boolean; lastDirectory?: string;
}
export interface RemoteCredentials { password: string; }
export interface RemoteConnectionStatus {
  id: string;
  state: "disconnected" | "connecting" | "awaiting-approval" | "recovering" | "degraded" | "synchronizing" | "connected" | "failed";
  message?: string;
  arch?: string;
  generation?: number;
  attempt?: number;
  maxAttempts?: number;
  retryAt?: number;
  hostRestarted?: boolean;
  operation?: "installing-runtime";
  stage?: RemotePreparationStage;
  platform?: "linux" | "win32" | "darwin";
  installRoot?: string;
  receivedBytes?: number;
  totalBytes?: number;
  networkRoute?: "remote" | "local";
  networkMessage?: string;
  timeTravelSync?: "pending" | "synced" | "unsupported" | "error";
}
export interface RemoteInventory { profiles: RemoteConnectionProfile[]; statuses: RemoteConnectionStatus[]; activeId?: string | null; }
export interface RemoteDirectoryList { path: string; parent: string; directories: { name: string; path: string }[]; }
export interface RemoteApi {
  wslDistributions?(): Promise<WslInventory>;
  ensureWsl?(distro: string): Promise<RemoteConnectionProfile>;
  list(): Promise<RemoteInventory>;
  save(profile: Omit<RemoteConnectionProfile, "id"> & { id?: string }): Promise<RemoteConnectionProfile>;
  remove(id: string): Promise<void>;
  connect(id: string, credentials?: RemoteCredentials): Promise<void>;
  approveDeployment(id: string): Promise<void>;
  retryNetwork(id: string): Promise<void>;
  installRuntime(id: string): Promise<{ installed: boolean }>;
  disconnect(id: string): Promise<void>;
  select(id: string | null): Promise<void>;
  openContext?(id: string, scope: import("@tarness/client-contract").ClientContextScope): Promise<string>;
  closeContext?(id: string, contextId: string): Promise<void>;
  bootstrap(id: string, contextId?: string): Promise<ClientBootstrap>;
  query<T extends QueryName>(id: string, request: ClientQueryRequest<T>, contextId?: string): Promise<ClientQueryResponse<T>>;
  command<T extends CommandName>(id: string, request: ClientCommandRequest<T>, contextId?: string): Promise<ClientCommandAccepted<T>>;
  directories(id: string, path?: string): Promise<RemoteDirectoryList>;
  register(id: string, path: string): Promise<WorkspaceListReadModel>;
  onEvent(listener: (event: { id: string; generation: number; contextId?: string; event: ClientEvent }) => void): () => void;
  onChanged(listener: () => void): () => void;
}
