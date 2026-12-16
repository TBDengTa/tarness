import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  GitBranchListReadModel,
  GitCommitChangesReadModel,
  GitCommitDiffReadModel,
  GitDiffReadModel,
  GitDiffTarget,
  ForgeAuthReadModel,
  GitLogListReadModel,
  GitRemoteListReadModel,
  GitWorktreeListReadModel,
  StudioClient,
  WorkspaceId,
} from "@tarness/client-contract";

import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { fileTypeOf, iconNameFor, isSensitive } from "../explorer-types";
import { useI18n } from "../i18n";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { DiffDisplayMode } from "../conversation/ChangesPanel";
import { splitDisplayPath } from "../conversation/toolMeta";

import { GitCommitGraph } from "./GitCommitGraph";
import { GitDiffPlaceholder, GitDiffResizer, useGitDiffHeight } from "./GitDiffResizer";
import { DiffReviewPatch } from "../review/DiffReviewPatch";
import { LinearIssuePicker } from "./LinearIssuePicker";
import { PromptDialog, type PromptRequest, type PromptValues } from "../ui/PromptDialog";
import { AnnotationButton, useAnnotationActions } from "../annotations/Annotations";
import { GitMoreActionsMenu } from "./GitMoreActionsMenu";
import { GitPanelSplit } from "./GitPanelSplit";
import { GitTip } from "./GitTip";
import { SelectiveCommitButton } from "../commit/SelectiveCommitLauncher";
import { readGitGraphLayout, writeGitGraphLayout } from "./gitGraphMemory";
import { useGitWorkspace } from "./GitWorkspaceContext";

export { useGitRepository } from "./useGitRepository";

interface PendingPrompt {
  readonly id: number;
  readonly request: PromptRequest;
  readonly resolve: (values: PromptValues | undefined) => void;
}

function statusLabel(index: string, worktree: string, t: (k: string) => string): string {
  if (index === "conflicted" || worktree === "conflicted") return t("git.conflict");
  if (index !== "unmodified" && worktree !== "unmodified") return t("git.stagedAndWorking");
  if (index !== "unmodified") return t("git.staged");
  return worktree === "untracked" ? t("git.untracked") : t("git.workingTree");
}

