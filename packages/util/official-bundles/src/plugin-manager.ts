/** The package names the plugin manager protects, hides, orders, or marks experimental. */

/**
 * Plugin packages the plugin manager refuses to disable or remove, because management itself needs them; a bundle that
 * contains one is read-only as well. Removing a name drops only this `management-required` refusal; the manager's own
 * entry, installation-carried bundles, and unaddressable rows stay protected by their own rules.
 */
export const PROTECTED_PLUGINS: ReadonlySet<string> = new Set([
  '@tarness/dsh-plugin-manager', '@tarness/cordis-plugin-loader',
  '@tarness/cordis-plugin-include', '@tarness/dsh-api-gateway',
  '@tarness/dsh-host-webserver', '@tarness/dsh-client-modules',
  '@tarness/dsh-client-ui-plugin-manager',
  '@tarness/dsh-host-plugin-inventory', '@tarness/dsh-typert-registry',
  '@tarness/dsh-api-remotes', '@tarness/dsh-api-remote-access',
  '@tarness/cordis-plugin-timer', '@tarness/dsh-client-connection',
  '@tarness/dsh-host-frontend-static', '@tarness/dsh-tools',
  '@tarness/dsh-hmr',
])

/**
 * Built-in profile bundles, the standalone worktree tool, the Computer Use MCP profile
 * bundle, and the execution environment option, which have no plugin manager page, also
 * while enabled. Their Host availability and activation stay intact, so a deployment's
 * configuration still enables them.
 */
export const HIDDEN_BUNDLES: ReadonlySet<string> = new Set([
  '@tarness/dsh-base',
  '@tarness/dsh-web-app',
  '@tarness/dsh-desktop-host',
  '@tarness/dsh-headless',
  '@tarness/dsh-sdk-app',
  '@tarness/dsh-acp-app',
  '@tarness/dsh-sdk-minimal',
  '@tarness/dsh-experimental-tool-worktree',
  '@tarness/dsh-cua-mcp',
  '@tarness/dsh-client-ui-environment',
])

/** Bundles whose plugin manager cards and details require the Desktop renderer. */
export const DESKTOP_ONLY_BUNDLES: ReadonlySet<string> = new Set([
  '@tarness/dsh-office-frame-forwarding-bundle',
])

/**
 * The optional bundles the plugin manager's main and More lists rank first, in this order. {@link MORE_BUNDLES}, not
 * this list, decides whether a bundle appears on the main list.
 */
export const EXTENSION_BUNDLES: readonly string[] = [
  '@tarness/dsh-experimental-voice-input-bundle',
  '@tarness/dsh-read-aloud-bundle',
  '@tarness/dsh-experimental-plugin-market-bundle',
  '@tarness/dsh-experimental-auto-review',
]

/**
 * The optional bundles the plugin manager's main list leaves out until the profile enables them; its More list,
 * which includes every eligible bundle, ranks them last in this order.
 */
export const MORE_BUNDLES: readonly string[] = [
  '@tarness/dsh-experimental-inspector-profile',
  '@tarness/dsh-cua-bundle',
  '@tarness/dsh-timeline',
  '@tarness/dsh-experimental-terminal-bundle',
  '@tarness/dsh-experimental-cot-translation-bundle',
  '@tarness/dsh-experimental-session-search',
  '@tarness/dsh-experimental-session-titles-bundle',
  '@tarness/dsh-experimental-badge-skill-bundle',
  '@tarness/dsh-experimental-ralph-bundle',
  '@tarness/dsh-deepseek-chat-import',
  '@tarness/dsh-office-frame-forwarding-bundle',
  '@tarness/dsh-session-auto-resume',
  '@tarness/dsh-subagent-codex',
  '@tarness/dsh-subagent-claude-code',
]

/** Official bundles the plugin manager marks with the Experimental badge. */
export const EXPERIMENTAL_BUNDLES: ReadonlySet<string> = new Set([
  '@tarness/dsh-cua-bundle',
  '@tarness/dsh-cua-mcp',
  '@tarness/dsh-timeline',
  '@tarness/dsh-experimental-terminal-bundle',
  '@tarness/dsh-experimental-voice-input-bundle',
  '@tarness/dsh-read-aloud-bundle',
  '@tarness/dsh-experimental-auto-review',
  '@tarness/dsh-experimental-inspector-profile',
  '@tarness/dsh-experimental-forge-bundle',
  '@tarness/dsh-experimental-tool-worktree',
  '@tarness/dsh-experimental-cot-translation-bundle',
  '@tarness/dsh-experimental-session-search',
  '@tarness/dsh-experimental-session-titles-bundle',
  '@tarness/dsh-experimental-badge-skill-bundle',
  '@tarness/dsh-experimental-ralph-bundle',
  '@tarness/dsh-experimental-plugin-market-bundle',
  '@tarness/dsh-experimental-liveshare',
  '@tarness/dsh-deepseek-chat-import',
  '@tarness/dsh-session-auto-resume',
  '@tarness/dsh-client-ui-connectors',
  '@tarness/dsh-client-ui-environment',
  '@tarness/dsh-office-frame-forwarding-bundle',
])
