/** The bundle package names the dsh installation selects, offers, installs on demand, or retires. */

/** Installation-owned defaults used when a shipped profile is first opened. */
export interface ProfileTemplate {
  /** Ordered bundle layer list. */
  bundles: readonly string[]
}

/** The shipped profile templates auto-initialized on first use, by name. */
export const PROFILE_TEMPLATES: Record<string, ProfileTemplate> = {
  acp: {
    bundles: ['@tarness/dsh-base', '@tarness/dsh-acp-app'],
  },
  web: {
    bundles: ['@tarness/dsh-base', '@tarness/dsh-web-app'],
  },
  headless: {
    bundles: ['@tarness/dsh-base', '@tarness/dsh-headless'],
  },
  sdk: {
    bundles: ['@tarness/dsh-base', '@tarness/dsh-sdk-app'],
  },
  'sdk-minimal': {
    bundles: ['@tarness/dsh-sdk-minimal'],
  },
}

/**
 * Installation-owned bundle tuples that an earlier release wrote into a shipped profile; app-boot replaces an exact
 * match with the {@link PROFILE_TEMPLATES} entry of the same name and leaves every other list untouched.
 */
export const INSTALLATION_OWNED_PROFILE_TUPLES: Readonly<Record<string, readonly string[]>> = {
  headless: ['@tarness/dsh-base', '@tarness/dsh-web-app', '@tarness/dsh-headless'],
}

/** Bundles an earlier release shipped and the installation no longer carries; app-boot removes them from profiles. */
export const RETIRED_BUNDLES: ReadonlySet<string> = new Set([
  // The Web composition mounts Schedule itself
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.0-rc.2/schedule-bundle-retired/guide.md)).
  '@tarness/dsh-experimental-schedule-bundle',
  '@tarness/dsh-experimental-agent-team-profile',
  // The Web composition mounts personalized recommendations itself
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.2-rc.5/personalized-recommendations-bundle-retired/guide.md)).
  '@tarness/dsh-personalized-recommendations',
])

/** The bundle list a `dsh plugin` init uses for a name with no shipped template. */
export const DEFAULT_PROFILE_BUNDLES: readonly string[] = ['@tarness/dsh-base']

/**
 * The bundles the dsh installation ships for a person to switch on: each a
 * runtime dependency of the installation that declares `dsh.bundle.patch`,
 * an `icon`, and `./locale/*.json` display metadata, selected by no shipped
 * template, and offered switched off by the plugin manager when listed
 * ([rationale](../../../../.agents/notes/implemented/process/2026-09-15-shipped-optional-bundles.md),
 * [admission](../../../../.agents/notes/implemented/architecture/2026-09-21-experimental-capabilities-as-optional-bundles.md)).
 */
export const OPTIONAL_BUNDLES: readonly string[] = [
  '@tarness/dsh-cua-bundle',
  '@tarness/dsh-cua-mcp',
  '@tarness/dsh-timeline',
  '@tarness/dsh-office-frame-forwarding-bundle',
  '@tarness/dsh-experimental-session-search',
  '@tarness/dsh-experimental-ralph-bundle',
  '@tarness/dsh-experimental-terminal-bundle',
  '@tarness/dsh-experimental-badge-skill-bundle',
  '@tarness/dsh-experimental-session-titles-bundle',
  '@tarness/dsh-experimental-voice-input-bundle',
  '@tarness/dsh-read-aloud-bundle',
  '@tarness/dsh-experimental-cot-translation-bundle',
  '@tarness/dsh-experimental-auto-review',
  '@tarness/dsh-experimental-inspector-profile',
  '@tarness/dsh-experimental-liveshare',
  '@tarness/dsh-experimental-plugin-market-bundle',
  '@tarness/dsh-experimental-tool-worktree',
  '@tarness/dsh-experimental-forge-bundle',
  '@tarness/dsh-deepseek-chat-import',
  '@tarness/dsh-session-auto-resume',
  '@tarness/dsh-client-ui-connectors',
  '@tarness/dsh-client-ui-environment',
]

/** Public DSH release members available through the ordinary on-demand bundle installer. */
export const ON_DEMAND_BUNDLES: readonly string[] = [
  '@tarness/dsh-subagent-claude-code',
  '@tarness/dsh-subagent-codex',
]

/**
 * The official connector bundles: public DSH release members published at the DSH version and installed separately.
 * The installation does not ship them, and the plugin manager does not list one until a profile installs it.
 * `OFFICIAL_CONNECTOR_CATALOG` embeds their metadata in this order.
 */
export const CONNECTOR_BUNDLES: readonly string[] = [
  '@tarness/dsh-feishu',
  '@tarness/dsh-wecom',
  '@tarness/dsh-dingtalk',
  '@tarness/dsh-tencent-meeting',
  '@tarness/dsh-notion',
  '@tarness/dsh-tencent-docs',
  '@tarness/dsh-linear',
]