export function GitStatusPanel({ client, workspaceId, focusPath, focusTarget, focusKey, view, visible = true }: { readonly client: StudioClient; readonly workspaceId?: WorkspaceId; readonly focusPath?: string; readonly focusTarget?: GitDiffTarget; readonly focusKey?: number; readonly view?: "changes" | "history"; readonly visible?: boolean }) {
  const { t, resolvedLanguage } = useI18n();
  const annotationActions = useAnnotationActions();
  const zh = resolvedLanguage === "zh";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const active = visible !== false;
  const { syncRevision } = useExecutionTarget();
  const repositoryHook = useGitWorkspace();
  const repository = repositoryHook.repository;
  const [branches, setBranches] = useState<GitBranchListReadModel>();
  const [worktrees, setWorktrees] = useState<GitWorktreeListReadModel>();
  const [remotes, setRemotes] = useState<GitRemoteListReadModel>();
  const [githubAuth, setGithubAuth] = useState<ForgeAuthReadModel>();
  const [selected, setSelected] = useState<{ path: string; target: GitDiffTarget }>();
  const [diff, setDiff] = useState<GitDiffReadModel>();
  const { draft: commitMessage, setDraft: setCommitMessage, busy, notice, setNotice, activeRequest, execute, executeGithub, cancel: cancelActive } = repositoryHook;
  const [graphLayout, setGraphLayout] = useState(readGitGraphLayout);
  const graphVisible = view ? view === "history" : graphLayout.open;
  const historyActive = active && graphVisible;
  const [diffHeight, setDiffHeight] = useGitDiffHeight();
  const [splitDiff, setSplitDiff] = useState(false);
  const [log, setLog] = useState<GitLogListReadModel>();
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string>();
  const [logLimit, setLogLimit] = useState(80);
  const [selectedCommit, setSelectedCommit] = useState<string>();
  const [commitChanges, setCommitChanges] = useState<GitCommitChangesReadModel>();
  const [changesLoading, setChangesLoading] = useState(false);
  const [selectedCommitPath, setSelectedCommitPath] = useState<string>();
  const [commitDiff, setCommitDiff] = useState<GitCommitDiffReadModel>();
  const detailsGeneration = useRef(0);
  const logGeneration = useRef(0);
  const detailsDirty = useRef(true);
  const logDirty = useRef(true);
  const [prompt, setPrompt] = useState<PendingPrompt | undefined>(undefined);
  const promptRef = useRef<PendingPrompt | undefined>(undefined);
  const promptId = useRef(0);
  const askPrompt = useCallback((request: PromptRequest): Promise<PromptValues | undefined> => {
    return new Promise((resolve) => {
      promptRef.current?.resolve(undefined);
      const pending = { id: ++promptId.current, request, resolve };
      promptRef.current = pending;
      setPrompt(pending);
    });
  }, []);
  const answerPrompt = useCallback((values: PromptValues | undefined) => {
    const pending = promptRef.current;
    promptRef.current = undefined;
    setPrompt(undefined);
    pending?.resolve(values);
  }, []);
  useEffect(() => () => {
    const pending = promptRef.current;
    promptRef.current = undefined;
    pending?.resolve(undefined);
  }, []);

  const refreshDetails = useCallback(async () => {
    const requestGeneration = ++detailsGeneration.current;
    if (workspaceId === undefined) {
      setBranches(undefined);
      setWorktrees(undefined);
      setRemotes(undefined);
      setGithubAuth(undefined);
      return;
    }
    const results = await Promise.allSettled([
      client.query("git.branches.list", { workspaceId }),
      client.query("git.worktrees.list", { workspaceId }),
      client.query("git.remotes.list", { workspaceId }),
      client.query("github.auth.get", { workspaceId }),
    ]);
    if (requestGeneration !== detailsGeneration.current) return;
    if (results[0].status === "fulfilled") setBranches(results[0].value);
    else setBranches(undefined);
    if (results[1].status === "fulfilled") setWorktrees(results[1].value);
    else setWorktrees(undefined);
    if (results[2].status === "fulfilled") setRemotes(results[2].value);
    else setRemotes(undefined);
    if (results[3].status === "fulfilled") setGithubAuth(results[3].value);
    else setGithubAuth(undefined);
  }, [client, workspaceId]);

  const persistGraphLayout = useCallback((next: typeof graphLayout) => {
    setGraphLayout(next);
    writeGitGraphLayout(next);
  }, []);

  const refreshLog = useCallback(async () => {
    const requestGeneration = ++logGeneration.current;
    if (workspaceId === undefined) {
      setLog(undefined);
      setLogError(undefined);
      setLogLoading(false);
      return;
    }
    setLogLoading(true);
    try {
      const value = await client.query("git.log.list", { workspaceId, limit: logLimit });
      if (requestGeneration !== logGeneration.current) return;
      setLog(value);
      setLogError(undefined);
    } catch (cause) {
      if (requestGeneration !== logGeneration.current) return;
      setLogError(hostErrorMessage(cause, zhRef.current ? "无法读取提交历史" : "Cannot read commit history"));
    } finally {
      if (requestGeneration === logGeneration.current) setLogLoading(false);
    }
  }, [client, logLimit, workspaceId]);

  const refreshAll = repositoryHook.refresh;

  useEffect(() => {
    detailsGeneration.current += 1;
    logGeneration.current += 1;
    detailsDirty.current = true;
    logDirty.current = true;
    setBranches(undefined);
    setWorktrees(undefined);
    setRemotes(undefined);
    setGithubAuth(undefined);
    setLog(undefined);
    setLogError(undefined);
    setLogLoading(false);
    setSelected(undefined);
    setDiff(undefined);
    setSelectedCommit(undefined);
    setCommitChanges(undefined);
    setSelectedCommitPath(undefined);
    setCommitDiff(undefined);
  }, [workspaceId]);

  useEffect(() => {
    detailsDirty.current = true;
    logDirty.current = true;
  }, [syncRevision, repositoryHook.revision, repository?.revision, repository?.headOid]);

  useEffect(() => {
    logDirty.current = true;
  }, [logLimit]);

  useEffect(() => {
    if (!active) return;
    if (!detailsDirty.current) return;
    detailsDirty.current = false;
    void refreshDetails();
    return () => { detailsGeneration.current += 1; };
  }, [active, refreshDetails, syncRevision, repositoryHook.revision, repository?.revision]);

  useEffect(() => {
    if (!historyActive || workspaceId === undefined) return;
    if (logDirty.current || log === undefined) {
      logDirty.current = false;
      void refreshLog();
    }
    const unsubscribe = client.subscribe({ scope: "all" }, (event) => {
      if (event.kind === "git.repository.changed" && event.repository.workspaceId === workspaceId) {
        logDirty.current = false;
        void refreshLog();
      }
    });
    return () => {
      logGeneration.current += 1;
      unsubscribe();
    };
  }, [client, historyActive, log === undefined, refreshLog, workspaceId, syncRevision, repositoryHook.revision, repository?.revision, repository?.headOid, logLimit]);

  useEffect(() => {
    if (!active || workspaceId === undefined || selectedCommit === undefined) {
      if (selectedCommit === undefined || workspaceId === undefined) setCommitChanges(undefined);
      return;
    }
    let cancelled = false;
    setChangesLoading(true);
    void client.query("git.commit.changes", { workspaceId, oid: selectedCommit }).then(
      (value) => { if (!cancelled) { setCommitChanges(value); setChangesLoading(false); } },
      (cause) => { if (!cancelled) { setCommitChanges(undefined); setChangesLoading(false); setNotice(hostErrorMessage(cause, zhRef.current ? "无法读取提交文件" : "Cannot read commit files")); } },
    );
    return () => { cancelled = true; };
  }, [active, client, selectedCommit, workspaceId]);

  useEffect(() => {
    if (!active || workspaceId === undefined || selectedCommit === undefined || selectedCommitPath === undefined) {
      if (selectedCommit === undefined || selectedCommitPath === undefined || workspaceId === undefined) setCommitDiff(undefined);
      return;
    }
    let cancelled = false;
    setCommitDiff(undefined);
    void client.query("git.commit.diff", { workspaceId, oid: selectedCommit, path: selectedCommitPath }).then(
      (value) => { if (!cancelled) setCommitDiff(value); },
      (cause) => { if (!cancelled) { setCommitDiff(undefined); setNotice(hostErrorMessage(cause, zhRef.current ? "无法读取提交 Diff" : "Cannot read commit diff")); } },
    );
    return () => { cancelled = true; };
  }, [active, client, selectedCommit, selectedCommitPath, workspaceId]);

  useEffect(() => {
    if (!selected || !repository) return;
    const inWorking = repository.changes.some((change) => change.path === selected.path && change.worktree !== "unmodified");
    const inStaged = repository.changes.some((change) => change.path === selected.path && change.index !== "unmodified");
    if (selected.target === "working" && !inWorking) {
      setSelected(inStaged ? { path: selected.path, target: "staged" } : undefined);
    } else if (selected.target === "staged" && !inStaged) {
      setSelected(inWorking ? { path: selected.path, target: "working" } : undefined);
    }
  }, [repository, selected]);

  useEffect(() => {
    if (workspaceId === undefined || selected === undefined) {
      setDiff(undefined);
      return;
    }
    if (!active) return;
    let cancelled = false;
    setDiff(undefined);
    void client.query("git.diff.get", { workspaceId, path: selected.path, target: selected.target }).then(
      (value) => { if (!cancelled) setDiff(value); },
      (cause) => { if (!cancelled) { setDiff(undefined); setNotice(hostErrorMessage(cause, zhRef.current ? "无法读取 Diff" : "Cannot read diff")); } },
    );
    return () => { cancelled = true; };
  }, [active, client, selected, workspaceId, syncRevision, repositoryHook.revision, repository?.revision]);

  const runAdvanced = async (value: string) => {
    if (!repository) return;
    const cancelLabel = zh ? "取消" : "Cancel";
    const requiredMessage = zh ? "请填写此项" : "This field is required";
    const ask = (request: Omit<PromptRequest, "cancelLabel" | "requiredMessage">): Promise<PromptValues | undefined> =>
      askPrompt({ ...request, cancelLabel, requiredMessage });
    const askText = async (
      title: string,
      label: string,
      options: {
        readonly initialValue?: string;
        readonly hint?: string;
        readonly confirmLabel?: string;
        readonly danger?: boolean;
        readonly validate?: (input: string) => string | undefined;
      } = {},
    ): Promise<string | undefined> => {
      const values = await ask({
        title,
        confirmLabel: options.confirmLabel ?? (zh ? "确定" : "OK"),
        fields: [{
          name: "value",
          label,
          required: true,
          ...(options.initialValue === undefined ? {} : { initialValue: options.initialValue }),
          ...(options.hint === undefined ? {} : { hint: options.hint }),
          ...(options.validate === undefined ? {} : { validate: options.validate }),
        }],
        ...(options.danger ? { danger: true } : {}),
      });
      return values?.value?.trim() || undefined;
    };
    const branchNameError = (input: string): string | undefined =>
      /\s/u.test(input) || input.startsWith("-")
        ? (zh ? "分支名不能包含空格或以 - 开头" : "Branch names cannot contain spaces or start with -")
        : undefined;
    const positiveInt = (input: string | undefined): number | undefined => {
      const parsed = Number(input);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
    };
    const numberField = (label: string) => ({
      name: "number" as const,
      label,
      required: true,
      validate: (input: string) => positiveInt(input) === undefined
        ? (zh ? "请输入正整数" : "Enter a positive whole number")
        : undefined,
    });
    switch (value) {
      case "branch.create": {
        const name = await askText(zh ? "新建并切换分支" : "Create & switch branch", zh ? "新分支名称" : "New branch name", { confirmLabel: zh ? "创建分支" : "Create branch", validate: branchNameError });
        if (name) void execute({ kind: "branch.create", name, checkout: true });
        break;
      }
      case "branch.switch": {
        const localBranches = branches?.branches.filter((item) => !item.remote) ?? [];
        const hint = localBranches.length > 0 ? `${zh ? "本地分支" : "Local branches"}: ${localBranches.map((item) => item.name).join(", ")}` : undefined;
        const name = await askText(zh ? "切换分支" : "Switch branch", zh ? "分支名称" : "Branch name", { initialValue: localBranches.find((item) => !item.current)?.name ?? "", ...(hint === undefined ? {} : { hint }), confirmLabel: zh ? "切换" : "Switch" });
        if (name) void execute({ kind: "branch.switch", name });
        break;
      }
      case "branch.rename": {
        const newName = await askText(zh ? "重命名当前分支" : "Rename current branch", zh ? "新的分支名称" : "New branch name", { initialValue: repository.branch ?? "", confirmLabel: zh ? "重命名" : "Rename", validate: branchNameError });
        if (newName) void execute({ kind: "branch.rename", newName });
        break;
      }
      case "branch.delete": {
        const name = await askText(zh ? "删除本地分支" : "Delete local branch", zh ? "分支名称" : "Branch name", { initialValue: branches?.branches.find((item) => !item.remote && !item.current)?.name ?? "", danger: true, confirmLabel: zh ? "删除分支" : "Delete branch" });
        if (name && window.confirm(zh ? `确认删除分支 ${name}？` : `Delete branch ${name}?`)) void execute({ kind: "branch.delete", name, ...(repository.revision === undefined ? {} : { expectedRevision: repository.revision }) });
        break;
      }
      case "worktree.root": void execute({ kind: "worktree.pickRoot" }); break;
      case "worktree.create": {
        const branch = await askText(zh ? "新建 Worktree" : "Create worktree", zh ? "Worktree 分支名" : "Worktree branch name", { confirmLabel: zh ? "创建 Worktree" : "Create worktree", validate: branchNameError });
        if (branch) void execute({ kind: "worktree.create", branch, createBranch: true });
        break;
      }
      case "worktree.remote": {
        // No input dialog: the branch is derived from the checked-out one and
        // confirm() states both names before anything runs on another machine.
        const base = repository.branch;
        if (base === undefined || repository.detached) { setNotice(zh ? "先切换到一个分支，再创建远端 Worktree" : "Switch to a branch before creating a remote worktree"); break; }
        const host = remotes?.remotes.find((item) => item.host !== undefined)?.host;
        const branch = base.startsWith("tarness/") ? `${base}-remote` : `tarness/${base}`;
        const where = host ?? (zh ? "远端主机" : "the remote host");
        if (window.confirm(zh ? `在 ${where} 上基于 ${base} 创建 Worktree，新分支 ${branch}？` : `Create a worktree on ${where} from ${base} as branch ${branch}?`)) void execute({ kind: "worktree.createRemote", branch, base });
        break;
      }
      case "worktree.removeRemote": {
        const target = repositoryHook.remoteWorktrees[repositoryHook.remoteWorktrees.length - 1];
        if (!target) { setNotice(zh ? "本机还没有创建过远端 Worktree" : "No remote worktree has been created from here yet"); break; }
        if (window.confirm(zh ? `移除 ${target.host}:${target.path} 上的 Worktree（${target.branch ?? "detached"}）？` : `Remove the worktree at ${target.host}:${target.path} (${target.branch ?? "detached"})?`)) void execute({ kind: "worktree.removeRemote", path: target.path, remote: target.remote });
        break;
      }
      case "worktree.lock": {
        const hint = worktrees && worktrees.worktrees.length > 0 ? `Worktree: ${worktrees.worktrees.map((item) => item.name).join(", ")}` : undefined;
        const name = await askText(zh ? "锁定 Worktree" : "Lock worktree", zh ? "Worktree 名称" : "Worktree name", { initialValue: worktrees?.worktrees.find((item) => !item.current)?.name ?? "", ...(hint === undefined ? {} : { hint }), confirmLabel: zh ? "锁定" : "Lock" });
        if (!name) break;
        const target = worktrees?.worktrees.find((item) => item.name === name);
        if (target) void execute({ kind: "worktree.lock", worktreeId: target.worktreeId });
        else setNotice(zh ? "找不到该 Worktree" : "Worktree not found");
        break;
      }
      case "worktree.unlock": {
        const hint = worktrees && worktrees.worktrees.length > 0 ? `Worktree: ${worktrees.worktrees.map((item) => item.name).join(", ")}` : undefined;
        const name = await askText(zh ? "解锁 Worktree" : "Unlock worktree", zh ? "Worktree 名称" : "Worktree name", { initialValue: worktrees?.worktrees.find((item) => item.locked)?.name ?? "", ...(hint === undefined ? {} : { hint }), confirmLabel: zh ? "解锁" : "Unlock" });
        if (!name) break;
        const target = worktrees?.worktrees.find((item) => item.name === name);
        if (target) void execute({ kind: "worktree.unlock", worktreeId: target.worktreeId });
        else setNotice(zh ? "找不到该 Worktree" : "Worktree not found");
        break;
      }
      case "worktree.remove": {
        const hint = worktrees && worktrees.worktrees.length > 0 ? `Worktree: ${worktrees.worktrees.map((item) => item.name).join(", ")}` : undefined;
        const name = await askText(zh ? "移除 Worktree" : "Remove worktree", zh ? "Worktree 名称" : "Worktree name", { initialValue: worktrees?.worktrees.find((item) => !item.current)?.name ?? "", ...(hint === undefined ? {} : { hint }), danger: true, confirmLabel: zh ? "移除" : "Remove" });
        if (!name) break;
        const target = worktrees?.worktrees.find((item) => item.name === name);
        if (!target) { setNotice(zh ? "找不到该 Worktree" : "Worktree not found"); break; }
        if (window.confirm(zh ? `确认移除 Worktree ${target.name}？` : `Remove worktree ${target.name}?`)) void execute({ kind: "worktree.remove", worktreeId: target.worktreeId });
        break;
      }
      case "worktree.prune": void execute({ kind: "worktree.prune" }); break;
      case "stash": void execute({ kind: "stash.push", includeUntracked: true }); break;
      case "stash.pop": if (window.confirm(zh ? "确认 Pop 最近一次 Stash？可能产生冲突。" : "Pop the latest stash? Conflicts may occur.")) void execute({ kind: "stash.apply", pop: true }); break;
      case "merge": {
        const ref = await askText(zh ? "Merge" : "Merge", zh ? "合并哪个分支或提交？" : "Merge branch or commit", { confirmLabel: "Merge" });
        if (ref) void execute({ kind: "merge", ref });
        break;
      }
      case "rebase": {
        const ref = await askText("Rebase", zh ? "Rebase 到哪个分支或提交？" : "Rebase onto branch or commit", { confirmLabel: "Rebase" });
        if (ref) void execute({ kind: "rebase", ref });
        break;
      }
      case "cherry-pick": {
        const ref = await askText("Cherry-pick", zh ? "Cherry-pick 提交" : "Cherry-pick commit", { confirmLabel: "Cherry-pick" });
        if (ref) void execute({ kind: "cherry-pick", ref });
        break;
      }
      case "revert": {
        const ref = await askText("Revert", zh ? "Revert 提交" : "Revert commit", { confirmLabel: "Revert" });
        if (ref) void execute({ kind: "revert", ref });
        break;
      }
      case "reset": {
        const ref = await askText(zh ? "Hard reset" : "Hard reset", zh ? "Hard reset 到（会丢弃改动）" : "Hard reset to (discards changes)", { danger: true, confirmLabel: zh ? "重置" : "Reset" });
        if (ref && repository.revision && window.confirm(zh ? `确认 hard reset 到 ${ref}？此操作不可撤销。` : `Hard reset to ${ref}? This cannot be undone.`)) void execute({ kind: "reset", mode: "hard", ref, expectedRevision: repository.revision });
        break;
      }
      case "remote.add": {
        const values = await ask({
          title: zh ? "添加 Remote" : "Add remote",
          confirmLabel: zh ? "添加" : "Add",
          fields: [
            { name: "name", label: zh ? "Remote 名称" : "Remote name", initialValue: "upstream", required: true },
            { name: "url", label: "Remote URL", required: true },
          ],
        });
        if (values?.name && values.url) void execute({ kind: "remote.add", name: values.name, url: values.url });
        break;
      }
      case "remote.set": {
        const initialName = remotes?.remotes[0]?.name ?? "origin";
        const current = remotes?.remotes.find((item) => item.name === initialName) ?? remotes?.remotes[0];
        const values = await ask({
          title: zh ? "修改 Remote URL" : "Edit remote URL",
          confirmLabel: zh ? "保存" : "Save",
          fields: [
            { name: "name", label: zh ? "Remote 名称" : "Remote name", initialValue: initialName, required: true },
            { name: "url", label: zh ? "新的 Remote URL" : "New Remote URL", initialValue: current?.fetchUrl ?? "", required: true },
          ],
        });
        if (values?.name && values.url) void execute({ kind: "remote.setUrl", name: values.name, url: values.url });
        break;
      }
      case "remote.remove": {
        const name = await askText(zh ? "移除 Remote" : "Remove remote", zh ? "Remote 名称" : "Remote name", { initialValue: remotes?.remotes[0]?.name ?? "", danger: true, confirmLabel: zh ? "移除" : "Remove" });
        if (name && window.confirm(zh ? `确认移除 Remote ${name}？` : `Remove remote ${name}?`)) void execute({ kind: "remote.remove", name });
        break;
      }
      case "pull.rebase": void execute({ kind: "pull", strategy: "rebase" }); break;
      case "pull.merge": void execute({ kind: "pull", strategy: "merge" }); break;
      case "push.force": {
        const values = await ask({
          title: "Force-with-lease Push",
          description: zh ? "仅当远端分支仍指向本机已知的提交时才会覆盖。" : "Overwrites the remote branch only when it still points at the commit the host last saw.",
          confirmLabel: zh ? "继续" : "Continue",
          fields: [
            { name: "remote", label: "Remote", initialValue: "origin", required: true },
            { name: "branch", label: zh ? "分支" : "Branch", initialValue: repository.branch ?? "", required: true },
          ],
        });
        const remote = values?.remote;
        const branch = values?.branch;
        if (!remote || !branch) break;
        const expected = branches?.branches.find((item) => item.remote && item.name === `${remote}/${branch}`)?.headOid;
        if (!expected) { setNotice(zh ? "无法取得远端分支 OID，已拒绝 force push" : "Cannot resolve remote branch OID; force push aborted"); break; }
        if (window.confirm(zh ? `确认使用 force-with-lease 推送 ${remote}/${branch}？` : `Push ${remote}/${branch} with --force-with-lease?`)) void execute({ kind: "push", remote, branch, forceWithLease: true, expectedRemoteOid: expected });
        break;
      }
      case "tag.create": {
        const values = await ask({
          title: zh ? "创建 Tag" : "Create tag",
          confirmLabel: zh ? "创建 Tag" : "Create tag",
          fields: [
            { name: "name", label: zh ? "Tag 名称" : "Tag name", required: true },
            { name: "message", label: zh ? "注释（留空创建轻量 Tag）" : "Annotation (leave empty for a lightweight tag)", multiline: true },
          ],
        });
        if (values?.name) void execute({ kind: "tag.create", name: values.name, ...(values.message ? { message: values.message } : {}) });
        break;
      }
      case "tag.delete": {
        const name = await askText(zh ? "删除 Tag" : "Delete tag", zh ? "Tag 名称" : "Tag name", { danger: true, confirmLabel: zh ? "删除 Tag" : "Delete tag" });
        if (name && window.confirm(zh ? `确认删除本地 Tag ${name}？` : `Delete local tag ${name}?`)) void execute({ kind: "tag.delete", name });
        break;
      }
      case "pr.create": {
        const values = await ask({
          title: zh ? "创建 PR" : "Create PR",
          confirmLabel: zh ? "创建 PR" : "Create PR",
          fields: [
            { name: "title", label: zh ? "PR 标题" : "PR title", required: true },
            { name: "base", label: zh ? "目标分支" : "Target branch", initialValue: "main", required: true },
            { name: "body", label: zh ? "PR 描述" : "PR description", multiline: true },
          ],
        });
        if (values?.title && values.base) void executeGithub({ kind: "pr.create", title: values.title, base: values.base, body: values.body ?? "" });
        break;
      }
      case "auth": void executeGithub({ kind: "auth.login" }); break;
      case "auth.logout": if (window.confirm(zh ? "确认退出 GitHub CLI 当前账户？" : "Sign out of the current GitHub CLI account?")) void executeGithub({ kind: "auth.logout", ...(githubAuth?.host === undefined ? {} : { host: githubAuth.host }) }); break;
      case "pr.edit": {
        const values = await ask({
          title: zh ? "编辑 PR" : "Edit PR",
          confirmLabel: zh ? "保存" : "Save",
          fields: [numberField(zh ? "PR 编号" : "PR number"), { name: "title", label: zh ? "新标题" : "New title", required: true }],
        });
        const number = positiveInt(values?.number);
        if (number !== undefined && values?.title) void executeGithub({ kind: "pr.edit", number, title: values.title });
        break;
      }
      case "pr.comment": {
        const values = await ask({
          title: zh ? "评论 PR" : "Comment on PR",
          confirmLabel: zh ? "发表评论" : "Comment",
          fields: [numberField(zh ? "PR 编号" : "PR number"), { name: "body", label: zh ? "评论内容" : "Comment", multiline: true, required: true }],
        });
        const number = positiveInt(values?.number);
        if (number !== undefined && values?.body) void executeGithub({ kind: "pr.comment", number, body: values.body });
        break;
      }
      case "pr.review": {
        const values = await ask({
          title: zh ? "Review PR" : "Review PR",
          confirmLabel: zh ? "提交 Review" : "Submit review",
          fields: [
            numberField(zh ? "PR 编号" : "PR number"),
            { name: "decision", label: zh ? "Review 决定" : "Review decision", initialValue: "comment", required: true, hint: "approve / comment / request-changes", validate: (input: string) => input === "approve" || input === "comment" || input === "request-changes" ? undefined : (zh ? "可选 approve、comment 或 request-changes" : "Choose approve, comment or request-changes") },
            { name: "body", label: zh ? "Review 意见（可留空）" : "Review comment (optional)", multiline: true },
          ],
        });
        const number = positiveInt(values?.number);
        const decision = values?.decision;
        if (number !== undefined && (decision === "approve" || decision === "comment" || decision === "request-changes")) void executeGithub({ kind: "pr.review", number, decision, ...(values?.body ? { body: values.body } : {}) });
        break;
      }
      case "pr.update": {
        const values = await ask({ title: zh ? "更新 PR 分支" : "Update PR branch", confirmLabel: zh ? "更新" : "Update", fields: [numberField(zh ? "PR 编号" : "PR number")] });
        const number = positiveInt(values?.number);
        if (number !== undefined) void executeGithub({ kind: "pr.updateBranch", number });
        break;
      }
      case "pr.merge": {
        const values = await ask({
          title: zh ? "合并 PR" : "Merge PR",
          confirmLabel: zh ? "合并" : "Merge",
          danger: true,
          fields: [
            numberField(zh ? "PR 编号" : "PR number"),
            { name: "method", label: zh ? "合并方式" : "Merge method", initialValue: "merge", required: true, hint: "merge / squash / rebase", validate: (input: string) => input === "merge" || input === "squash" || input === "rebase" ? undefined : (zh ? "可选 merge、squash 或 rebase" : "Choose merge, squash or rebase") },
          ],
        });
        const number = positiveInt(values?.number);
        const method = values?.method;
        if (number === undefined || (method !== "merge" && method !== "squash" && method !== "rebase")) break;
        if (workspaceId === undefined) { setNotice(zh ? "请先选择项目" : "Select a project first"); break; }
        if (!window.confirm(zh ? `确认以 ${method} 方式合并 PR #${number}？` : `Merge PR #${number} with ${method}?`)) break;
        try {
          const detail = await client.query("github.pr.get", { workspaceId, number });
          const headOid = detail.pullRequest.headOid;
          if (headOid === undefined) { setNotice(zh ? "无法读取 PR 最新提交，已取消合并" : "Could not read the PR head commit; merge cancelled"); break; }
          void executeGithub({ kind: "pr.merge", number, method, expectedHeadOid: headOid });
        } catch (cause) {
          setNotice(hostErrorMessage(cause, zh ? "无法读取 PR 详情" : "Cannot read pull request"));
        }
        break;
      }
      case "pr.close": {
        const values = await ask({ title: zh ? "关闭 PR" : "Close PR", confirmLabel: zh ? "关闭" : "Close", danger: true, fields: [numberField(zh ? "PR 编号" : "PR number")] });
        const number = positiveInt(values?.number);
        if (number !== undefined && window.confirm(zh ? `确认关闭 PR #${number}？` : `Close PR #${number}?`)) void executeGithub({ kind: "pr.close", number });
        break;
      }
      case "pr.reopen": {
        const values = await ask({ title: zh ? "重新打开 PR" : "Reopen PR", confirmLabel: zh ? "重新打开" : "Reopen", fields: [numberField(zh ? "PR 编号" : "PR number")] });
        const number = positiveInt(values?.number);
        if (number !== undefined) void executeGithub({ kind: "pr.reopen", number });
        break;
      }
    }
  };

  const staged = useMemo(() => repository?.changes.filter((change) => change.index !== "unmodified") ?? [], [repository]);
  const working = useMemo(() => repository?.changes.filter((change) => change.worktree !== "unmodified") ?? [], [repository]);

  useEffect(() => {
    if (focusPath === undefined || repository === undefined) return;
    const normalized = focusPath.replaceAll("\\", "/");
    const matches = (path: string) => {
      const value = path.replaceAll("\\", "/");
      return value === normalized || value.endsWith(`/${normalized}`) || normalized.endsWith(`/${value}`);
    };
    const workingHit = repository.changes.find((change) => change.worktree !== "unmodified" && matches(change.path));
    const stagedHit = repository.changes.find((change) => change.index !== "unmodified" && matches(change.path));
    const hit = focusTarget === "staged" ? stagedHit : focusTarget === "working" ? workingHit : workingHit ?? stagedHit;
    if (hit === undefined) return;
    setSelected({ path: hit.path, target: focusTarget ?? (workingHit !== undefined ? "working" : "staged") });
  }, [focusPath, focusTarget, focusKey, repository]);

  const graphPanel = (
    <GitCommitGraph
      {...(log === undefined ? {} : { model: log })}
      loading={logLoading}
      {...(logError === undefined ? {} : { error: logError })}
      busy={busy}
      {...(selectedCommit === undefined ? {} : { selectedOid: selectedCommit })}
      {...(commitChanges === undefined ? {} : { changes: commitChanges })}
      changesLoading={changesLoading}
      {...(selectedCommitPath === undefined ? {} : { selectedPath: selectedCommitPath })}
      {...(commitDiff === undefined ? {} : { diff: commitDiff })}
      onRefresh={() => void refreshLog()}
      onSelectCommit={setSelectedCommit}
      onSelectFile={setSelectedCommitPath}
      onLoadMore={() => setLogLimit((value) => Math.min(200, value + 80))}
      onCherryPick={(oid) => void execute({ kind: "cherry-pick", ref: oid })}
      onRevert={(oid) => void execute({ kind: "revert", ref: oid })}
      onCheckout={(oid) => void execute({ kind: "checkout", ref: oid })}
      onCreateBranch={(oid, name) => void execute({ kind: "branch.create", name, startPoint: oid, checkout: true })}
    />
  );
  const wrap = (top: ReactNode) => (
    <GitPanelSplit
      top={top}
      {...(view ? { view } : {})}
      graphOpen={graphLayout.open}
      splitRatio={graphLayout.splitRatio}
      onToggle={() => persistGraphLayout({ ...graphLayout, open: !graphVisible })}
      onResizeSplit={(ratio) => persistGraphLayout({ ...graphLayout, splitRatio: ratio })}
      {...(repository && (repository.ahead || repository.behind) ? { meta: <span className="chip gray xs">↑{repository.ahead} ↓{repository.behind}</span> } : {})}
    >
      {graphPanel}
    </GitPanelSplit>
  );

  if (workspaceId === undefined) return wrap(<div className="empty" style={{ padding: 18 }}>{zh ? "请先选择项目" : "Select a project first"}</div>);
  if (repositoryHook.loading && repository === undefined) return wrap(<div className="empty" style={{ padding: 18 }}>{zh ? "正在读取 Git 状态…" : "Reading Git status…"}</div>);
  if (repositoryHook.error) return wrap(<div className="empty" style={{ padding: 18 }}><p>{repositoryHook.error}</p><button className="btn small outline" onClick={() => void repositoryHook.refresh()}>{zh ? "重试" : "Retry"}</button></div>);
  if (!repository?.isRepository) return wrap(<div className="empty" style={{ padding: 18 }}><p>{repository?.unavailableReason ?? (zh ? "当前项目还不是 Git 仓库" : "This project is not a Git repository")}</p><button className="btn small primary" disabled={busy} onClick={() => void execute({ kind: "init" })}>{zh ? "初始化仓库" : "Initialize repository"}</button></div>);

  const rows = (title: string, changes: typeof staged, target: GitDiffTarget) => (
    <div className="ch-group">
      <div className="ch-group-title">
        {title}
        <span className="ch-count">{changes.length}</span>
        <span className="spacer" />
        {target === "working" ? (
          <GitTip text={working.length === 0 ? t("git.noChanges") : t("git.stageAll")}>
            <button type="button" className="icon-btn small" aria-label={t("git.stageAll")} disabled={busy || working.length === 0} onClick={() => void execute({ kind: "stage", paths: working.map((change) => change.path) })}>
              <Icon name="plus" extra="sm" />
            </button>
          </GitTip>
        ) : (
          <GitTip text={staged.length === 0 ? t("git.noChanges") : t("git.unstageAll")}>
            <button type="button" className="icon-btn small" aria-label={t("git.unstageAll")} disabled={busy || staged.length === 0} onClick={() => void execute({ kind: "unstage", paths: staged.map((change) => change.path) })}>
              <Icon name="minimize" extra="sm" />
            </button>
          </GitTip>
        )}
      </div>
      {changes.map((change) => {
        const name = splitDisplayPath(change.path).name;
        const ftype = fileTypeOf(name);
        return (
        <div
          className={`git-change-line${selected?.path === change.path && selected.target === target ? " selected" : ""}`}
          key={`${target}-${change.path}`}
          data-ftype={ftype ?? undefined}
          data-secret={isSensitive(name) || undefined}
        >
          <button className="ch-row" aria-label={zh ? `查看 ${change.path} 的 ${target === "staged" ? "暂存" : "工作区"} Diff` : `View ${target === "staged" ? "staged" : "working tree"} diff for ${change.path}`} onClick={() => setSelected({ path: change.path, target })}>
            <span className="ch-row-icon" aria-hidden="true"><Icon name={iconNameFor(ftype, name)} extra="sm" /></span>
            <span className="ch-file ellipsis">{change.path}</span><span className="ch-note">{statusLabel(change.index, change.worktree, t)}</span>
          </button>
          <GitTip text={target === "staged" ? t("git.unstage") : t("git.stage")}>
            <button type="button" className="icon-btn small" aria-label={target === "staged" ? t("git.unstage") : t("git.stage")} disabled={busy} onClick={() => void execute({ kind: target === "staged" ? "unstage" : "stage", paths: [change.path] })}><Icon name={target === "staged" ? "minimize" : "plus"} extra="sm" /></button>
          </GitTip>
          {target === "working" ? (
            <GitTip text={t("git.discard")}>
              <button type="button" className="icon-btn small danger" aria-label={t("git.discardChanges")} disabled={busy || !repository.revision} onClick={() => { if (repository.revision && window.confirm(t("git.confirmDiscard", { path: change.path }))) void execute({ kind: "discard", paths: [change.path], expectedRevision: repository.revision }); }}><Icon name="trash" extra="sm" /></button>
            </GitTip>
          ) : null}
        </div>
        );
      })}
    </div>
  );

  return wrap(<>
    {prompt ? <PromptDialog key={prompt.id} request={prompt.request} onSubmit={answerPrompt} onCancel={() => { answerPrompt(undefined); }} /> : null}
    <div className="ch-toolbar git-toolbar">
      <GitTip text={t("common.refresh")}>
        <button type="button" className="icon-btn small" aria-label={t("common.refresh")} disabled={busy} onClick={() => void refreshAll()}><Icon name="refresh" extra="sm" /></button>
      </GitTip>
      <span className="git-branch-label ellipsis"><Icon name="branch" extra="sm" />{repository.branch ?? "detached HEAD"}</span>
      {repository.ahead || repository.behind ? <span className="chip gray xs">↑{repository.ahead} ↓{repository.behind}</span> : null}
      <span className="spacer" />
      {activeRequest ? <button className="btn small danger" onClick={() => void cancelActive()}>{t("common.cancel")}</button> : null}
      <button className="btn small outline" disabled={busy} onClick={() => void execute({ kind: "fetch", prune: true })}>Fetch</button>
      <button className="btn small outline" disabled={busy} onClick={() => void execute({ kind: "pull", strategy: "ff-only" })}>Pull</button>
      <button className="btn small outline" disabled={busy} onClick={() => void execute({ kind: "push" })}>Push</button>
      <LinearIssuePicker client={client} zh={zh} onCreateWorktree={branch => execute({ kind: "worktree.createRemote", branch })} onPrompt={annotationActions?.insertPrompt} onNotice={setNotice} />
    </div>
    {notice ? <div className="git-notice" role="status">{notice}</div> : null}
    {repository.operation ? <div className="git-operation"><b>{repository.operation}</b> {t("git.inProgress")} <span className="spacer" /><button className="btn small outline" disabled={busy} onClick={() => void execute({ kind: "continue", operation: repository.operation! })}>{t("git.continue")}</button><button className="btn small danger" disabled={busy} onClick={() => void execute({ kind: "abort", operation: repository.operation! })}>{t("git.abort")}</button></div> : null}
    <div className="git-actions">
      <GitMoreActionsMenu disabled={busy} githubDisabled={githubAuth?.available === false} onPick={(value) => void runAdvanced(value)} />
      <span className="tiny muted">{branches ? branches.branches.length : "—"} branches · {worktrees ? worktrees.worktrees.length : "—"} worktrees · {repository.stashCount} stash{githubAuth?.available === false ? ` · ${githubAuth.unavailableReason ?? (zh ? "GitHub CLI 不可用" : "GitHub CLI unavailable")}` : ""}</span>
    </div>
    <div className="ch-list">
      {rows(t("git.staged"), staged, "staged")}
      {rows(t("git.workingTree"), working, "working")}
      {repository.changes.length === 0 ? <div className="empty" style={{ padding: 18 }}>{t("git.workingTreeClean")}</div> : null}

    </div>
    <div className="git-commit-box">
      <textarea value={commitMessage} placeholder="Commit message" rows={1} onChange={(event) => setCommitMessage(event.target.value)} />
      <button className="btn small primary" disabled={busy || staged.length === 0 || !commitMessage.trim()} onClick={() => { const submitted = commitMessage; const message = submitted.trim(); if (!message) return; void execute({ kind: "commit", message }).then((completed) => { if (completed) setCommitMessage(current => current === submitted ? "" : current); }); }}>Commit</button>
      {repository.changes.length > 0 ? <SelectiveCommitButton variant="icon" /> : null}
    </div>
    {selected ? (
      <>
        <GitDiffResizer height={diffHeight} onHeight={setDiffHeight} />
        <div className="ch-diff-slot git-diff-slot" style={{ height: diffHeight }}>
          <div className="diff-toolbar"><Icon name="file-code" extra="sm" /><span className="mono small ellipsis">{selected.path}</span><span className="chip gray xs">{selected.target === "staged" ? "staged" : "working"}</span>{diff?.truncated ? <span className="chip gray xs">{t("common.truncated")}</span> : null}<span className="spacer" /><AnnotationButton iconOnly source={{ kind: "diff", path: selected.path }} /><DiffDisplayMode split={splitDiff} onSplit={setSplitDiff} /></div>
          <div className={`diff-scroll${splitDiff ? " diff-split" : ""}`}>{diff ? (diff.binary ? <div className="empty">Binary diff</div> : diff.patch.length === 0 && repository.changes.some((change) => change.path === selected.path && change.worktree === "untracked") ? <div className="empty">{t("git.untrackedNoDiff")}</div> : <DiffReviewPatch client={client} patch={diff.patch} path={selected.path} split={splitDiff} zh={zh} onInsert={annotationActions?.insertPrompt} onNotice={setNotice} />) : <div className="empty">{t("git.readingDiff")}</div>}</div>
        </div>
      </>
    ) : <GitDiffPlaceholder />}
  </>);
}
