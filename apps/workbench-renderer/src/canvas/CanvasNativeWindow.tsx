/**
 * 独立画布系统窗口与主窗口占位。
 *
 * 复用 OMP 的 NativeWindowHost（floating-windows）+ WindowFrame；每个独立画布窗口
 * 都是 NativeWindowHost 的一个 surface，各自挂一个 InfiniteCanvasPage（主进程按
 * surfaceId 分别持有 WebContentsView），因此可以同时打开多个画布窗口与项目。
 */
import { useCallback, useState, useSyncExternalStore } from 'react'
import { useConversationWorkspace } from '../conversationWorkspace/Context'
import { CanvasWorkspaceLayer } from './CanvasWorkspaceLayer'
import { NativeWindowHost } from '../dock/NativeFloat'
import { WindowFrame } from '../dock/WindowFrame'
import type { DockRect } from '../dock/types'
import { Icon } from '../icons'
import { useI18n } from '../i18n'
import { canvasWindowState, type CanvasNativeWindowEntry } from '../workbench/canvasWindowState'
import { CanvasTopbar, type CanvasPinMode, type CanvasTopbarProps } from '../workbench/CanvasTopbar'
import { dispatchCanvasCommand, hasCanvasCommandHandler, type CanvasCommandAction } from './canvasCommands'
import InfiniteCanvasPage from './InfiniteCanvasPage'

export type CanvasNativeTopbarProps = Omit<
  CanvasTopbarProps,
  'variant' | 'placement' | 'topmost' | 'canFloat' | 'onPinMode'
> & {
  chatId?: string | undefined
  onPinMode: (mode: CanvasPinMode) => void
}

function defaultNativeRect(slot = 0): DockRect {
  const availWidth = typeof window === 'undefined' ? 1440 : window.screen?.availWidth ?? 1440
  const availHeight = typeof window === 'undefined' ? 900 : window.screen?.availHeight ?? 900
  const width = Math.min(1100, Math.max(640, availWidth - 160))
  const height = Math.min(760, Math.max(480, availHeight - 160))
  const offset = Math.min(slot, 6) * 42
  return {
    x: Math.round((typeof window === 'undefined' ? 0 : window.screenX ?? 0) + 60 + offset),
    y: Math.round((typeof window === 'undefined' ? 0 : window.screenY ?? 0) + 60 + offset),
    width,
    height,
  }
}

export function CanvasParkedPane({ onFocus, onReturn }: { onFocus: () => void; onReturn: () => void }) {
  const { t, resolvedLanguage } = useI18n()
  const zh = resolvedLanguage === 'zh'
  return (
    <div className="canvas-parked-pane" role="status">
      <div className="canvas-parked-card">
        <span className="canvas-parked-icon" aria-hidden="true"><Icon name="external" /></span>
        <strong>{zh ? '画布正在独立窗口中运行' : 'The canvas is running in a separate window'}</strong>
        <p>{zh ? '主窗口不重复显示画布；你可以聚焦独立窗口，或把它收回主窗口继续编辑。' : 'The main window stays free of a duplicate canvas. Focus the separate window, or bring the canvas back here.'}</p>
        <div className="canvas-parked-actions">
          <button type="button" className="btn small primary" onClick={onFocus}>{zh ? '聚焦画布窗口' : 'Focus canvas window'}</button>
          <button type="button" className="btn small outline" onClick={onReturn}>{zh ? '收回主窗口' : 'Return to main window'}</button>
        </div>
      </div>
    </div>
  )
}

