/**
 * The narrow slice of an ACP connection this package needs.
 *
 * The ACP SDK owns process transport, framing, and typed method tables; none of
 * that belongs here. A session only needs to send requests and notifications
 * and to observe what the agent sends back, so the seam is deliberately four
 * methods wide and accepts an SDK connection structurally without importing it.
 *
 * @module @tarness/dsh-harness-acp/connection
 */

/** Request/notification surface of one connected ACP agent. */
export interface AcpAgentConnection {
  /**
   * Send a request and await the agent's answer.
   * @param method - ACP method name, e.g. `session/prompt`.
   * @param params - method parameters.
   * @returns the agent's result payload, untyped at this seam.
   */
  request(method: string, params: unknown): Promise<unknown>
  /**
   * Send a notification that expects no answer.
   * @param method - ACP method name, e.g. `session/cancel`.
   * @param params - method parameters.
   */
  notify(method: string, params: unknown): Promise<void>
  /**
   * Observe agent-originated notifications.
   * @param handler - receives the method name and its parameters.
   * @returns an unsubscribe function.
   */
  onNotification(handler: (method: string, params: unknown) => void): () => void
  /**
   * Answer agent-originated requests, such as permission prompts.
   * @param handler - returns the payload sent back to the agent.
   */
  onRequest(handler: (method: string, params: unknown) => Promise<unknown>): void
}

/** ACP method names used by this package. */
export const AcpMethods = {
  sessionPrompt: 'session/prompt',
  sessionCancel: 'session/cancel',
  sessionUpdate: 'session/update',
  requestPermission: 'session/request_permission',
} as const
