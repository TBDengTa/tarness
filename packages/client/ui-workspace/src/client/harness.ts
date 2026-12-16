/**
 * Engine display names for the session row badge.
 *
 * The Host records the harness id that serves a Session (`kimi`, `minimax`, …).
 * Known ids keep their product casing; an id the user named themselves shows
 * as written, because guessing a prettier spelling of a custom name would be
 * inventing branding the user never chose.
 */

const HARNESS_NAMES: Readonly<Record<string, string>> = {
  kimi: 'Kimi',
  minimax: 'MiniMax',
  codex: 'Codex',
  claude: 'Claude',
  opencode: 'OpenCode',
}

/**
 * Resolve the name shown on a Session's engine badge.
 * @param harness - engine id recorded by the Host.
 * @returns the product name for a known engine, otherwise the id itself.
 */
export function harnessLabel(harness: string): string {
  return HARNESS_NAMES[harness] ?? harness
}
