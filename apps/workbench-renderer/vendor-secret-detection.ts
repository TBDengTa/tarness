/**
 * Tarness-local stand-in for the upstream `secrets/detect` module (the upstream
 * vendor submodule is not part of the published tree). Only the boolean preflight
 * the composer needs is implemented; matched values never leave this module.
 */
const RULES: ReadonlyArray<{ readonly id: string; readonly pattern: RegExp }> = [
  { id: "private-key", pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { id: "aws-access-key", pattern: /AKIA[0-9A-Z]{16}/ },
  { id: "github-token", pattern: /(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/ },
  { id: "openai-key", pattern: /sk-[A-Za-z0-9_-]{24,}/ },
  { id: "anthropic-key", pattern: /sk-ant-[A-Za-z0-9-_]{32,}/ },
  { id: "slack-token", pattern: /xox[abprs]-[A-Za-z0-9-]{10,}/ },
  { id: "google-api-key", pattern: /AIza[0-9A-Za-z-_]{35}/ },
  { id: "stripe-key", pattern: /(?:sk|rk)_live_[0-9A-Za-z]{16,}/ },
  { id: "authorization", pattern: /\b(?:bearer\s+|(?:api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*["']?)[^\s'"]{6,}/iu },
  { id: "jwt", pattern: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}/ },
];

export function detectPastedSecrets(text: string): Array<{ readonly id: string; readonly index: number }> {
  const hits: Array<{ id: string; index: number }> = [];
  for (const rule of RULES) {
    const match = rule.pattern.exec(text);
    if (match) hits.push({ id: rule.id, index: match.index });
  }
  return hits;
}

/** Pure preflight shared with Runtime; values and registration stay out of this module. */
export function hasPastedSecrets(text: string): boolean {
  return detectPastedSecrets(text).length > 0;
}