/** 额外打开的独立画布窗口：拥有自己的画布视图与项目。 */
function CanvasExtraNativeWindow({ entry, topbar }: { entry: CanvasNativeWindowEntry; topbar: CanvasNativeTopbarProps }) {
  const { t, resolvedLanguage } = useI18n()
  const [maximized, setMaximized] = useState(false)
  const api = globalThis.ompStudioChrome
  const title = resolvedLanguage === 'zh' ? '无限画布' : 'Infinite Canvas'
  const release = useCallback(() => {
    canvasWindowState.closeWindow(entry.id)
  }, [entry.id])
  const onCanvasCommand = useCallback((action: CanvasCommandAction) => {
    // 窗口内的菜单只操作本窗口自己的画布，不抢当前活跃的其他画布。
    if (dispatchCanvasCommand(action, entry.id)) return
    if (!hasCanvasCommandHandler()) dispatchCanvasCommand(action)
  }, [entry.id])
  const onPinMode = useCallback((mode: CanvasPinMode) => {
    if (mode === 'topmost') canvasWindowState.setWindowTopmost(entry.id, true)
    else if (mode === 'window') canvasWindowState.setWindowTopmost(entry.id, false)
    else release()
  }, [entry.id, release])
  if (!api?.prepareFloatWindow || !api.controlFloatWindow) return null
  const control = (key: string, action: 'minimize' | 'maximize' | 'close' | 'topmost' | 'focus') => {
    void api.controlFloatWindow!({ key, action })
  }
  return (
    <NativeWindowHost
      id={`canvas:${entry.id}`}
      title={title}
      rect={entry.nativeRect ?? defaultNativeRect(entry.slot + 1)}
      minimized={false}
      maximized={maximized}
      topmost={entry.topmost}
      minimum={{ width: 640, height: 480 }}
      onState={event => {
        canvasWindowState.setWindowRect(entry.id, event.rect)
        setMaximized(event.maximized)
      }}
      onClose={release}
      onRehome={release}
      onError={() => canvasWindowState.closeWindow(entry.id)}
      focusEvent="omp:canvas-focus"
      acceptsFocus={event => (event as CustomEvent<{ id?: string }>).detail?.id === entry.id}
    >
      {({ key, bounds }) => (
        <WindowFrame
          title={title}
          icon="canvas"
          tint="orange"
          rect={{ x: 0, y: 0, width: bounds.width, height: bounds.height }}
          bounds={bounds}
          maximized={maximized}
          nativeKey={key}
          windowId={`canvas:${entry.id}`}
          onRectChange={() => undefined}
          onControl={action => control(key, action)}
          onClose={release}
          closeLabel={t('common.close')}
        >
          <div className="canvas-native-surface">
            <CanvasTopbar
              {...topbar}
              onCanvasCommand={onCanvasCommand}
              onCloseCanvas={release}
              onPinMode={onPinMode}
              variant="native"
              placement="native"
              topmost={entry.topmost}
              canFloat
              windowId={entry.id}
            />
            <div className="canvas-native-stage">
              <InfiniteCanvasPage initialMode={entry.mode} commandTarget={entry.id} />
            </div>
          </div>
        </WindowFrame>
      )}
    </NativeWindowHost>
  )
}

export function CanvasNativeWindowLayer({ topbar }: { topbar: CanvasNativeTopbarProps }) {
  const { t, resolvedLanguage } = useI18n()
  const snapshot = useSyncExternalStore(canvasWindowState.subscribe, canvasWindowState.getSnapshot)
  const [maximized, setMaximized] = useState(false)
  // Park the canvas view before the window goes away, so the page (and its state) survives.
  // Hooks must run unconditionally: an early return before useCallback would change the
  // hook count when placement flips main→native and crash React.
  const release = useCallback(() => {
    void Promise.resolve(globalThis.ompStudioCanvas?.park?.('canvas:main'))
      .catch(() => undefined)
      .finally(() => canvasWindowState.pinMain())
  }, [])
  const api = globalThis.ompStudioChrome
  const workspace = useConversationWorkspace()
  const primaryOpen = snapshot.open && snapshot.placement === 'native' && Boolean(api?.prepareFloatWindow && api.controlFloatWindow)
  const primaryRect = snapshot.nativeRect ?? defaultNativeRect()
  const title = resolvedLanguage === 'zh' ? '无限画布' : 'Infinite Canvas'
  const control = (key: string, action: 'minimize' | 'maximize' | 'close' | 'topmost' | 'focus') => {
    void api!.controlFloatWindow!({ key, action })
  }
  const acceptPrimaryFocus = (event: Event) => {
    const detail = (event as CustomEvent<{ id?: string }>).detail
    return detail?.id === undefined || detail.id === 'canvas:main'
  }
  return (
    <>
      {primaryOpen ? (
        <NativeWindowHost
          id="canvas:main"
          title={title}
          rect={primaryRect}
          minimized={false}
          maximized={maximized}
          topmost={snapshot.topmost}
          minimum={{ width: 640, height: 480 }}
          onState={event => {
            canvasWindowState.setNativeRect(event.rect)
            setMaximized(event.maximized)
          }}
          onClose={release}
          onRehome={release}
          onError={() => canvasWindowState.pinMain()}
          focusEvent="omp:canvas-focus"
          acceptsFocus={acceptPrimaryFocus}
        >
          {({ key, bounds }) => (
            <WindowFrame
              title={title}
              icon="canvas"
              tint="orange"
              rect={{ x: 0, y: 0, width: bounds.width, height: bounds.height }}
              bounds={bounds}
              maximized={maximized}
              nativeKey={key}
              windowId="canvas:native"
              onRectChange={() => undefined}
              onControl={action => control(key, action)}
              onClose={release}
              closeLabel={t('common.close')}
            >
              <div className="canvas-native-surface">
                <CanvasTopbar
                  {...topbar}
                  variant="native"
                  placement="native"
                  topmost={snapshot.topmost}
                  canFloat
                  onPinMode={topbar.onPinMode}
                  windowId="canvas:main"
                />
                <div className="canvas-native-stage">
                  <InfiniteCanvasPage />
                </div>
              </div>
            </WindowFrame>
          )}
        </NativeWindowHost>
      ) : null}
      {!workspace && <CanvasWorkspaceLayer workspace={topbar.chrome.selectedProject?.id}
        page={topbar.state.route === 'workbench' ? undefined : topbar.state.route} session={topbar.chatId} />}
      {snapshot.windows.filter(entry => !entry.pin).map(entry => (
        <CanvasExtraNativeWindow key={entry.id} entry={entry} topbar={topbar} />
      ))}
    </>
  )
}
