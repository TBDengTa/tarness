/**
 * 无限画布的桌面 IPC 契约（Main 与 preload 共用，渲染层可见；不得 import electron）。
 *
 * 只有两个固定通道：读取状态、打开画布。载荷在 Main 侧逐字段校验，
 * 渲染层不传路径、端口或命令行。
 */

/** 画布窗口可用的固定通道。 */
export const CANVAS_IPC_CHANNELS = Object.freeze({
  status: "tarness:canvas:status",
  open: "tarness:canvas:open",
});

/** 打开方式，与上游 `?mode=` 取值一致。 */
export type CanvasWindowOpenMode = "new" | "recent" | "choose";

/** 渲染层可见的画布状态：不含端口、PID、数据目录。 */
export interface CanvasWindowStatus {
  readonly state: "stopped" | "starting" | "running" | "failed";
  /** 服务就绪后才有值，仅用于判断可用性，不作为渲染层导航目标。 */
  readonly ready: boolean;
  readonly error?: string;
}

/** 只接受三种已知打开方式，其余一律忽略。 */
export function parseCanvasWindowOpenMode(value: unknown): CanvasWindowOpenMode | undefined {
  if (value === "new" || value === "recent" || value === "choose") return value;
  return undefined;
}

/** preload 暴露给渲染层的画布接口（`window.ompStudioCanvas`）。 */
export interface CanvasBridgeApi {
  status(): Promise<CanvasWindowStatus | undefined>;
  open(mode?: CanvasWindowOpenMode): Promise<CanvasWindowStatus | undefined>;
}
