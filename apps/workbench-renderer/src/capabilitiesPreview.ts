/**
 * Preview-only MCP / Slash catalog, ported from
 * ui_reference/ver1/assets/js/mock-data.js. Used by the capabilities page
 * until Host exposes matching read models (Slash) or for MCP demo stories.
 */

export type McpStatus = "connected" | "reconnecting" | "disabled" | "error";

import type { McpCatalogEntry } from "@tarness/client-contract";
import { isZh } from "./i18n";

export type PreviewMcp = {
  instructions?: boolean;
  name: string;
  transport: string;
  status: McpStatus;
  tools: number;
  resources: number;
  prompts: number;
  last: string;
};

export type PreviewSlash = {
  name: string;
  desc: string;
  src: string;
  args: string;
  ok: boolean;
};

export function createPreviewMcp(zh = isZh()): PreviewMcp[] {
  return [
    { name: "filesystem", transport: "stdio", status: "connected", tools: 12, resources: 0, prompts: 0, last: "2m ago" },
    { name: "github", transport: "http · :38412", status: "connected", tools: 26, resources: 4, prompts: 2, last: "38s ago" },
    { name: "playwright", transport: "stdio", status: "reconnecting", tools: 18, resources: 0, prompts: 0, last: zh ? "失败 3 次" : "3 failures" },
    { name: "sqlite-sessions", transport: "stdio", status: "disabled", tools: 7, resources: 2, prompts: 0, last: "—" },
  ];
}

export function createPreviewMcpCatalog(zh = isZh()): McpCatalogEntry[] {
  return [
    {
      id: "memory",
      label: zh ? "记忆图谱" : "Memory graph",
      description: zh ? "基于知识图谱的长期记忆服务，保存实体、关系与对话上下文。" : "Knowledge graph memory service for entities, relations and conversation context.",
      category: zh ? "存储" : "Storage",
      packageName: "@modelcontextprotocol/server-memory",
      transport: "stdio",
      fields: [],
      requirement: zh ? "需要 Node.js 运行时" : "Requires Node.js runtime",
      installed: false,
    },
    {
      id: "filesystem",
      label: zh ? "本地文件系统" : "Local filesystem",
      description: zh ? "安全访问指定目录下的文件，提供读写、搜索与目录浏览能力。" : "Scoped access to local directories for reading, writing, searching and listing files.",
      category: zh ? "文件" : "Files",
      packageName: "@modelcontextprotocol/server-filesystem",
      transport: "stdio",
      fields: [],
      requirement: zh ? "需要指定工作目录" : "Requires a working directory",
      installed: true,
    },
    {
      id: "github",
      label: "GitHub",
      description: zh ? "查询仓库、Issue、Pull Request 与代码搜索，支持代码协作流程。" : "Query repositories, issues, pull requests and code search for collaboration workflows.",
      category: zh ? "开发" : "Developer",
      packageName: "@modelcontextprotocol/server-github",
      transport: "stdio",
      fields: [
        { key: "token", label: "Personal Access Token", required: true, secret: true, placeholder: "ghp_••••••••" },
      ],
      requirement: zh ? "需要 GitHub 访问令牌" : "Requires a GitHub access token",
      installed: false,
    },
    {
      id: "postgres",
      label: "PostgreSQL",
      description: zh ? "连接 PostgreSQL 数据库，执行只读查询并查看表结构。" : "Connect to PostgreSQL for read-only queries and schema inspection.",
      category: zh ? "数据库" : "Database",
      packageName: "@modelcontextprotocol/server-postgres",
      transport: "stdio",
      fields: [
        { key: "connectionString", label: zh ? "连接字符串" : "Connection string", required: true, secret: true, placeholder: "postgresql://..." },
      ],
      requirement: zh ? "需要数据库连接权限" : "Requires database connection access",
      installed: false,
    },
  ];
}

export function createPreviewSlashCommands(zh = isZh()): PreviewSlash[] {
  const builtin = zh ? "内置" : "Built-in";
  return [
    { name: "/compact", desc: zh ? "立即压缩当前会话上下文" : "Compact the current session context now", src: builtin, args: "[focus?]", ok: true },
    { name: "/review", desc: zh ? "对当前 Changes 发起代码审查" : "Start a code review on current Changes", src: builtin, args: "[path?]", ok: true },
    { name: "/test", desc: zh ? "运行测试并汇总失败详情" : "Run tests and summarize failure details", src: builtin, args: "[suite?]", ok: true },
    { name: "/upstream-sync", desc: zh ? "执行上游同步流程" : "Run the upstream sync workflow", src: "Skill", args: "<tag>", ok: true },
    { name: "/graph", desc: zh ? "生成代码审查依赖图" : "Generate a code review dependency graph", src: "Skill", args: "[entry?]", ok: true },
    { name: "/worktree-new", desc: zh ? "在新 Worktree 中开始对话" : "Start a conversation in a new worktree", src: "Plugin", args: "<branch>", ok: true },
    { name: "/handoff", desc: zh ? "在后台生成当前会话的交接摘要" : "Summarize this session in the background", src: builtin, args: "", ok: true },
    { name: "/doctor", desc: zh ? "打开诊断中心" : "Open Diagnostics", src: builtin, args: "", ok: true },
  ];
}
