/**
 * Bots 顶栏：沿用对话顶栏（AppTopbar）的面包屑样式与菜单——
 * 项目 › 分支 › Bot，右侧是窗口/刷新/新建/编辑/主题/主页动作。
 * 项目面包屑同时是「把 Bot 连接到项目」的入口：选中某个项目即把 `projectId` 写进 Bot 定义。
 */

import { useState } from "react";
import type { BotSummaryView, StudioClient, WorkspaceId, WorkspaceRecord } from "@tarness/client-contract";
import { useGitSummary } from "../git/useGitSummary";
import { Icon, type IconName } from "../icons";
import { IconButton } from "../ui/IconButton";
import { useI18n } from "../i18n";
import { MenuItem } from "../menus";
import { CrumbMenu } from "../workbench/menus";
import { BotAvatar } from "./BotChatParts";

export interface BotsTopbarProps {
  readonly client?: StudioClient | null;
  readonly bot: BotSummaryView | null;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly activeWorkspaceId?: WorkspaceId;
  readonly projectBusy: boolean;
  readonly loading: boolean;
  readonly windowOpen: boolean;
  readonly canFloat: boolean;
  readonly clientReady: boolean;
  readonly theme?: "light" | "dark";
  readonly onToggleTheme?: () => void;
  readonly onHome?: () => void;
  readonly onOpenGit?: () => void;
  readonly onBindProject: (bot: BotSummaryView, projectId: string | null) => void;
  readonly onNewBot: () => void;
  readonly onEditBot: (bot: BotSummaryView) => void;
  readonly onOpenWindow: (bot: BotSummaryView) => void;
  readonly onRefresh: () => void;
  readonly onDeleteBot: (bot: BotSummaryView) => void;
}

