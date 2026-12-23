# Orca Bots — vendored upstream source

These files come from **stablyai/orca** — <https://github.com/stablyai/orca> — pinned at commit
`0ba654822641f3374a4b437ef0a21597f7dd91c2` (Orca 1.4.214, main branch, 2026-12-10).

Orca is licensed under the MIT License; the upstream `LICENSE` is kept beside this notice as `LICENSE`
(Copyright (c) 2026 Lovecast Inc.). The downloaded working copy lives at `H:\唐博科技-项目\Tarness\orca-src`
(a full checkout of the same commit, 50,399 files) for reference and future updates.

## File map

| Vendored path | Upstream path | Changes |
| --- | --- | --- |
| `bot-template-catalog/*.ts` | `src/shared/bots/bot-template-catalog/*.ts` | None (verbatim). |
| `bot-templates.ts` | `src/shared/bots/bot-templates.ts` | Type-only imports replaced by local aliases (`AutomationEventSource`, `BotPackageConnector`, kickoff/setup strings). |
| `bot-template-view.ts` | `src/shared/bots/bot-template-view.ts` | Bot-folder / bot-types helpers replaced by local constants; `templateBotFolderName` omitted. |
| `bot-avatar.ts` | `src/shared/bot-avatar.ts` | Uploaded-PNG helpers omitted; added `defaultMascotFor` and `parseMascotAvatar`. |
| `bot-avatar-color.ts` | `src/shared/bots/bot-avatar-color.ts` | Zod schema dropped; added `defaultAvatarColorFor`. |
| `bot-agents.ts` | `src/shared/bots/bot-agents.ts`, `src/shared/agent-launch/installation/agent-cli-product-names.ts`, `src/shared/agent-launch/catalog/tui-agent-display-names.ts` | Runtime type import dropped; `BOT_AGENTS` (25 ids, same order) and product display names kept as data for the built-in agent picker. |
| `bot-template-skills/*.ts` | `src/main/bots/bot-template-skills/*.ts` | None (verbatim skill markdown). |
| `bot-template-skills/index.ts` | — | Local index mapping skill ids to upstream `SKILL` text. |
| `mascots/*.webp` | `src/shared/bot-mascots/*.webp` (bitmaps and `-rim` variants) | None (verbatim art; SVG sources not copied). |
| `index.ts` | — | Local barrel. |

## How Tarness uses it

- `New bot` opens Orca's real 24-template catalog (`BOT_TEMPLATES`, six categories), grouped, searchable
  with Orca's `botTemplateMatch` / `botTemplateGroups`, and shows each template's first chat, what it
  watches/does/reports, example posts and what it comes with (`BOT_TEMPLATE_SKILL_LINES`,
  `BOT_CONNECTOR_NAMES`, schedules, events).
- Creating a bot from a template writes the template's text and the full upstream skill markdown
  (`BOT_TEMPLATE_SKILL_TEXTS`) into the bot's `## Soul`, so the real Orca playbooks reach the agent prompt.
- The editor's driving-agent picker (`bots/agents.ts` → `BOT_AGENT_OPTIONS`) offers Orca's 25 built-in bot
  agents (`ORCA_BOT_AGENTS`) by their product names (Claude Code, Codex CLI, OMP, …) through `ui/Select`;
  bots still store the agent id in their markdown front matter and legacy ids such as `claude-code` map to
  their product name for display.
- Bots created during the Orca integration store one of Orca's 20 mascots (`BOT_MASCOT_IDS`); they are kept
  for legacy bots. New bots use Tarness's own logo-face avatars (`bots/tarness/avatars.ts`), mapped from
  the template mascot by `templateAvatarId` in `bots/templates.ts`.
- Each bot can be torn off into its own OMP window: `bot:<botId>` is a dock instance panel
  (`dock/types.ts`) whose `window` / `topmost` pin lives in `DockStore` (`bots/botWindows.ts`, persisted in
  `omp.dock.v1` pins) and is rendered by the shared `DockFloatingLayer` → `NativeFloat` / `FloatWindow`
  stack; `bots/BotsNativeWindow.tsx` only supplies the panel definition and chat body.