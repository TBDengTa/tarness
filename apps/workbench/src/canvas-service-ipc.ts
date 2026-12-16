/**
 * 画布 IPC 注册（不 import electron，可单测）。
 *
 * 渲染层通道只接受主渲染窗口；内部通道只接受当前画布 WebContentsView。
 */

import {
  CANVAS_INTERNAL_IPC_CHANNELS,
  CANVAS_IPC_CHANNELS,
  parseCanvasAttachPayload,
  parseCanvasBounds,
  parseCanvasPickDirectoryRequest,
  parseCanvasPickFilesRequest,
  parseCanvasThemePayload,
  parseCanvasVisibility,
  parseCanvasWindowOpenMode,
  type CanvasAttachPayload,
  type CanvasBootstrap,
  type CanvasBounds,
  type CanvasPickDirectoryRequest,
  type CanvasPickDirectoryResult,
  type CanvasPickFilesRequest,
  type CanvasPickFilesResult,
  type CanvasThemePayload,
  type CanvasWindowOpenMode,
  type CanvasWindowStatus,
} from "./canvas-service-shared.js";

export interface CanvasIpcSender {
  readonly id?: number;
  isDestroyed(): boolean;
  getURL(): string;
}

export interface CanvasIpcMain {
  handle(channel: string, listener: (event: { sender: CanvasIpcSender }, payload?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

export interface CanvasIpcService {
  status(): CanvasWindowStatus;
  attach(sender: CanvasIpcSender, payload: CanvasAttachPayload): Promise<CanvasWindowStatus>;
  setBounds(sender: CanvasIpcSender, bounds: CanvasBounds): Promise<void>;
  setVisible(sender: CanvasIpcSender, visible: boolean): Promise<void>;
  navigate(sender: CanvasIpcSender, mode: CanvasWindowOpenMode): Promise<CanvasWindowStatus>;
  reload(sender: CanvasIpcSender): Promise<CanvasWindowStatus>;
  refreshModels(sender: CanvasIpcSender): Promise<CanvasWindowStatus>;
  setTheme(sender: CanvasIpcSender, theme: CanvasThemePayload): Promise<void>;
  ownsSender(sender: CanvasIpcSender): boolean;
  bootstrapFor(sender: CanvasIpcSender): CanvasBootstrap;
  pickDirectory(sender: CanvasIpcSender, request: CanvasPickDirectoryRequest): Promise<CanvasPickDirectoryResult>;
  pickFiles(sender: CanvasIpcSender, request: CanvasPickFilesRequest): Promise<CanvasPickFilesResult>;
  workspaceDirectoryFor(sender: CanvasIpcSender): string | undefined;
}

export interface CanvasIpcOptions {
  readonly ipcMain: CanvasIpcMain;
  readonly isTrustedSender: (sender: CanvasIpcSender) => boolean;
  readonly service: CanvasIpcService;
}

export interface CanvasIpcHandle {
  dispose(): void;
}

const PUBLIC_CHANNELS = Object.values(CANVAS_IPC_CHANNELS);
const INTERNAL_CHANNELS = [
  CANVAS_INTERNAL_IPC_CHANNELS.bootstrap,
  CANVAS_INTERNAL_IPC_CHANNELS.pickDirectory,
  CANVAS_INTERNAL_IPC_CHANNELS.pickFiles,
  CANVAS_INTERNAL_IPC_CHANNELS.workspaceDirectory,
];

export function registerCanvasIpc(options: CanvasIpcOptions): CanvasIpcHandle {
  const { ipcMain, service } = options;
  for (const channel of [...PUBLIC_CHANNELS, ...INTERNAL_CHANNELS]) ipcMain.removeHandler(channel);

  const trusted = (sender: CanvasIpcSender): boolean =>
    !sender.isDestroyed() && options.isTrustedSender(sender);
  const owns = (sender: CanvasIpcSender): boolean =>
    !sender.isDestroyed() && service.ownsSender(sender);

  ipcMain.handle(CANVAS_IPC_CHANNELS.status, (event) => {
    if (!trusted(event.sender)) return undefined;
    return service.status();
  });

  ipcMain.handle(CANVAS_IPC_CHANNELS.attach, async (event, payload) => {
    if (!trusted(event.sender)) return undefined;
    const parsed = parseCanvasAttachPayload(payload);
    if (parsed === undefined) return service.status();
    return await service.attach(event.sender, parsed);
  });

  ipcMain.handle(CANVAS_IPC_CHANNELS.setBounds, async (event, payload) => {
    if (!trusted(event.sender)) return;
    const bounds = parseCanvasBounds(payload);
    if (bounds === undefined) return;
    await service.setBounds(event.sender, bounds);
  });

  ipcMain.handle(CANVAS_IPC_CHANNELS.setVisible, async (event, payload) => {
    if (!trusted(event.sender)) return;
    const visible = parseCanvasVisibility(payload);
    if (visible === undefined) return;
    await service.setVisible(event.sender, visible);
  });

  ipcMain.handle(CANVAS_IPC_CHANNELS.navigate, async (event, payload) => {
    if (!trusted(event.sender)) return undefined;
    const mode = parseCanvasWindowOpenMode(payload) ?? "new";
    return await service.navigate(event.sender, mode);
  });

  ipcMain.handle(CANVAS_IPC_CHANNELS.reload, async (event) => {
    if (!trusted(event.sender)) return undefined;
    return await service.reload(event.sender);
  });

  ipcMain.handle(CANVAS_IPC_CHANNELS.refreshModels, async (event) => {
    if (!trusted(event.sender)) return undefined;
    return await service.refreshModels(event.sender);
  });

  ipcMain.handle(CANVAS_IPC_CHANNELS.setTheme, async (event, payload) => {
    if (!trusted(event.sender)) return;
    const theme = parseCanvasThemePayload(payload);
    if (theme === undefined) return;
    await service.setTheme(event.sender, theme);
  });

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.bootstrap, (event) => {
    if (!owns(event.sender)) return {};
    return service.bootstrapFor(event.sender);
  });

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.pickDirectory, async (event, payload) => {
    if (!owns(event.sender)) return { canceled: true };
    return await service.pickDirectory(event.sender, parseCanvasPickDirectoryRequest(payload));
  });

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.pickFiles, async (event, payload) => {
    if (!owns(event.sender)) return { canceled: true };
    return await service.pickFiles(event.sender, parseCanvasPickFilesRequest(payload));
  });

  ipcMain.handle(CANVAS_INTERNAL_IPC_CHANNELS.workspaceDirectory, (event) => {
    if (!owns(event.sender)) return undefined;
    return service.workspaceDirectoryFor(event.sender);
  });

  return Object.freeze({
    dispose(): void {
      for (const channel of [...PUBLIC_CHANNELS, ...INTERNAL_CHANNELS]) ipcMain.removeHandler(channel);
    },
  });
}