function BotsBranchCrumb({ client, workspaceId, openMenu, onToggle, onOpenGit }: {
  readonly client: StudioClient;
  readonly workspaceId: WorkspaceId;
  readonly openMenu: string | null;
  readonly onToggle: (id: string | null) => void;
  readonly onOpenGit?: () => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { repository, error } = useGitSummary(client, workspaceId);
  const changesLabel = zh ? "在对话里查看变更" : "View changes in chat";
  const branch = repository?.branch ?? (repository?.detached === true ? "detached HEAD" : "—");
  let meta = error ?? (zh ? "不可用" : "Unavailable");
  if (repository?.isRepository === true) {
    meta = `${repository.changedFiles} ${zh ? "处未提交" : "uncommitted"} · ↑${repository.ahead} ↓${repository.behind}`;
  }
  return (
    <CrumbMenu
      id="bots-branch"
      openId={openMenu}
      onToggle={onToggle}
      tip={zh ? "分支" : "Branch"}
      menu={(
        <>
          <div className="branch-menu-head">
            <div className="bmh-title"><Icon name="branch" extra="sm" /><b>{branch}</b></div>
            <div className="bmh-meta">{meta}</div>
          </div>
          {onOpenGit === undefined ? null : (
            <MenuItem icon="diff" onClick={() => { onToggle(null); onOpenGit(); }}>{changesLabel}</MenuItem>
          )}
        </>
      )}
    >
      <Icon name="branch" extra="sm" />
      <span className="crumb-label crumb-branch-label" data-tip={branch}>{branch}</span>
    </CrumbMenu>
  );
}

export function BotsTopbar({
  client,
  bot,
  workspaces,
  activeWorkspaceId,
  projectBusy,
  loading,
  windowOpen,
  canFloat,
  clientReady,
  theme,
  onToggleTheme,
  onHome,
  onOpenGit,
  onBindProject,
  onNewBot,
  onEditBot,
  onOpenWindow,
  onRefresh,
  onDeleteBot,
}: BotsTopbarProps) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (zhText: string, enText: string) => (zh ? zhText : enText);
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  const boundId = bot?.projectId ?? "";
  const boundWorkspace = boundId === "" ? undefined : workspaces.find((workspace) => workspace.workspaceId === boundId);
  const activeWorkspace = activeWorkspaceId === undefined ? undefined : workspaces.find((workspace) => workspace.workspaceId === activeWorkspaceId);
  const projectName = boundId !== "" ? boundWorkspace?.name ?? boundId : activeWorkspace?.name ?? copy("当前项目", "Active project");
  const projectTip = boundId !== ""
    ? copy(`已连接项目：${projectName}`, `Connected project: ${projectName}`)
    : copy(`未绑定项目，跟随当前项目：${projectName}`, `Not bound — follows the active project: ${projectName}`);
  const branchWorkspaceId: WorkspaceId | undefined = boundId !== "" ? (boundId as WorkspaceId) : activeWorkspaceId;

  const projectMenu = (
    <>
      <div className="menu-label">{bot === null ? copy("项目", "Projects") : copy("把 Bot 连接到项目", "Connect this bot to a project")}</div>
      {workspaces.length === 0 ? <div className="menu-label">{copy("还没有项目", "No projects yet")}</div> : null}
      {workspaces.map((workspace) => {
        const isBound = bot !== null && boundId === workspace.workspaceId;
        const isActive = workspace.workspaceId === activeWorkspaceId;
        return (
          <MenuItem
            key={workspace.workspaceId}
            icon="folder"
            current={isBound}
            {...(isActive ? { hint: copy("当前", "Active") } : {})}
            disabled={bot === null || projectBusy}
            onClick={() => {
              setOpenMenu(null);
              if (bot !== null) onBindProject(bot, workspace.workspaceId);
            }}
          >
            {workspace.name}
          </MenuItem>
        );
      })}
      {bot !== null && boundId !== "" ? (
        <>
          <div className="menu-sep" />
          <MenuItem
            icon="x"
            disabled={projectBusy}
            onClick={() => {
              setOpenMenu(null);
              onBindProject(bot, null);
            }}
          >
            {copy("解除项目绑定（跟随当前项目）", "Unbind project (follow the active project)")}
          </MenuItem>
        </>
      ) : null}
    </>
  );

  const windowLabel = windowOpen ? copy("聚焦独立窗口", "Focus bot window") : copy("在独立窗口中打开", "Open in separate window");
  const botMenu = bot === null ? (
    <MenuItem icon="plus" disabled={!clientReady} onClick={() => { setOpenMenu(null); onNewBot(); }}>{copy("新建 Bot", "New bot")}</MenuItem>
  ) : (
    <>
      <MenuItem icon="pencil" onClick={() => { setOpenMenu(null); onEditBot(bot); }}>{copy("编辑 Bot", "Edit bot")}</MenuItem>
      <MenuItem
        icon="external"
        disabled={!canFloat}
        onClick={() => { setOpenMenu(null); onOpenWindow(bot); }}
      >
        {windowLabel}
      </MenuItem>
      <MenuItem icon="refresh" disabled={loading} onClick={() => { setOpenMenu(null); onRefresh(); }}>{copy("刷新", "Refresh")}</MenuItem>
      <div className="menu-sep" />
      <MenuItem icon="trash" danger onClick={() => { setOpenMenu(null); onDeleteBot(bot); }}>{copy("删除 Bot", "Delete bot")}</MenuItem>
    </>
  );

  const footerIcon: IconName = theme === "dark" ? "moon" : "light";
  const branchOpenGit = onOpenGit === undefined ? {} : { onOpenGit };

  return (
    <header className="topbar bots-topbar" aria-label={copy("Bots 顶栏", "Bots bar")}>
      <div className="tb-left">
        <nav className="tb-crumb" aria-label={copy("当前位置", "Current location")}>
          <CrumbMenu
            id="bots-project"
            openId={openMenu}
            onToggle={setOpenMenu}
            tip={projectTip}
            menu={projectMenu}
          >
            <Icon name="folder-open" extra="sm" />
            <span className="crumb-label crumb-project-label" data-tip={projectTip}>{projectName}</span>
            <Icon name="chevron-d" extra="sm crumb-chevron crumb-project-chevron" />
          </CrumbMenu>
          <span className="crumb-sep" aria-hidden="true">›</span>
          {client !== null && client !== undefined && branchWorkspaceId !== undefined
            ? <BotsBranchCrumb client={client} workspaceId={branchWorkspaceId} openMenu={openMenu} onToggle={setOpenMenu} {...branchOpenGit} />
            : (
              <span className="crumb-menu">
                <span className="crumb-item" data-tip={copy("还没有可用的项目", "No project yet")}>
                  <Icon name="branch" extra="sm" />
                  <span className="crumb-label crumb-branch-label">—</span>
                </span>
              </span>
            )}
          <span className="crumb-sep" aria-hidden="true">›</span>
          <CrumbMenu
            id="bots-bot"
            openId={openMenu}
            onToggle={setOpenMenu}
            tip={copy("Bot", "Bot")}
            current
            menu={botMenu}
          >
            {bot === null ? <Icon name="bot" extra="sm" /> : <BotAvatar id={bot.id} mascot={bot.mascot} size="sm" />}
            <span className="ellipsis" data-tip={bot?.name ?? "Bots"}>{bot?.name ?? "Bots"}</span>
            <Icon name="chevron-d" extra="sm crumb-chevron" />
          </CrumbMenu>
        </nav>
      </div>
      <div className="tb-right">
        <IconButton
          icon="external"
          label={windowLabel}
          data-tip={windowLabel}
          aria-pressed={windowOpen}
          disabled={bot === null || !canFloat}
          onClick={() => { if (bot !== null) onOpenWindow(bot); }}
        />
        <IconButton icon="refresh" label={copy("刷新", "Refresh")} data-tip={copy("刷新", "Refresh")} disabled={loading || !clientReady} onClick={onRefresh} />
        <IconButton icon="plus" label={copy("新建 Bot", "New bot")} data-tip={copy("新建 Bot", "New bot")} disabled={!clientReady} onClick={onNewBot} />
        {bot === null ? null : (
          <IconButton icon="pencil" label={copy("编辑 Bot", "Edit bot")} data-tip={copy("编辑 Bot", "Edit bot")} onClick={() => onEditBot(bot)} />
        )}
        {onToggleTheme === undefined ? null : (
          <IconButton icon={footerIcon} label={copy("切换主题", "Toggle theme")} data-tip={copy("主题", "Theme")} onClick={onToggleTheme} />
        )}
        {onHome === undefined ? null : (
          <IconButton icon="home" label={copy("主页", "Home")} data-tip={copy("主页", "Home")} onClick={onHome} />
        )}
      </div>
    </header>
  );
}