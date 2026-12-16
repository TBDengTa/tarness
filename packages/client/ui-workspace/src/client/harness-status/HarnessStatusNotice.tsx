/**
 * Engine diagnostics notice for the session row hover card.
 *
 * The Host folds the latest endpoint probe, engine degradation, and
 * cross-engine switch into `SessionSummary.harnessStatus`; this surface only
 * turns those facts into localized lines. It never offers an action and never
 * guesses a harness name the Host did not report.
 */
import type { SessionSummary } from '@tarness/dsh-api-session-controller/client'
import { harnessLabel } from '../harness.ts'
import css from './HarnessStatusNotice.module.css'

/** Locale keys this notice owns in the `workspace` namespace. */
export type HarnessStatusLineKey =
  | 'row.engineProbeOk'
  | 'row.engineProbeUnreachable'
  | 'row.engineDegraded'
  | 'row.engineSwitched'

/** Minimal translate seat compatible with the row translator. */
export type HarnessStatusTranslate = (key: HarnessStatusLineKey, params?: Record<string, string | number>) => string

/**
 * Turn one diagnostics block into display lines, most structural first.
 * @param status - diagnostics carried on the session row.
 * @param t - workspace-browser translator.
 * @returns localized lines; empty when the block carries nothing to show.
 */
export function harnessStatusLines(
  status: NonNullable<SessionSummary['harnessStatus']>,
  t: HarnessStatusTranslate,
): string[] {
  const lines: string[] = []
  if (status.probe !== undefined) {
    const recommended = status.probe.recommended.length > 0
      ? status.probe.recommended.map(harnessLabel).join(', ')
      : harnessLabel('native')
    lines.push(t(status.probe.unreachable ? 'row.engineProbeUnreachable' : 'row.engineProbeOk', { names: recommended }))
  }
  if (status.degradedFrom !== undefined) {
    lines.push(t('row.engineDegraded', { from: harnessLabel(status.degradedFrom) }))
  }
  if (status.previousHarness !== undefined) {
    lines.push(t('row.engineSwitched', { from: harnessLabel(status.previousHarness) }))
  }
  return lines
}

/**
 * Render the engine diagnostics lines inside a session hover card.
 * @param props.status - diagnostics reported by the Host.
 * @param props.t - workspace-browser translator.
 * @returns a polite note block, or null when there is nothing to show.
 */
export function HarnessStatusNotice({ status, t }: {
  status: SessionSummary['harnessStatus']
  t: HarnessStatusTranslate
}) {
  if (status === undefined) return null
  const lines = harnessStatusLines(status, t)
  if (lines.length === 0) return null
  return (
    <div className={css.notice} role="note">
      {lines.map(line => <div className={css.line} key={line}>{line}</div>)}
    </div>
  )
}
