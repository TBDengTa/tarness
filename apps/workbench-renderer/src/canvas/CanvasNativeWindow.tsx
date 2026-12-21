/**
 * 独立画布系统窗口与主窗口占位。
 *
 * 复用 OMP 的 NativeWindowHost（floating-windows）+ WindowFrame；画布本体仍是
 * main 进程里的同一个 WebContentsView，主进程负责无重载迁移绑定。
 */
import { useCallback, useState, useSyncExternalStore } from 'react'
import { NativeWindowHost } from '../dock/NativeFloat'
import { WindowFrame } from '../dock/WindowFrame'
import type { DockRect } from '../dock/types'
import { Icon } from '../icons'
import { useI18n } from '../i18n'
import { canvasWindowState } from '../workbench/canvasWindowState'
import { CanvasTopbar, type CanvasPinMode, type CanvasTopbarProps } from '../workbench/CanvasTopbar'
import InfiniteCanvasPage from './InfiniteCanvasPage'

export type CanvasNativeTopbarProps = Omit<
  CanvasTopbarProps,
  'variant' | 'placement' | 'topmost' | 'canFloat' | 'onPinMode'
> & {
  onPinMode: (mode: CanvasPinMode) => void
}

function defaultNativeRect(): DockRect {
  const availWidth = typeof window === 'undefined' ? 1440 : window.screen?.availWidth ?? 1440
  const availHeight = typeof window === 'undefined' ? 900 : window.screen?.availHeight ?? 900
  const width = Math.min(1100, Math.max(640, availWidth - 160))
  const height = Math.min(760, Math.max(480, availHeight - 160))
  return {
    x: Math.round((typeof window === 'undefined' ? 0 : window.screenX ?? 0) + 60),
    y: Math.round((typeof window === 'undefined' ? 0 : window.screenY ?? 0) + 60),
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

export function CanvasNativeWindowLayer({ topbar }: { topbar: CanvasNativeTopbarProps }) {
  const { t, resolvedLanguage } = useI18n()
  const snapshot = useSyncExternalStore(canvasWindowState.subscribe, canvasWindowState.getSnapshot)
  const [maximized, setMaximized] = useState(false)
  const api = globalThis.ompStudioChrome
  if (!snapshot.open || snapshot.placement !== 'native' || !api?.prepareFloatWindow || !api.controlFloatWindow) return null
  const initialRect = snapshot.nativeRect ?? defaultNativeRect()
  const title = resolvedLanguage === 'zh' ? '无限画布' : 'Infinite Canvas'
  const control = (key: string, action: 'minimize' | 'maximize' | 'close' | 'topmost' | 'focus') => {
    void api.controlFloatWindow!({ key, action })
  }
  // Park the canvas view before the window goes away, so the page (and its state) survives.
  const release = useCallback(() => {
    void Promise.resolve(globalThis.ompStudioCanvas?.park?.())
      .catch(() => undefined)
      .finally(() => canvasWindowState.pinMain())
  }, [])
  return (
    <NativeWindowHost
      id="canvas:main"
      title={title}
      rect={initialRect}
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
      acceptsFocus={() => true}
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
            />
            <div className="canvas-native-stage">
              <InfiniteCanvasPage />
            </div>
          </div>
        </WindowFrame>
      )}
    </NativeWindowHost>
  )
}
