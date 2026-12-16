/**
 * Record engine-side tool activity as observable session tool-card events.
 *
 * Engines run their tools inside their own process, so the loop never sees the
 * calls and must not re-execute them. Appending the existing `tool/call` and
 * `tool/result` events to the session log lets every conversation surface
 * (client transcript, studio bridge) render the engine's tool cards without
 * touching tool execution.
 *
 * @module @tarness/dsh-harness-loop-bridge/tool-events
 */

import { brandString } from '@tarness/dsh-brand'
import { createToolResultMessage } from '@tarness/dsh-llm'
import type { ToolCallId } from '@tarness/dsh-llm'
import type { Session } from '@tarness/dsh-session'
import type { ToolActivity } from './index.ts'

/** Turn and step coordinates the session log expects on tool events. */
export interface ToolActivityPosition {
  /** Current turn number in the hosting loop. */
  readonly turn: number
  /** Current step number within that turn. */
  readonly step: number
}

/**
 * Append one engine tool activity to a live session log.
 *
 * A call without an engine-assigned id cannot satisfy the session's tool-source
 * shape, so it is ignored and the caller can skip it. Results are recorded as
 * ordinary tool-result events; no tool is registered or run here.
 * @param session - live session to append to.
 * @param activity - engine tool event from the bridge.
 * @param position - current turn/step coordinates.
 * @returns true when an event was appended.
 */
export function appendToolActivity(
  session: Session,
  activity: ToolActivity,
  position: ToolActivityPosition,
): boolean {
  if (activity.callId.length === 0) return false
  const callId = brandString<ToolCallId>(activity.callId)
  if (activity.phase === 'call') {
    session.append('tool/call', {
      turn: position.turn,
      step: position.step,
      callId,
      name: activity.name ?? 'tool',
      arguments: activity.arguments ?? '{}',
    })
    return true
  }
  const message = createToolResultMessage({
    callId,
    content: [{ type: 'text', text: activity.output ?? '' }],
    isError: activity.isError === true,
  })
  session.append('tool/result', {
    turn: position.turn,
    step: position.step,
    message,
  }, { surfaceOp: 'append' })
  return true
}
