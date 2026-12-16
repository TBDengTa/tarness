import { randomUUID } from "node:crypto";
import type { WorkspaceId } from "@tarness/client-contract";
import type { GitRemoteWorktreeResult } from "@tarness/host-client-api";
import type { SessionWorktreeRow, WorktreeRemovalPreview } from "@tarness/studio-protocol";

/** The slice of DesktopGitService the remote session-worktree transport needs. */
export interface RemoteSessionWorktreeGit {
  listRemoteWorktrees(input: { readonly workspaceId: WorkspaceId; readonly remote?: string }): Promise<{
    readonly host: string;
    readonly remote: string;
    readonly repoPath: string;
    readonly entries: readonly { readonly path: string; readonly head: string | null; readonly branch: string | null }[];
  }>;
  remoteWorktree(input: { readonly workspaceId: WorkspaceId; readonly branch: string; readonly path?: string; readonly base?: string; readonly remote?: string }): Promise<GitRemoteWorktreeResult>;
  removeRemoteWorktree(input: { readonly workspaceId: WorkspaceId; readonly path: string; readonly remote?: string; readonly force?: boolean }): Promise<{ readonly host: string; readonly path: string }>;
}

export interface RemoteSessionWorktreePort {
  list(input: { readonly sessionId: string }): Promise<{ worktrees: SessionWorktreeRow[]; truncated: boolean }>;
  create(input: { readonly sessionId: string; readonly branch?: string; readonly keepChanges?: boolean }): Promise<{ worktree: SessionWorktreeRow }>;
  prepareRemove(input: { readonly sessionId: string; readonly id: string }): Promise<WorktreeRemovalPreview>;
  applyRemove(input: { readonly sessionId: string; readonly token: string }): Promise<{ removed: boolean; messages: string[] }>;
}

function rowId(host: string, path: string): string {
  return `ssh:${host}:${path}`;
}

function branchSlug(branch: string): string {
  const slug = branch.trim().replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "");
  return slug.length > 0 ? slug.slice(0, 48) : "worktree";
}

/**
 * SSH transport for the session-worktree contract (`worktrees.session.*` with
 * `transport: "ssh"`). The target is always derived by the Git service from
 * the repository's own remote URL; the renderer never passes a host.
 */
export function createRemoteSessionWorktrees(options: {
  readonly git: RemoteSessionWorktreeGit;
  readonly workspaceId: () => WorkspaceId | undefined | Promise<WorkspaceId | undefined>;
  readonly now?: () => number;
}): RemoteSessionWorktreePort {
  const now = options.now ?? Date.now;
  const removals = new Map<string, { readonly workspaceId: WorkspaceId; readonly row: SessionWorktreeRow; readonly expiresAt: number }>();

  const requireWorkspace = async (): Promise<WorkspaceId> => {
    const workspaceId = await options.workspaceId();
    if (workspaceId === undefined) throw new Error("Select a project before managing remote worktrees");
    return workspaceId;
  };

  const toRow = (sessionId: string, host: string, entry: { readonly path: string; readonly head: string | null; readonly branch: string | null }): SessionWorktreeRow => ({
    id: rowId(host, entry.path),
    branch: entry.branch ?? "HEAD",
    directory: entry.path,
    sessionId,
    current: false,
    dirty: false,
    hasCommits: true,
    detached: entry.branch === null,
    missing: false,
    transport: "ssh",
    target: host,
  });

  const listRows = async (sessionId: string, remote?: string): Promise<{ host: string; rows: SessionWorktreeRow[] }> => {
    const workspaceId = await requireWorkspace();
    const listing = await options.git.listRemoteWorktrees({ workspaceId, ...(remote === undefined ? {} : { remote }) });
    const rows = listing.entries
      .filter(entry => entry.path.replace(/\/+$/u, "") !== listing.repoPath.replace(/\/+$/u, ""))
      .map(entry => toRow(sessionId, listing.host, entry));
    return { host: listing.host, rows };
  };

  return {
    async list({ sessionId }) {
      const { rows } = await listRows(sessionId);
      return { worktrees: rows, truncated: false };
    },

    async create({ sessionId, branch }) {
      const workspaceId = await requireWorkspace();
      const wanted = branch?.trim() || `wt/${branchSlug(sessionId)}-${now().toString(36)}`;
      const created = await options.git.remoteWorktree({ workspaceId, branch: wanted });
      const row = toRow(sessionId, created.host, { path: created.path, head: created.head, branch: created.branch ?? wanted });
      return { worktree: row };
    },

    async prepareRemove({ sessionId, id }) {
      const { rows } = await listRows(sessionId);
      const row = rows.find(candidate => candidate.id === id);
      if (row === undefined || row.target === undefined) throw new Error("Remote worktree is no longer available; refresh and retry");
      const workspaceId = await requireWorkspace();
      const token = randomUUID();
      const expiresAt = now() + 300_000;
      for (const [key, entry] of removals) if (entry.expiresAt <= now()) removals.delete(key);
      removals.set(token, { workspaceId, row, expiresAt });
      return { token, expiresAt, worktree: row, keepBranch: true };
    },

    async applyRemove({ token }) {
      const pending = removals.get(token);
      if (pending === undefined || pending.expiresAt <= now()) {
        removals.delete(token);
        throw new Error("Removal confirmation expired; refresh and retry");
      }
      removals.delete(token);
      await options.git.removeRemoteWorktree({ workspaceId: pending.workspaceId, path: pending.row.directory });
      const target = pending.row.target ?? "ssh";
      return { removed: true, messages: [`Removed ${pending.row.directory} on ${target}`] };
    },
  };
}
