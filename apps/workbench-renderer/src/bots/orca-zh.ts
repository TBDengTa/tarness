/**
 * 中文文案层：Orca 官方模板目录（`./orca`，原样 vendor 自 stablyai/orca，MIT）在中文界面下
 * 显示的中文名称、简介、首次对话、关注/负责/汇报、示例、日程与事件名，以及 13 个自带技能的
 * 中文说明与中文 Markdown（`./orca-zh-skills`）。不修改 vendored 源码，英文界面直接用原文。
 */
import {
  BOT_TEMPLATE_SKILL_LINES,
  type BotTemplate,
  type BotTemplateSkill,
} from './orca'

export interface BotTemplateZhSchedule {
  readonly when: string
  readonly what: string
}

export interface BotTemplateZhOverlay {
  readonly name: string
  readonly line: string
  readonly firstChat: string
  readonly watches: string
  readonly does: string
  readonly reports: string
  readonly needsSetup?: string
  readonly example: readonly [string, string]
  readonly schedules?: Readonly<Record<string, BotTemplateZhSchedule>>
  /** event id → 中文事件名（冒号用全角「：」，格式为「触发时机：动作」）。 */
  readonly events?: Readonly<Record<string, string>>
}

export const BOT_TEMPLATE_ZH: Readonly<Record<string, BotTemplateZhOverlay>> = {
  // ---------- 编码 ----------
  'pr-review': {
    name: 'PR 审查',
    line: '审查请你评审的 Pull Request，并列出有风险的改动。',
    firstChat:
      '先问你要覆盖哪些仓库，然后审查正等你评审的开放 PR，把发现的问题连同行号和文件贴在这里。在你同意之前，它不会去 GitHub 上评论。',
    watches: '你选定的仓库里正等你评审的 Pull Request',
    does: '逐一审查，列明有风险的改动和缺失的测试，附上文件与行号。',
    reports: '收到评审请求时，在这里汇报',
    example: ['#4121：重试计数器从不重置，第二次故障时重试会直接停摆。', '新增的超时路径没有测试覆盖。'],
    events: { 'review-requested': '有人请你评审 Pull Request 时：完成评审并贴到这里' },
  },
  'bug-investigation': {
    name: '缺陷调查',
    line: '复现已报告的缺陷，并找出问题从哪开始。',
    firstChat:
      '给它一份缺陷报告或 issue 链接。它会在新工作区里启动一个 Agent，先写下复现步骤，再报告原因。只有你同意后，它才会动手修复。',
    watches: '你交给它的缺陷报告，以及分配给你的 Linear 任务',
    does: '在新工作区里复现缺陷、定位起点，并给出修复方案。',
    reports: '拿到复现步骤和原因时，在这里汇报',
    example: ['在 Windows 上复现了 ORC-640：粘贴没有换行符的文本时最后一行会丢失。', '原因：粘贴结束标记比最后一个数据块先发出。要开始修复吗？'],
    events: { 'linear-assigned': '有 Linear 任务分配给你时：调查它' },
  },
  'dependency-updates': {
    name: '依赖更新',
    line: '检查过期和有漏洞的依赖包，并提出升级建议。',
    firstChat: '列出你选定仓库里过期和有漏洞的依赖包，最紧急的排最前。你同意后，Agent 会按分组逐个开 Pull Request。',
    watches: '你选定的仓库中的依赖包',
    does: '列出安全公告和过期依赖，最紧急的排最前；经你同意后每个分组开一个 PR 来升级。',
    reports: '每周一上午 9 点，在这里汇报',
    example: ['1 条安全公告：http-client 6.19 的高危问题已在 6.21 修复。', '4 个次版本升级可以合在一个 Pull Request 里。'],
    schedules: { 'weekly-check': { when: '每周一上午 9 点', what: '新的安全公告和大版本更新' } },
  },
  'unreviewed-work': {
    name: '未验收的 Agent 成果',
    line: '每天一份清单，列出已经完成但还没人看过的 Agent 成果。',
    firstChat:
      '列出 Agent 已完工、但改动你还没审查或还没转成 Pull Request 的工作区。Orca 本来就会提醒你 Agent 在等你；这个模板管的是已经做完的部分。',
    watches: '你的 Orca 工作区',
    does: '列出 Agent 已完工、但没人审查也没开 Pull Request 的工作区。',
    reports: '工作日每天上午 9 点，在这里汇报',
    example: ['mobile-pairing 昨天完成，改动 340 行，没有 Pull Request。', '本周还有 2 个已完成。'],
    schedules: { 'daily-list': { when: '工作日每天上午 9 点', what: '已完成、等待审查的成果' } },
  },
  'workspace-cleanup': {
    name: '工作区清理',
    line: '找出已完成或已废弃的工作区，并询问是否删除。',
    firstChat: '列出 Pull Request 已合并、或者两周没有改动的工作区，附上未提交的改动。只会删除你勾选的那些。',
    watches: '你的 Orca 工作区及其对应的 Pull Request',
    does: '列出已完成或已废弃的工作区，附上未提交的改动；只删除你选中的那些。',
    reports: '每周五下午 4 点，在这里汇报',
    example: ['6 个工作区已完成：它们的 Pull Request 本周已合并。', '2 个文件夹自 10 月 20 日起没有变动。'],
    schedules: { 'weekly-list': { when: '每周五下午 4 点', what: '可以清理的工作区' } },
  },
  'security-check': {
    name: '安全检查',
    line: '检查已合并的改动中是否泄露密钥或有风险代码。',
    firstChat: '审查你选定仓库里上周合并的 Pull Request，列出需要再看一眼的地方，附上文件与行号。',
    watches: '你选定的仓库里已合并的 Pull Request',
    does: '检查其中是否泄露密钥、存在注入、缺少鉴权或不安全的默认设置。',
    reports: '每周一上午 9 点，以及有 PR 合并时，在这里汇报',
    example: ['#4133 把完整请求头写进了日志，包括鉴权 Token。', '本周没有其他问题。'],
    schedules: { 'weekly-review': { when: '每周一上午 9 点', what: '本周合并的改动' } },
    events: { 'pr-merged': '有 Pull Request 合并时：检查它' },
  },

  // ---------- 发布 ----------
  release: {
    name: '发布就绪度',
    line: '跟踪下一个版本被什么卡住。',
    firstChat: '维护一份简短的发布就绪清单：失败的检查、等待评审的 Pull Request、尚未解决的阻塞项。',
    watches: 'Pull Request、检查与工作区',
    does: '维护一份简短的发布就绪清单：失败的检查、等待评审的 Pull Request、未解决的阻塞项。',
    reports: '工作日每天早上，在这里汇报',
    example: ['1.5 被一个失败的检查卡住：#4121 的 typecheck。', '还有两个 Pull Request 等评审：#4108、#4130。'],
    schedules: { 'readiness-list': { when: '工作日每天上午 9 点', what: '就绪清单' } },
  },
  'release-notes': {
    name: '发布说明',
    line: '根据已合并的 Pull Request 起草下一版发布说明。',
    firstChat: '找到上一次发布的 tag，按「新增、修复、变更」三组起草说明。你可以直接在这里修改。',
    watches: '上次发布以来合并的 Pull Request',
    does: '面向用户起草三组发布说明：新增、修复、变更。',
    reports: '你叫它的时候，在这里汇报',
    example: ['1.5 草稿：4 项新增、9 项修复、2 项变更。', '最大变化：Bot 可以共享技能了。'],
  },
  'ci-failures': {
    name: 'CI 失败诊断',
    line: '解释失败的检查，并维护一份不稳定检查的清单。',
    firstChat: '读取最近两周的检查记录，列出不稳定的检查项，然后逐个解释你开放 PR 上失败的检查。只有你同意后它才开始修复。',
    watches: '你选定的仓库里的检查运行',
    does: '区分不稳定检查与真实失败，解释每次失败，并维护一份不稳定检查的清单。',
    reports: '每周一上午 9 点，以及有检查失败时，在这里汇报',
    needsSetup: 'GitHub 暂时还不能按分支过滤失败记录，所以 Bot 会查看仓库里的每一次失败，再跳过无关的。每一次都会消耗一轮对话。',
    example: ['#4130 typecheck：一个导出被改名，漏改了两处调用点。修复只需一个提交。', '本周最不稳定：terminal-resize 测试，30 次里失败 4 次。'],
    schedules: { 'flaky-list': { when: '每周一上午 9 点', what: '不稳定的检查' } },
    events: { 'check-failed': '有检查失败时：判断是不稳定还是真问题' },
  },
  'deploy-watch': {
    name: '部署观察',
    line: '每次部署后贴出改了什么，并标记失败的部署。',
    firstChat: '给你一个自动化地址，供部署工具回调；之后每次部署都会根据这次上线的 Pull Request 做一份摘要。',
    watches: '来自你部署工具的调用',
    does: '根据每次部署上线的 Pull Request 生成摘要，并标记失败。',
    reports: '每次部署后，在这里汇报',
    needsSetup: '没有现成的部署工具连接器：需要你手动把自动化地址填到部署工具里。',
    example: ['生产环境 14:02 部署：5 个 Pull Request，包括 relay 重试修复。', '预发环境部署在 migrate 阶段失败：列已存在。'],
    events: { 'deploy-called': '你的部署工具调用时：总结这次部署' },
  },

  // ---------- 支持 ----------
  support: {
    name: '客服问题分诊',
    line: '维护一份没人回答的问题清单。',
    firstChat: '列出你选定的 Slack 频道里没人回答的问题，附上链接，并标注哪些已经建了 issue。',
    watches: '你选定的 Slack 频道',
    does: '列出没人回答的问题并附链接，标注哪些已有 Linear 任务。',
    reports: '工作日每 2 小时，在这里汇报',
    example: ['上午 11 点以来 #help 里有 3 个新问题。最早的是 SSH 远程连接反复断开，已过 2 小时。', '「能导出 Bot 吗？」已有 SUP-212。'],
    schedules: { unanswered: { when: '工作日 9:00–17:00，每 2 小时', what: '没人回答的问题' } },
  },
  feedback: {
    name: '反馈摘要',
    line: '把反馈整理成每周一次的主题清单。',
    firstChat: '把选定频道里最近一个月的反馈按主题归类，附上数量和原话。',
    watches: 'Slack 反馈频道',
    does: '把反馈按主题归类，附上原话和数量，并关联已有的 Linear 任务。',
    reports: '每周一上午 9 点，在这里汇报',
    example: ['最大主题：Windows 终端里的粘贴问题，7 人反馈，已关联 ORC-640。', '本周新增：3 人希望导出 Bot。'],
    schedules: { 'weekly-themes': { when: '每周一上午 9 点', what: '本周主题' } },
  },
  'bug-intake': {
    name: '缺陷报告录入',
    line: '把 Slack 里的缺陷报告变成带复现步骤的跟踪任务。',
    firstChat: '读取你选定的频道，为每条新的缺陷报告起草一个 issue。只有你批准后它才会提交。',
    watches: '大家报告缺陷的 Slack 频道',
    does: '为每条缺陷报告起草带复现步骤的 Linear 任务；批准后提交。',
    reports: '有缺陷报告时，在这里汇报',
    example: ['已起草：「macOS 27 休眠后终端卡死」，步骤来自讨论串。', '可能与 ORC-702 重复。'],
    events: { 'bug-posted': '有人在缺陷频道发帖时：起草任务' },
  },
  'issue-triage': {
    name: 'GitHub Issue 分诊',
    line: '给新 issue 打标签、找重复项，并追问缺失的信息。',
    firstChat: '过一遍你选定仓库上周的新 issue，在这里给出建议的标签和重复项。',
    watches: '你选定的仓库里的新 issue',
    does: '为每个新 issue 建议标签和重复项，并列出缺失的信息。',
    reports: '有新 issue 创建时，在这里汇报',
    example: ['#2210：bug、windows，与 #2188 重复。', '#2214 没写版本和复现步骤。要追问吗？'],
    events: { 'issue-opened': '有新 issue 创建时：建议标签和重复项' },
  },

  // ---------- 规划 ----------
  briefing: {
    name: '项目周报',
    line: '每周一份你选定项目的简报。',
    firstChat: '写出你选定项目里发生了什么变化、哪里被阻塞、哪些事需要你拍板。',
    watches: 'Linear 项目和 GitHub 仓库',
    does: '写出变化、阻塞项和需要决策的事项。',
    reports: '每周五下午 3 点，在这里汇报',
    example: ['移动端 v2：关闭 6 个 issue，2 个在等设计。', '需要决策：ORC-902，推送权限文案。'],
    schedules: { 'weekly-brief': { when: '每周五下午 3 点', what: '本周简报' } },
  },
  'docs-upkeep': {
    name: '文档维护',
    line: '标记出和已合并代码对不上的文档。',
    firstChat: '阅读上周合并的 Pull Request，列出现在已经写错的文档页面。',
    watches: '已合并的 Pull Request 和你选定仓库里的文档',
    does: '列出与已合并改动不符的文档页面，并指出写错的那一行。',
    reports: '每周三上午 10 点，在这里汇报',
    example: ['docs/remote.md 还写着 SSH 需要重启；#4108 已经删掉了这个要求。', '还有 1 个页面提到了旧的配置名。'],
    schedules: { 'weekly-docs': { when: '每周三上午 10 点', what: '需要更新的文档' } },
  },
  'spec-drafts': {
    name: '方案起草',
    line: '把一次讨论变成一份可以分享的简短方案。',
    firstChat: '给它一个 Slack 讨论串或文档。它会起草一页纸的方案，并就还悬而未决的地方提问。',
    watches: '你交给它的 Slack 讨论串和文档',
    does: '起草一页纸方案：问题、决策、范围、待定问题。',
    reports: '你叫它的时候，在这里汇报',
    example: ['草稿：「Bot 共享 v2」。3 项决策，2 个待定问题。', '已作为文档保存到你的 Google Drive。'],
  },
  'backlog-cleanup': {
    name: '积压清理',
    line: '找出长期无人处理、重复和无归属的 issue。',
    firstChat: '为你选定的团队列出 60 天无人处理、可能重复以及没有负责人的 issue。',
    watches: '你选定团队的 Linear 任务',
    does: '列出陈旧任务、可能重复的任务和无归属任务。',
    reports: '每月 1 日，在这里汇报',
    example: ['8 月以来 14 个 issue 无人处理。', 'ORC-511 和 ORC-688 看起来是同一个 bug。'],
    schedules: { 'monthly-list': { when: '每月 1 日上午 9 点', what: '清理清单' } },
  },

  // ---------- 运维 ----------
  'incident-notes': {
    name: '故障记录',
    line: '在故障频道里维护时间线，并起草复盘。',
    firstChat: '跟踪你选定的故障频道及其讨论串，维护带时间戳的时间线，结束后起草一份不带指责的复盘。',
    watches: '你选定的故障频道及其讨论串',
    does: '维护带时间戳的时间线，结束后起草不带指责的复盘。',
    reports: '故障期间和故障结束后，在这里汇报',
    example: ['14:02 告警触发；14:09 开始回滚；14:21 错误率恢复正常。', '复盘草稿已就绪。'],
    events: { 'incident-posted': '有人在故障频道发帖时：记入时间线' },
  },
  'oncall-handoff': {
    name: '值班交接',
    line: '每周汇总告警、故障和未关闭的跟进事项。',
    firstChat: '读取你上周的告警频道和故障任务，写出交接摘要。',
    watches: '你的告警频道和故障任务',
    does: '汇总本周的告警与故障，列出未关闭的跟进事项。',
    reports: '每周五下午 4 点，在这里汇报',
    needsSetup: '没有寻呼工具连接器：它只能读到发布在 Slack 里的告警。',
    example: ['12 条告警，2 次故障。cell-3 的磁盘告警触发了 5 次。', '还有 3 项跟进未关闭。'],
    schedules: { 'weekly-handoff': { when: '每周五下午 4 点', what: '交接班' } },
  },

  // ---------- 个人 ----------
  followup: {
    name: '待回复提醒',
    line: '提醒你还有哪些消息没回。',
    firstChat: '在 Slack 讨论串和 issue 评论里，找出别人问你还没回的问题，以及你说过要做的事。',
    watches: 'Slack 讨论串和 Linear 评论',
    does: '找出别人问你还没回的问题，以及你答应过要做的事。',
    reports: '每天下午 4 点，在这里汇报',
    example: ['两天前你在 #design 跟同事说「我明天看看」。', '昨天 ORC-881 里有个问题在等你回答。'],
    schedules: { 'daily-owed': { when: '每天下午 4 点', what: '你还欠的回复' } },
  },
  standup: {
    name: '每日站会记录',
    line: '昨天你和你的 Agent 做了什么，今天要做什么。',
    firstChat: '根据你的工作区、已合并的 Pull Request 和流转过的任务，写出昨天的记录。你复制到团队平时看的地方就行。',
    watches: '你的工作区、Pull Request 和任务',
    does: '写出昨天的记录和今天的计划。',
    reports: '工作日每天上午 9 点，在这里汇报',
    example: ['昨天：合并了 #4121（relay 重试）。Agent 完成了 2 个工作区。', '今天：ORC-702，评审 #4130。'],
    schedules: { 'daily-notes': { when: '工作日每天上午 9 点', what: '站会记录' } },
  },
  'email-digest': {
    name: '邮件摘要',
    line: '每天两次，列出需要你回复的邮件。',
    firstChat: '读取今天的收件箱，列出需要你回复的邮件，最新的排最前。它从不发邮件。',
    watches: '你的收件箱',
    does: '列出需要你回复的邮件，最新的排最前。从不发送邮件。',
    reports: '工作日每天上午 9 点和下午 2 点，在这里汇报',
    example: ['2 封需要回复：安全评审日期，以及一张发票的问题。', '跳过了 14 封订阅邮件。'],
    schedules: {
      morning: { when: '工作日每天上午 9 点', what: '需要你处理的邮件' },
      afternoon: { when: '工作日每天下午 2 点', what: '需要你处理的邮件' },
    },
  },
  'meeting-prep': {
    name: '会议准备',
    line: '每个会议开始前，准备好它相关的任务、Pull Request 和文档。',
    firstChat: '查看今天的日程，为每个会议写一份简短的准备笔记。',
    watches: '你的日历',
    does: '在每个会议前列出相关的任务、Pull Request 和文档。',
    reports: '每个会议开始前，在这里汇报',
    example: ['11 点移动端同步会：ORC-902 需要拍板；#4130 在等你。', '文档：「推送权限文案」。'],
    events: { 'meeting-soon': '会议开始前 15 分钟：准备笔记' },
  },
}

