/**
 * Data vocabulary of the Tarness MCP server.
 *
 * External engines read Tarness skills, canvases, and the Team task board
 * through MCP tools. The server never reaches services directly: a host passes
 * one {@link TarnessMcpSources} implementation, while the stdio entrypoint
 * mounts the file-backed source configured through environment variables.
 *
 * @module @tarness/dsh-mcp-server-tarness/types
 */

/** One skill summary listed to an external engine. */
export interface TarnessSkillSummary {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** One skill with its full Markdown body. */
export interface TarnessSkillDetail extends TarnessSkillSummary {
  readonly content: string
}

/** One canvas summary listed to an external engine. */
export interface TarnessCanvasSummary {
  readonly id: string
  readonly title?: string
}

/** One canvas document with its decoded JSON payload. */
export interface TarnessCanvasDetail extends TarnessCanvasSummary {
  readonly data: unknown
}

/** Status of one Team task board entry. */
export type TarnessTeamTaskStatus = 'pending' | 'in_progress' | 'completed' | 'blocked'

/** One Team task board entry. */
export interface TarnessTeamTask {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly status: TarnessTeamTaskStatus
  readonly owner?: string
  readonly createdAt: string
  readonly updatedAt: string
}

/** Input used when an external engine creates a Team task. */
export interface TarnessTeamTaskCreateInput {
  readonly title: string
  readonly description?: string
  readonly status?: TarnessTeamTaskStatus
  readonly owner?: string
}

/** Patch used when an external engine updates a Team task. */
export interface TarnessTeamTaskPatch {
  readonly title?: string
  readonly description?: string
  readonly status?: TarnessTeamTaskStatus
  readonly owner?: string
}

/** Backing store for every resource the MCP server exposes. */
export interface TarnessMcpSources {
  listSkills(): Promise<readonly TarnessSkillSummary[]> | readonly TarnessSkillSummary[]
  readSkill(id: string): Promise<TarnessSkillDetail | undefined> | TarnessSkillDetail | undefined
  listCanvases(): Promise<readonly TarnessCanvasSummary[]> | readonly TarnessCanvasSummary[]
  readCanvas(id: string): Promise<TarnessCanvasDetail | undefined> | TarnessCanvasDetail | undefined
  listTeamTasks(): Promise<readonly TarnessTeamTask[]> | readonly TarnessTeamTask[]
  createTeamTask(input: TarnessTeamTaskCreateInput): Promise<TarnessTeamTask> | TarnessTeamTask
  updateTeamTask(id: string, patch: TarnessTeamTaskPatch): Promise<TarnessTeamTask | undefined> | TarnessTeamTask | undefined
}
