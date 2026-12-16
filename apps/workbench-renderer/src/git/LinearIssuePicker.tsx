import { useState } from "react";
import type { LinearIssueView, StudioClient } from "@tarness/client-contract";
import { hostErrorMessage } from "../hostError";

export interface LinearIssuePickerProps {
  readonly client: StudioClient;
  readonly zh: boolean;
  /** Starts `git.execute { kind: "worktree.createRemote", branch }`; resolves true when it succeeded. */
  readonly onCreateWorktree: (branch: string) => Promise<boolean>;
  readonly onPrompt?: ((text: string) => void) | undefined;
  readonly onNotice?: ((text: string) => void) | undefined;
}

/** Branch name derived from a Linear identifier (`ENG-123` → `eng-123`). */
export function issueBranchName(identifier: string): string {
  return identifier.trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, "-").replace(/^[-._]+|[-._]+$/gu, "");
}

/**
 * Linear issue picker: reads issues through the Host (`linear.issues.list`),
 * opens a remote worktree on the issue branch, then inserts the ticket prompt
 * built by `@tarness/linear` (`linear.issue.prompt`) into the composer.
 */
export function LinearIssuePicker({ client, zh, onCreateWorktree, onPrompt, onNotice }: LinearIssuePickerProps) {
  const [open, setOpen] = useState(false);
  const [issues, setIssues] = useState<LinearIssueView[] | null>(null);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    setError("");
    if (!next || issues !== null) return;
    setLoading(true);
    try {
      const result = await client.query("linear.issues.list", { limit: 25 });
      setIssues([...result.issues]);
    } catch (cause) {
      setError(hostErrorMessage(cause, zh ? "读取 Linear Issue 失败" : "Failed to read Linear issues"));
    } finally {
      setLoading(false);
    }
  };

  const create = async () => {
    const issue = issues?.find(candidate => candidate.identifier === selected);
    if (issue === undefined || busy) return;
    setBusy(true);
    setError("");
    try {
      const prompt = await client.query("linear.issue.prompt", { identifier: issue.identifier });
      const branch = issueBranchName(issue.identifier);
      if (branch.length === 0) throw new Error(zh ? "该 Issue 无法生成分支名" : "This issue cannot produce a branch name");
      const created = await onCreateWorktree(branch);
      if (!created) return;
      onPrompt?.(prompt.prompt);
      onNotice?.(zh ? `已从 ${issue.identifier} 创建远端 Worktree（${branch}）` : `Created remote worktree ${branch} from ${issue.identifier}`);
    } catch (cause) {
      setError(hostErrorMessage(cause, zh ? "无法从 Issue 创建 Worktree" : "Could not create a worktree from the issue"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="linear-issue-picker">
      <button type="button" className="btn small outline" aria-expanded={open} disabled={busy} onClick={() => void toggle()}>
        {zh ? "Linear Issue" : "Linear issue"}
      </button>
      {open ? (
        <div className="linear-issue-panel" role="group" aria-label={zh ? "Linear Issue 选择器" : "Linear issue picker"}>
          {loading ? <span className="tiny muted">{zh ? "正在读取 Linear…" : "Reading Linear…"}</span> : null}
          {error ? <div role="alert" className="linear-issue-error">{error}</div> : null}
          {issues !== null && issues.length === 0 && !loading
            ? <span className="tiny muted">{zh ? "没有可用的 Issue" : "No issues available"}</span>
            : null}
          {issues !== null && issues.length > 0 ? (
            <>
              <select
                className="linear-issue-select"
                aria-label={zh ? "Linear Issue" : "Linear issue"}
                value={selected}
                disabled={busy}
                onChange={event => setSelected(event.target.value)}
              >
                <option value="">{zh ? "选择 Issue…" : "Select an issue…"}</option>
                {issues.map(issue => (
                  <option key={issue.id} value={issue.identifier}>
                    {issue.identifier} · {issue.title}
                  </option>
                ))}
              </select>
              <button type="button" className="btn small primary" disabled={!selected || busy} onClick={() => void create()}>
                {busy ? (zh ? "创建中…" : "Creating…") : zh ? "从 Issue 创建远端 Worktree" : "Create remote worktree from issue"}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
