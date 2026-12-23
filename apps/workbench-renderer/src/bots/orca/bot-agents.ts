/**
 * Orca's built-in bot agents, vendored from stablyai/orca (MIT).
 *
 * Upstream:
 * - src/shared/bots/bot-agents.ts (`BOT_AGENTS`)
 * - src/shared/agent-launch/installation/agent-cli-product-names.ts (`AGENT_CLI_PRODUCT_NAMES`)
 * - src/shared/agent-launch/catalog/tui-agent-display-names.ts (`TUI_AGENT_DISPLAY_NAMES`)
 *
 * Only the upstream runtime type import (`NativeChatAgent`) and its `satisfies` check are dropped so the
 * list stands alone; the ids, order and display names are unchanged. See ../NOTICE.md.
 */

/** Bots run in a native chat; every upstream bot agent, in Orca's catalog order. */
export const ORCA_BOT_AGENTS = [
  "claude",
  "codex",
  "antigravity",
  "grok",
  "opencode",
  "omp",
  "pi",
  "cursor",
  "hermes",
  "copilot",
  "opencode2",
  "kimi",
  "kiro",
  "aug",
  "goose",
  "kilo",
  "mimo-code",
  "gemini",
  "droid",
  "qwen-code",
  "cline",
  "devin",
  "codebuddy",
  "dsh",
  "qoder-cn",
] as const;

export type OrcaBotAgent = (typeof ORCA_BOT_AGENTS)[number];

/** Product names from `AGENT_CLI_PRODUCT_NAMES`; agents not listed there fall back to `TUI_AGENT_DISPLAY_NAMES`. */
export const ORCA_BOT_AGENT_NAMES: Readonly<Record<OrcaBotAgent, string>> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  antigravity: "Antigravity CLI",
  grok: "Grok Build",
  opencode: "OpenCode",
  omp: "OMP",
  pi: "Pi",
  cursor: "Cursor CLI",
  hermes: "Hermes Agent",
  copilot: "GitHub Copilot CLI",
  opencode2: "OpenCode 2",
  kimi: "Kimi Code",
  kiro: "Kiro",
  aug: "Auggie",
  goose: "Goose CLI",
  kilo: "Kilo CLI",
  "mimo-code": "MiMo Code",
  gemini: "Gemini",
  droid: "Droid",
  "qwen-code": "Qwen Code",
  cline: "Cline",
  devin: "Devin CLI",
  codebuddy: "CodeBuddy Code",
  dsh: "DeepSeek Harness",
  "qoder-cn": "Qoder CLI China",
};