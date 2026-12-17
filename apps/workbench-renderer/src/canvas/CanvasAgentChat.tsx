/**
 * 右侧栏默认「Agent」页：直接驱动画布内置 Agent 对话引擎。
 *
 * 对话状态保存在模块级 store，侧栏关闭重开或切换页签不会丢失；
 * 模型选择来自画布服务同步的 OMP 文本模型，发送/停止/新对话走主进程适配器。
 */

import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react'

import { Icon } from '../icons'
import {
  canvasAgentDisplayMessages,
  getCanvasAgentChatState,
  resetCanvasAgentConversation,
  selectCanvasAgentModel,
  sendCanvasAgentMessage,
  stopCanvasAgentMessage,
  subscribeCanvasAgentChat,
  syncCanvasAgentChat,
} from './canvasAgentChatStore'
import type { CanvasAgentChatModel } from '../../../workbench/src/canvas-service-shared'
import './canvas.css'

const SUGGESTIONS = [
  '帮我整理当前画布上的节点',
  '根据画布内容写一段分镜文案',
  '用现有图片生成一组风格统一的新图',
] as const

const TOOL_STATUS_LABELS: Record<string, string> = {
  running: '执行中',
  done: '完成',
  failed: '失败',
}

function currentModelValue(models: readonly CanvasAgentChatModel[], currentModel: string | undefined): string {
  const selected = models.find(model => model.value && model.selected) ?? models.find(model => model.label === currentModel)
  return selected?.value ?? ''
}