/** 13 个自带技能的中文名（模板详情「自带内容」里跟在技能标识后的展示用）。 */
export const BOT_TEMPLATE_SKILL_TITLES_ZH: Readonly<Record<BotTemplateSkill, string>> = {
  'pr-review-checklist': 'PR 审查清单',
  'bug-reproduction': '缺陷复现',
  'ci-failure-triage': 'CI 失败分诊',
  'release-readiness': '发布就绪清单',
  'release-notes-style': '发布说明写法',
  'dependency-upgrade': '依赖升级',
  'security-checklist': '安全检查清单',
  'issue-triage': 'Issue 分诊',
  'feedback-themes': '反馈主题归类',
  'status-brief': '进展简报',
  'spec-format': '一页纸方案格式',
  'incident-timeline': '故障时间线',
  'workspace-hygiene': '工作区卫生',
}

/** 13 个自带技能的中文一句话说明（模板详情「自带内容」里展示）。 */
export const BOT_TEMPLATE_SKILL_LINES_ZH: Readonly<Record<BotTemplateSkill, string>> = {
  'pr-review-checklist': '通读 diff，检查行为变化、缺失的测试和有风险的改动；每条发现都指明位置。',
  'bug-reproduction': '先写下能稳定复现缺陷的确切步骤，再去查原因。',
  'ci-failure-triage': '区分不稳定检查、真实失败和基础设施故障，并找出是从哪个提交开始的。',
  'release-readiness': '哪些问题在阻塞发布，以及怎么列出来：检查、评审、未解决的阻塞项。',
  'release-notes-style': '面向用户的说明：新增、修复、变更；不写重构和内部代号。',
  'dependency-upgrade': '一次升级一组，先读更新日志、跑测试，每组一个 Pull Request。',
  'security-checklist': '改动里要重点留意的风险：密钥、注入、鉴权检查和不安全的默认设置。',
  'issue-triage': '打标签、找重复项，并在一条评论里追问缺失的复现信息。',
  'feedback-themes': '把反馈归类成主题，附上数量和简短原话；关联已有的 issue。',
  'status-brief': '变化、阻塞、需要决策：十行以内的简报。',
  'spec-format': '一页纸方案：问题、决策、范围、待定问题。',
  'incident-timeline': '维护带时间戳的时间线，然后起草不带指责的复盘。',
  'workspace-hygiene': '工作区何时算完成或废弃，以及删除前要检查什么。',
}

