// Vendored from stablyai/orca `src/main/bots/bot-template-skills/*.ts` @ 0ba654822641f3374a4b437ef0a21597f7dd91c2 (MIT).
// Local changes: none to the skill text; this index re-exports each upstream `SKILL` under its template skill id.
import type { BotTemplateSkill } from '../bot-templates'
import { SKILL as BUG_REPRODUCTION } from './bug-reproduction'
import { SKILL as CI_FAILURE_TRIAGE } from './ci-failure-triage'
import { SKILL as DEPENDENCY_UPGRADE } from './dependency-upgrade'
import { SKILL as FEEDBACK_THEMES } from './feedback-themes'
import { SKILL as INCIDENT_TIMELINE } from './incident-timeline'
import { SKILL as ISSUE_TRIAGE } from './issue-triage'
import { SKILL as PR_REVIEW_CHECKLIST } from './pr-review-checklist'
import { SKILL as RELEASE_NOTES_STYLE } from './release-notes-style'
import { SKILL as RELEASE_READINESS } from './release-readiness'
import { SKILL as SECURITY_CHECKLIST } from './security-checklist'
import { SKILL as SPEC_FORMAT } from './spec-format'
import { SKILL as STATUS_BRIEF } from './status-brief'
import { SKILL as WORKSPACE_HYGIENE } from './workspace-hygiene'

/** Full markdown of each built-in skill a template can bring along. */
export const BOT_TEMPLATE_SKILL_TEXTS: Record<BotTemplateSkill, string> = {
  'bug-reproduction': BUG_REPRODUCTION,
  'ci-failure-triage': CI_FAILURE_TRIAGE,
  'dependency-upgrade': DEPENDENCY_UPGRADE,
  'feedback-themes': FEEDBACK_THEMES,
  'incident-timeline': INCIDENT_TIMELINE,
  'issue-triage': ISSUE_TRIAGE,
  'pr-review-checklist': PR_REVIEW_CHECKLIST,
  'release-notes-style': RELEASE_NOTES_STYLE,
  'release-readiness': RELEASE_READINESS,
  'security-checklist': SECURITY_CHECKLIST,
  'spec-format': SPEC_FORMAT,
  'status-brief': STATUS_BRIEF,
  'workspace-hygiene': WORKSPACE_HYGIENE
}