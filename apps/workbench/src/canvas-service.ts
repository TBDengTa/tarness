/**
 * 无限画布的桌面宿主（Electron Main）。
 *
 * 只交付 PC 形态：画布服务由 `@tarness/canvas` 作为子进程拉起，页面只在独立的
 * Electron 窗口里呈现——既不构建 Web 版，也不对外暴露站点；服务固定监听
 * 127.0.0.1，窗口关闭即释放。
 *
 * 窗口安全策略与上游桌面端一致：禁止离开本地源、外部链接交给系统浏览器、
 * 权限只授予剪贴板与全屏，且必须来自本地主框架。
 */

import { BrowserWindow, dialog, shell } from "electron";
import { join } from "node:path";

import { CanvasRuntime, canvasPageUrl, registerCanvasMcpServer, type CanvasOpenMode } from "@tarness/canvas";

import {
  CANVAS_IPC_CHANNELS,
  parseCanvasWindowOpenMode,
  type CanvasWindowStatus,
} from "./canvas-service-shared.js";

export interface CanvasDesktopServiceOptions {
  /** 画布数据目录（画布工程、素材、插件选择）。 */
  readonly dataDir: string;
  /** 用户主目录，用于登记 Agent 侧 MCP 配置。 */
  readonly home: string;
  readonly log?: (line: string) => void;
  /** 覆盖服务进程可执行文件；默认当前 Electron 二进制（`ELECTRON_RUN_AS_NODE`）。 */
  readonly execPath?: string;
  readonly language?: () => string;
}

const isZh = (locale: string | undefined): boolean => (locale ?? "").toLowerCase().startsWith("zh");

export class CanvasDesktopService {
  readonly #runtime: CanvasRuntime;
  readonly #options: CanvasDesktopServiceOptions;
  #window: BrowserWindow | undefined;
  #mcpRegistered = false;