/** 中文界面下的模板：文案全部换成中文，id/skills/connectors/rrule 等标识保持不变。 */
export function localizeBotTemplate(template: BotTemplate, zh: boolean): BotTemplate {
  if (!zh) return template
  const overlay = BOT_TEMPLATE_ZH[template.id]
  if (overlay === undefined) return template
  return {
    ...template,
    name: overlay.name,
    line: overlay.line,
    firstChat: overlay.firstChat,
    watches: overlay.watches,
    does: overlay.does,
    reports: overlay.reports,
    ...(overlay.needsSetup === undefined ? {} : { needsSetup: overlay.needsSetup }),
    example: overlay.example,
    schedules: template.schedules.map((schedule) => {
      const zhSchedule = overlay.schedules?.[schedule.id]
      return zhSchedule === undefined ? schedule : { ...schedule, when: zhSchedule.when, what: zhSchedule.what }
    }),
    events: template.events.map((event) => {
      const zhName = overlay.events?.[event.id]
      return zhName === undefined ? event : { ...event, name: zhName }
    }),
  }
}

/** 模板自带技能的一句话说明（按界面语言取英文原文或中文）。 */
export function botTemplateSkillLine(skill: BotTemplateSkill, zh: boolean): string {
  return zh ? BOT_TEMPLATE_SKILL_LINES_ZH[skill] : BOT_TEMPLATE_SKILL_LINES[skill]
}

/** 中文事件名按全角冒号「：」拆成「触发时机」与「动作」，对应英文的 botTemplateEventParts。 */
export function zhBotTemplateEventParts(name: string): { trigger: string; action: string | null } {
  const at = name.indexOf('：')
  if (at === -1) return { trigger: name, action: null }
  return { trigger: name.slice(0, at), action: name.slice(at + 1) }
}