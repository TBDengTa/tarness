import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createLinearService } from "../src/linear-service.js";

const ISSUE = {
  id: "issue-1",
  identifier: "ENG-123",
  title: "Add SSH worktrees",
  url: "https://linear.app/acme/issue/ENG-123",
  description: "Create worktrees on the remote host.",
  priority: 2,
  updatedAt: "2026-12-16T00:00:00.000Z",
  team: { key: "ENG" },
  state: { name: "In Progress", type: "started" },
  assignee: { displayName: "Water", name: "water" },
  labels: { nodes: [{ name: "workbench" }] },
};

function fakeFetch(requests: { url: string; init: RequestInit }[], options: { status?: number; body?: unknown } = {}) {
  return async (url: string, init: RequestInit): Promise<Response> => {
    requests.push({ url, init });
    const query = String(init.body ?? "");
    const data = query.includes("query Issues(")
      ? { issues: { nodes: [ISSUE] } }
      : query.includes("query Issue(")
        ? { issues: { nodes: query.includes("ENG-123") ? [ISSUE] : [] } }
        : { viewer: { id: "u1", name: "Water", email: "water@example.com" } };
    return new Response(JSON.stringify(options.body ?? { data }), {
      status: options.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
}

describe("linear host service", () => {
  it("lists issues through @tarness/linear with the raw API key header", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const service = createLinearService({ token: "lin_api_test", fetch: fakeFetch(requests) });
    const result = await service.issues({ teamKey: "ENG", limit: 10 });
    assert.equal(result.issues.length, 1);
    assert.deepEqual(result.issues[0], {
      id: "issue-1",
      identifier: "ENG-123",
      title: "Add SSH worktrees",
      url: "https://linear.app/acme/issue/ENG-123",
      teamKey: "ENG",
      stateName: "In Progress",
      stateType: "started",
      priority: 2,
      updatedAt: "2026-12-16T00:00:00.000Z",
      labels: ["workbench"],
      assignee: "Water",
      description: "Create worktrees on the remote host.",
    });
    assert.equal(requests.length, 1);
    const headers = requests[0]!.init.headers as Record<string, string>;
    assert.equal(headers.authorization, "lin_api_test");
    assert.match(String(requests[0]!.init.body), /ENG/u);
  });

  it("builds the prompt from @tarness/linear for one issue", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const service = createLinearService({ token: "lin_api_test", fetch: fakeFetch(requests) });
    const result = await service.prompt({ identifier: "ENG-123" });
    assert.equal(result.issue.identifier, "ENG-123");
    assert.match(result.prompt, /^Linear ENG-123 — Add SSH worktrees/u);
    assert.match(result.prompt, /Create worktrees on the remote host\./u);
  });

  it("requires LINEAR_API_KEY before any request is sent", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const service = createLinearService({ env: {}, fetch: fakeFetch(requests) });
    await assert.rejects(service.issues({}), /LINEAR_API_KEY/u);
    assert.equal(requests.length, 0);
  });

  it("explains an unauthorized key without leaking it", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const service = createLinearService({
      token: "lin_api_secret_value",
      fetch: fakeFetch(requests, { status: 401, body: { errors: [{ message: "Authentication required" }] } }),
    });
    await assert.rejects(service.issues({}), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Linear rejected the API key/u);
      assert.equal(error.message.includes("lin_api_secret_value"), false);
      return true;
    });
  });
});
