import type { PluginMarketEntry, PluginMarketReadModel, PluginMarketSource } from "@tarness/client-contract";

const DSH_PLUGINS: PluginMarketEntry[] = [
  {
    name: "@dsh/plugin-github-sync",
    title: "GitHub 仓库同步",
    description: "同步仓库 Issue、Pull Request 与代码审查状态，在会话中直接查看和跟进开发任务。",
    author: "dsh.so",
    version: "1.4.2",
    category: "代码开发",
    labels: ["install-verified", "official"],
    sourceKind: "npm",
    source: "dsh",
    installed: false,
    downloads: 18420,
    official: true,
  },
  {
    name: "@dsh/plugin-doc-toolkit",
    title: "办公文档工具集",
    description: "为 Word、Excel、PPT 与 PDF 提供统一的读取、生成、转换与批量处理能力。",
    author: "dsh.so",
    version: "2.1.0",
    category: "办公效率",
    labels: ["install-verified"],
    sourceKind: "npm",
    source: "dsh",
    installed: true,
    downloads: 12930,
  },
  {
    name: "@dsh/plugin-design-inspect",
    title: "界面设计审查",
    description: "检查设计系统、配色对比度、间距规范，并生成可执行的界面优化建议。",
    author: "community",
    version: "0.9.8",
    category: "视觉设计",
    labels: [],
    sourceKind: "npm",
    source: "dsh",
    installed: false,
    downloads: 8640,
  },
  {
    name: "@dsh/plugin-database-ops",
    title: "数据库运维助手",
    description: "支持 PostgreSQL、MySQL 与 MongoDB 的结构检查、慢查询分析与安全迁移。",
    author: "community",
    version: "1.2.6",
    category: "数据与运维",
    labels: ["install-verified"],
    sourceKind: "npm",
    source: "dsh",
    installed: false,
    downloads: 7410,
  },
  {
    name: "@dsh/plugin-browser-automation",
    title: "浏览器自动化",
    description: "驱动本机浏览器完成页面采集、表单填写与流程回归测试。",
    author: "dsh.so",
    version: "1.8.0",
    category: "自动化",
    labels: ["install-verified", "official"],
    sourceKind: "npm",
    source: "dsh",
    installed: false,
    downloads: 15220,
    official: true,
  },
  {
    name: "@dsh/plugin-api-debugger",
    title: "接口调试面板",
    description: "解析 OpenAPI 与接口定义，生成请求示例并定位跨域、鉴权与超时问题。",
    author: "community",
    version: "0.7.4",
    category: "代码开发",
    labels: [],
    sourceKind: "npm",
    source: "dsh",
    installed: false,
    downloads: 4980,
  },
];

const CLAWHUB_PLUGINS: PluginMarketEntry[] = [
  {
    name: "@openclaw/discord",
    title: "Discord",
    description: "将 Discord 频道、线程与消息接入智能工作流，支持富文本回复与附件处理。",
    author: "openclaw",
    version: "2026.9.2",
    category: "communication",
    labels: ["official"],
    sourceKind: "npm",
    source: "clawhub",
    family: "code-plugin",
    installed: false,
    downloads: 46210,
    official: true,
  },
  {
    name: "@openclaw/copilot",
    title: "GitHub Copilot",
    description: "通过 GitHub Copilot SDK 接入代码补全与仓库问答能力。",
    author: "openclaw",
    version: "2026.8.1",
    category: "developer-tools",
    labels: ["official"],
    sourceKind: "npm",
    source: "clawhub",
    family: "code-plugin",
    installed: false,
    downloads: 28740,
    official: true,
  },
  {
    name: "@openclaw/diagnostics-otel",
    title: "OpenTelemetry 诊断",
    description: "将运行日志与指标导出到 OpenTelemetry 收集器，便于统一观测。",
    author: "openclaw",
    version: "2026.7.4",
    category: "observability",
    labels: ["official"],
    sourceKind: "npm",
    source: "clawhub",
    family: "bundle-plugin",
    installed: false,
    downloads: 9200,
    official: true,
  },
  {
    name: "community-notes-sync",
    title: "笔记同步",
    description: "在多个笔记空间之间同步 Markdown 文档，支持冲突检测与增量更新。",
    author: "steipete",
    version: "1.3.0",
    category: "productivity",
    labels: [],
    sourceKind: "npm",
    source: "clawhub",
    family: "code-plugin",
    installed: false,
    downloads: 5120,
  },
  {
    name: "@openclaw/tokenjuice",
    title: "TokenJuice",
    description: "压缩冗长的命令与终端输出，降低上下文占用并保留关键错误信息。",
    author: "openclaw",
    version: "2026.6.0",
    category: "developer-tools",
    labels: ["official"],
    sourceKind: "npm",
    source: "clawhub",
    family: "bundle-plugin",
    installed: false,
    downloads: 17380,
    official: true,
  },
  {
    name: "calendar-planner",
    title: "日程规划",
    description: "读取日历事件并生成每日计划摘要，支持时区换算与冲突提醒。",
    author: "clawhub-community",
    version: "0.8.2",
    category: "productivity",
    labels: [],
    sourceKind: "npm",
    source: "clawhub",
    family: "code-plugin",
    installed: false,
    downloads: 3640,
  },
];

export function getPreviewPluginMarket(
  source: PluginMarketSource,
  query = "",
  category = "all",
): PluginMarketReadModel {
  const all = source === "clawhub" ? CLAWHUB_PLUGINS : DSH_PLUGINS;
  const keyword = query.trim().toLocaleLowerCase();
  const filtered = all.filter((plugin) => {
    if (category !== "all" && plugin.category !== category) return false;
    if (keyword.length === 0) return true;
    return [plugin.name, plugin.title, plugin.description, plugin.author, plugin.category, ...plugin.labels]
      .filter((value): value is string => typeof value === "string")
      .join(" ")
      .toLocaleLowerCase()
      .includes(keyword);
  });
  const categories = new Map<string, number>();
  for (const plugin of all) {
    if (typeof plugin.category === "string" && plugin.category.length > 0) {
      categories.set(plugin.category, (categories.get(plugin.category) ?? 0) + 1);
    }
  }
  return {
    source: source === "clawhub" ? "ClawHub 插件市场" : "DSH.SO 安装验证与安全审计插件市场",
    sourceId: source,
    sourceUrl: source === "clawhub" ? "https://clawhub.ai/api/v1/plugins" : "https://cdn.dsh.so/market/index.json",
    plugins: filtered,
    total: filtered.length,
    totalKind: "exact",
    categories: [...categories.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)),
    page: 1,
    pageSize: 12,
    warnings: [],
    generatedAt: new Date().toISOString(),
  };
}