export function CanvasAgentChat() {
  const store = useSyncExternalStore(subscribeCanvasAgentChat, getCanvasAgentChatState)
  const [draft, setDraft] = useState('')
  const logRef = useRef<HTMLDivElement | null>(null)
  const snapshot = store.snapshot
  const available = snapshot?.available === true
  const running = snapshot?.running === true
  const busy = store.sending || store.stopping || store.resetting
  const messages = canvasAgentDisplayMessages(store)
  const lastMessage = messages[messages.length - 1]
  const runningTool = messages.some(message => message.role === 'tool' && message.status === 'running')
  const showThinking = running && (Boolean(snapshot?.thinking) || (!runningTool && lastMessage?.role !== 'assistant'))
  const thinkingText = snapshot?.thinking || '正在思考…'
  const modelValue = currentModelValue(store.models, snapshot?.model)
  const selectValue = modelValue || ''
  const showEmpty = available && messages.length === 0 && !running && !store.loading
  const hasModels = store.models.length > 0
  const modelDisabled = !available || busy || running || store.selectingModel || store.modelsLoading
  const newConversationDisabled = !available || store.resetting
  const sendDisabled = !available || running || busy || draft.trim().length === 0
  const lastMessageText = lastMessage && 'text' in lastMessage ? lastMessage.text : ''
  const lastMessageId = lastMessage?.id

  useEffect(() => {
    void syncCanvasAgentChat()
  }, [])

  useEffect(() => {
    const element = logRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [messages.length, lastMessageId, lastMessageText, store.pendingUser, snapshot?.thinking, running])

  const submit = async (raw?: string): Promise<void> => {
    const text = (raw ?? draft).trim()
    if (!text || running || busy || store.sending || !available) return
    const ok = await sendCanvasAgentMessage(text)
    if (ok && raw === undefined) setDraft('')
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey) return
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    void submit()
  }

  const handleModelChange = (value: string): void => {
    if (!value || value === modelValue) return
    void selectCanvasAgentModel(value)
  }

  const handleNewConversation = async (): Promise<void> => {
    setDraft('')
    await resetCanvasAgentConversation()
  }

  const selectedSummary = store.snapshot?.model || (hasModels ? '选择模型' : '选择模型')

  return (
    <div className="canvas-agent-chat">
      <div className="canvas-agent-chat-top">
        <label className="canvas-agent-chat-model">
          <span className="sr-only">选择文本模型</span>
          <select
            aria-label="选择文本模型"
            value={selectValue}
            disabled={modelDisabled}
            title={selectedSummary}
            onChange={event => handleModelChange(event.target.value)}
          >
            {!modelValue ? (
              <option value="">{snapshot?.model || (store.modelsLoading ? '正在读取模型…' : '选择模型')}</option>
            ) : null}
            {modelValue && !store.models.some(model => model.value === modelValue) ? (
              <option value={modelValue}>{snapshot?.model || '当前模型'}</option>
            ) : null}
            {store.models.map((model) => (
              <option key={model.value} value={model.value}>
                {model.label}{model.description ? ` · ${model.description}` : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="canvas-agent-chat-new"
          disabled={newConversationDisabled}
          aria-label="新对话"
          onClick={() => void handleNewConversation()}
        >
          <Icon name="plus" extra="sm" />
          {store.resetting ? '新建中…' : '新对话'}
        </button>
      </div>

      {store.modelError ? (
        <div className="canvas-agent-chat-inline-error" role="note">{store.modelError}</div>
      ) : null}

      <div className="canvas-agent-chat-log" ref={logRef} aria-live="polite">
        {!available ? (
          <div className="canvas-agent-chat-connecting" role="status">
            <span className="canvas-agent-chat-spinner" aria-hidden="true" />
            <strong>{store.loading || store.syncing ? '正在连接画布 Agent…' : '画布 Agent 尚未就绪'}</strong>
            <span>请等待无限画布加载完成；若长时间没有响应，可重新连接一次。</span>
            <button
              type="button"
              className="btn small outline"
              disabled={store.syncing}
              onClick={() => void syncCanvasAgentChat()}
            >
              {store.syncing ? '连接中…' : '重新连接'}
            </button>
          </div>
        ) : null}

        {showEmpty ? (
          <div className="canvas-agent-chat-empty">
            <div className="canvas-agent-chat-empty-icon" aria-hidden="true"><Icon name="sparkles" /></div>
            <h3>描述你想在画布上完成的事情</h3>
            <div className="canvas-agent-chat-suggestions">
              {SUGGESTIONS.map(suggestion => (
                <button
                  key={suggestion}
                  type="button"
                  className="canvas-agent-chat-suggestion"
                  disabled={running || busy || store.sending}
                  onClick={() => void submit(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {messages.map((message) => {
          if (message.role === 'tool') {
            const status = message.status ?? 'done'
            return (
              <div className="canvas-agent-chat-msg is-tool" key={message.id}>
                <div className="canvas-agent-chat-tool" role="status">
                  <span className={`canvas-agent-chat-tool-dot is-${status}`} aria-hidden="true" />
                  <span className="canvas-agent-chat-tool-label">{message.label || message.text || '画布操作'}</span>
                  <span className={`canvas-agent-chat-tool-state is-${status}`}>{TOOL_STATUS_LABELS[status] ?? '完成'}</span>
                </div>
              </div>
            )
          }
          if (message.role === 'notice') {
            return (
              <div className="canvas-agent-chat-msg is-notice" key={message.id}>
                <p role="status">{message.text}</p>
              </div>
            )
          }
          if (message.role === 'error') {
            return (
              <div className="canvas-agent-chat-msg is-error" key={message.id}>
                <p role="alert">{message.text}</p>
              </div>
            )
          }
          const pending = 'pending' in message && message.pending === true
          return (
            <div className={`canvas-agent-chat-msg is-${message.role}${pending ? ' is-pending' : ''}`} key={message.id}>
              <div className="canvas-agent-chat-bubble">{message.text}</div>
            </div>
          )
        })}

        {showThinking ? (
          <div className="canvas-agent-chat-thinking" role="status">
            <span className="canvas-agent-chat-spinner" aria-hidden="true" />
            <span>{thinkingText}</span>
          </div>
        ) : null}
      </div>

      {snapshot?.alert ? (
        <div className="canvas-agent-chat-note" role="note">{snapshot.alert}</div>
      ) : null}
      {store.error ? (
        <div className="canvas-agent-chat-error" role="alert">
          <Icon name="alert" extra="sm" />
          <span>{store.error}</span>
        </div>
      ) : null}

      <div className="canvas-agent-chat-composer">
        <textarea
          className="canvas-agent-chat-input"
          rows={3}
          value={draft}
          disabled={!available}
          readOnly={running}
          placeholder={available ? '告诉我你想做什么…' : '正在连接画布 Agent…'}
          aria-label="给画布 Agent 的消息"
          autoFocus
          onChange={event => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="canvas-agent-chat-composer-foot">
          <span className="canvas-agent-chat-hint">
            {running ? 'Agent 正在操作当前画布…' : 'Enter 发送 · Shift+Enter 换行'}
          </span>
          {running ? (
            <button
              type="button"
              className="canvas-agent-chat-send is-stop"
              aria-label="停止回复"
              disabled={store.stopping}
              onClick={() => void stopCanvasAgentMessage()}
            >
              <Icon name="stop" extra="sm" />
              {store.stopping ? '停止中…' : '停止'}
            </button>
          ) : (
            <button
              type="button"
              className="canvas-agent-chat-send"
              aria-label="发送消息"
              disabled={sendDisabled}
              onClick={() => void submit()}
            >
              <Icon name="send" extra="sm" />
              {store.sending ? '发送中…' : '发送'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}