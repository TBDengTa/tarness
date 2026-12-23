/**
 * Bot 的「驱动 Agent」选项：直接使用 Orca 官方内置 Agent 列表（`bots/orca/bot-agents.ts`），
 * 编辑器里用下拉选择，不再手填任意字符串。
 */
import { ORCA_BOT_AGENTS, ORCA_BOT_AGENT_NAMES, type OrcaBotAgent } from "./orca/bot-agents";

/** 新 Bot 的默认驱动 Agent（Orca 新 Bot 优先级第一位：Claude Code）。 */
export const DEFAULT_BOT_AGENT: OrcaBotAgent = "claude";

/** 早期版本写入的 `claude-code` 等旧标识 → 对应的内置 Agent id。 */
const LEGACY_AGENT_ALIASES: Readonly<Record<string, OrcaBotAgent>> = {
  "claude-code": "claude",
};

export interface BotAgentOption {
  readonly id: OrcaBotAgent;
  readonly label: string;
}

export const BOT_AGENT_OPTIONS: readonly BotAgentOption[] = ORCA_BOT_AGENTS.map((id) => ({
  id,
  label: ORCA_BOT_AGENT_NAMES[id],
}));

export function isBuiltinBotAgent(agent: string): agent is OrcaBotAgent {
  return (ORCA_BOT_AGENTS as readonly string[]).includes(agent);
}

/** 内置 Agent 显示产品名；旧标识按别名映射，未知值原样返回。 */
export function botAgentLabel(agent: string): string {
  const alias = LEGACY_AGENT_ALIASES[agent];
  const id = alias ?? agent;
  return isBuiltinBotAgent(id) ? ORCA_BOT_AGENT_NAMES[id] : agent;
}