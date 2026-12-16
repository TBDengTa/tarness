import { LinearClient, LinearFailure, issueToPromptContext } from "@tarness/linear";
import type { LinearFetch, LinearIssue } from "@tarness/linear";
import type { LinearIssueView } from "@tarness/client-contract";
import type { HostLinearService } from "@tarness/host-client-api";

export interface LinearServiceOptions {
  /** Overrides LINEAR_API_KEY from the environment or the supplied env map. */
  readonly token?: string;
  readonly endpoint?: string;
  readonly fetch?: LinearFetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function toView(issue: LinearIssue): LinearIssueView {
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    url: issue.url,
    teamKey: issue.teamKey,
    stateName: issue.stateName,
    stateType: issue.stateType,
    priority: issue.priority,
    updatedAt: issue.updatedAt,
    labels: [...issue.labels],
    ...(issue.assignee === undefined ? {} : { assignee: issue.assignee }),
    ...(issue.description === undefined ? {} : { description: issue.description }),
  };
}

function explain(error: unknown): unknown {
  if (error instanceof LinearFailure && (error.kind === "auth" || error.kind === "unauthorized")) {
    return new Error(
      error.kind === "auth"
        ? "Linear API key is missing; set LINEAR_API_KEY before starting the workbench"
        : `Linear rejected the API key: ${error.message}`,
    );
  }
  return error;
}

/**
 * Host side of Linear: read-only issue list and prompt context built by
 * `@tarness/linear`. The token is resolved inside the Host and is never placed
 * in a query result or error message.
 */
export function createLinearService(options: LinearServiceOptions = {}): HostLinearService {
  const client = (): LinearClient => {
    const token = options.token ?? options.env?.LINEAR_API_KEY ?? process.env.LINEAR_API_KEY ?? "";
    return new LinearClient({
      token,
      ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  };
  return {
    async issues(input) {
      try {
        const rows = await client().issues({
          ...(input.teamKey === undefined ? {} : { teamKey: input.teamKey }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        });
        return { issues: rows.map(toView) };
      } catch (error) {
        throw explain(error);
      }
    },
    async prompt(input) {
      try {
        const issue = await client().issue(input.identifier);
        return { issue: toView(issue), prompt: issueToPromptContext(issue) };
      } catch (error) {
        throw explain(error);
      }
    },
  };
}
