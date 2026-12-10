/**
 * @tarness/bridge — placeholder for P2.
 *
 * The bridge maps the Tarness workbench protocol (@tarness/studio-protocol,
 * ported from OMP Studio) onto the Tarness kernel Host/SDK API.
 * See docs/BRIDGE.md and README.md in this package for the contract map.
 */

export const BRIDGE_VERSION = '0.2.3-alpha.4' as const

export interface BridgeContractMapEntry {
  /** studio-protocol contract name */
  protocol: string
  /** kernel package(s) backing the contract */
  kernel: string[]
  /** mapping strategy */
  strategy: string
  /** implementation phase */
  phase: 'P2' | 'P3'
}

export const contractMap: BridgeContractMapEntry[] = [
  { protocol: 'session lifecycle', kernel: ['@tarness/dsh-session', '@tarness/dsh-session-query'], strategy: 'frame handler -> SDK session API', phase: 'P2' },
  { protocol: 'model streaming', kernel: ['@tarness/dsh-llm'], strategy: 'agent loop events -> telemetry frames', phase: 'P2' },
  { protocol: 'tool cards', kernel: ['@tarness/dsh-shell', '@tarness/dsh-mcp', '@tarness/dsh-browser-use', '@tarness/dsh-computer-use'], strategy: 'tool card events 1:1', phase: 'P2' },
  { protocol: 'git worktree panel', kernel: ['@tarness/dsh-shell'], strategy: 'git via sandbox shell channel', phase: 'P3' },
  { protocol: 'file diff review', kernel: ['@tarness/dsh-fs', '@tarness/dsh-deliverables'], strategy: 'diff frames -> review panel', phase: 'P2' },
  { protocol: 'skills/plan/todo', kernel: ['@tarness/dsh-skill', '@tarness/dsh-plan', '@tarness/dsh-todo'], strategy: 'panel data adapters', phase: 'P3' },
  { protocol: 'schedule', kernel: ['@tarness/dsh-schedule', '@tarness/dsh-jobs'], strategy: 'telemetry frame mapping', phase: 'P3' },
]