  constructor(options: CanvasDesktopServiceOptions) {
    this.#options = options;
    this.#runtime = new CanvasRuntime({
      dataDir: options.dataDir,
      execPath: options.execPath,
      log: (line) => {
        options.log?.(`[canvas] ${line}`);
      },
    });
  }

  status(): CanvasWindowStatus {
    const snapshot = this.#runtime.status();
    return {
      state: snapshot.state,
      ready: snapshot.state === "running",
      ...(snapshot.error === undefined ? {} : { error: snapshot.error }),
    };
  }

  /** 提前把服务拉起，供菜单/托盘在没有窗口时也能秒开。失败不抛出，状态里可见。 */
  async warm(): Promise<void> {
    try {
      await this.#ensureStarted();
    } catch (error) {
      this.#options.log?.(`[canvas] 启动失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async #ensureStarted(): Promise<string> {
    const url = await this.#runtime.start();
    if (!this.#mcpRegistered) {
      try {
        const file = await registerCanvasMcpServer({ home: this.#options.home, url });
        this.#mcpRegistered = true;
        this.#options.log?.(`[canvas] 已登记 MCP 端点：${file}`);
      } catch (error) {
        this.#options.log?.(`[canvas] MCP 登记失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return url;
  }

  /** 打开（或聚焦）画布窗口；`mode` 决定是新建画布还是接续最近一次。 */
  async open(mode: CanvasOpenMode = "new"): Promise<void> {
    if (this.#window !== undefined && !this.#window.isDestroyed()) {
      this.#window.show();
      this.#window.focus();
      return;
    }
    let url: string;
    try {
      url = await this.#ensureStarted();
    } catch (error) {
      const zh = isZh(this.#options.language?.());
      dialog.showErrorBox(
        zh ? "无法启动无限画布" : "Cannot start Infinite Canvas",
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    this.#window = this.#createWindow(canvasPageUrl(url, mode));
  }

  #createWindow(pageUrl: string): BrowserWindow {
    const zh = isZh(this.#options.language?.());
    const origin = new URL(pageUrl).origin;
    const window = new BrowserWindow({
      title: zh ? "无限画布 · Tarness" : "Infinite Canvas · Tarness",
      width: 1280,
      height: 840,
      show: false,
      backgroundColor: "#101014",
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const contents = window.webContents;
    const local = (target: string): boolean => URL.canParse(target) && new URL(target).origin === origin;
    contents.on("will-navigate", (details) => {
      if (details.isMainFrame && !local(details.url)) details.preventDefault();
    });
    contents.on("will-redirect", (details) => {
      if (details.isMainFrame && !local(details.url)) details.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (URL.canParse(url) && ["https:", "http:"].includes(new URL(url).protocol) && !local(url)) {
        void shell.openExternal(url).catch(() => undefined);
      }
      return { action: "deny" };
    });
    contents.session.setPermissionRequestHandler((sender, permission, callback, details) => {
      const allowed = sender === contents
        && details.isMainFrame
        && local(details.requestingUrl)
        && ["clipboard-read", "clipboard-sanitized-write", "fullscreen"].includes(permission);
      callback(allowed);
    });
    contents.on("will-prevent-unload", (event) => {
      const choice = dialog.showMessageBoxSync(window, {
        type: "warning",
        message: zh ? "画布还有修改尚未保存。" : "The canvas has unsaved changes.",
        detail: zh ? "可以返回画布等待保存，或放弃未保存的修改。" : "Stay to let it save, or discard the unsaved changes.",
        buttons: zh ? ["返回画布", "放弃修改并离开"] : ["Stay", "Discard and leave"],
        defaultId: 0,
        cancelId: 0,
      });
      // preventDefault 表示忽略页面自身的拦截：只有用户选择「放弃修改」才放行关闭。
      if (choice === 1) event.preventDefault();
    });
    contents.on("render-process-gone", () => {
      this.#options.log?.("[canvas] 画布渲染进程退出，下次打开会重新载入");
    });
    window.once("ready-to-show", () => window.show());
    window.once("closed", () => { this.#window = undefined; });
    void window.loadURL(pageUrl).catch(() => {
      if (window.isDestroyed()) return;
      dialog.showErrorBox(zh ? "无法打开无限画布" : "Cannot open Infinite Canvas", zh ? "画布页面未能加载，请重试。" : "The canvas page failed to load. Try again.");
    });
    return window;
  }

  /** 关窗不杀服务，避免重开时丢画布会话；随应用退出统一释放。 */
  async dispose(): Promise<void> {
    if (this.#window !== undefined && !this.#window.isDestroyed()) {
      this.#window.destroy();
      this.#window = undefined;
    }
    await this.#runtime.stop();
  }
}

export interface CanvasIpcSender {
  isDestroyed(): boolean;
  getURL(): string;
}

export interface CanvasIpcMain {
  handle(channel: string, listener: (event: { sender: CanvasIpcSender }, payload?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

export interface CanvasIpcOptions {
  readonly ipcMain: CanvasIpcMain;
  readonly isTrustedSender: (sender: CanvasIpcSender) => boolean;
  readonly service: CanvasDesktopService;
}

export interface CanvasIpcHandle {
  dispose(): void;
}

/** 固定通道 + 载荷校验；未受信任的来源（含远程/浮窗外的页面）直接忽略。 */
export function registerCanvasIpc(options: CanvasIpcOptions): CanvasIpcHandle {
  const { ipcMain } = options;
  ipcMain.removeHandler(CANVAS_IPC_CHANNELS.status);
  ipcMain.removeHandler(CANVAS_IPC_CHANNELS.open);
  ipcMain.handle(CANVAS_IPC_CHANNELS.status, (event) => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) return undefined;
    return options.service.status();
  });
  ipcMain.handle(CANVAS_IPC_CHANNELS.open, async (event, payload) => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) return undefined;
    const mode = parseCanvasWindowOpenMode(payload) ?? "new";
    await options.service.open(mode);
    return options.service.status();
  });
  return Object.freeze({
    dispose(): void {
      ipcMain.removeHandler(CANVAS_IPC_CHANNELS.status);
      ipcMain.removeHandler(CANVAS_IPC_CHANNELS.open);
    },
  });
}

/** 画布数据目录：跟随应用用户数据目录，跨升级保留画布工程。 */
export function canvasDataDir(userDataPath: string): string {
  return join(userDataPath, "infinite-canvas");
}
