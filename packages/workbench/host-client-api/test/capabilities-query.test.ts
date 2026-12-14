/**
 * `capabilities.get` must describe the Runtime that is actually running.
 *
 * The panel that reads this query decides which buttons to show, so a stale or
 * neutral answer is not cosmetic: it either hides features the Runtime serves or
 * offers ones it will refuse. These cases pin the three answers the query can
 * give — live, fallback to the configured manifest, and neutral — and the
 * boundary between them.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicAuthorityIdentity } from "@tarness/client-contract";
import type { HostBackend, StudioRuntimeSessionController } from "@tarness/studio-host";
import type { CapabilityManifest, OperatorStateSnapshot, StudioReceipt } from "@tarness/studio-protocol";
import { StudioHostClientFacade, createDefaultHostDiagnosticsFactory } from "../src/index.js";

const snapshot: OperatorStateSnapshot = {
  runtimeId: "runtime" as OperatorStateSnapshot["runtimeId"],
  runtimeEpoch: 3 as OperatorStateSnapshot["runtimeEpoch"],
  stateVersion: 8 as OperatorStateSnapshot["stateVersion"],
  sessionId: "active-chat" as OperatorStateSnapshot["sessionId"],
  isStreaming: false, isCompacting: false, activeMode: "normal", approvalMode: "always-ask",
  pendingMessages: 0, activeCommandIds: [], agentsRevision: 0, jobsRevision: 0, agents: [], jobs: [],
};

function manifest(id: string, grade: "stable" | "limited" | "unavailable" = "stable"): CapabilityManifest {
  return {
    profile: "limited",
    generatedAt: "2026-12-14T00:00:00.000Z",
    hash: `hash-${id}-${grade}`,
    capabilities: [{ id, grade, version: 1, evidence: `${id} from the runtime` }],
  };
}

function receipt(result: unknown, status: "completed" | "failed" = "completed"): StudioReceipt {
  return {
    type: "studio.receipt",
    requestId: "receipt" as StudioReceipt["requestId"],
    runtimeEpoch: 3 as StudioReceipt["runtimeEpoch"],
    stateVersion: 8 as StudioReceipt["stateVersion"],
    status,
    ...(status === "completed" ? { result } : { error: { code: "CAPABILITY_UNAVAILABLE", message: "not served", retryable: false } }),
  };
}

interface SessionOptions {
  readonly reply: StudioReceipt | Error;
  readonly onInvoke?: (kind: string) => void;
}

function session(options: SessionOptions): StudioRuntimeSessionController {
  const target: Record<string, unknown> = {
    invoke: async (request: { operation: { kind: string } }) => {
      options.onInvoke?.(request.operation.kind);
      if (options.reply instanceof Error) throw options.reply;
      return options.reply;
    },
  };
  // The facade binds every stream on construction. Anything this test does not
  // model is a subscription that never fires and unsubscribes to a no-op.
  return new Proxy(target, {
    get(object, property) {
      if (typeof property === "symbol") return undefined;
      if (property in object) return object[property];
      return () => () => {};
    },
  }) as unknown as StudioRuntimeSessionController;
}

function facadeWith(runtimeOptions: {
  session?: StudioRuntimeSessionController;
  capabilityManifest?: () => CapabilityManifest | undefined;
}): StudioHostClientFacade {
  return new StudioHostClientFacade({
    authority: {
      authorityId: "authority" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: runtimeOptions.capabilityManifest ?? (() => undefined),
    commandManifest: () => undefined,
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "verified" }),
    runtime: {
      hello: () => ({ runtimeId: "runtime", runtimeEpoch: 3, classification: "managed" }),
      snapshot: () => snapshot,
      ...(runtimeOptions.session === undefined ? {} : { session: runtimeOptions.session }),
    },
  });
}

test("capabilities.get asks the live Runtime for its own manifest", async () => {
  const asked: string[] = [];
  const live = manifest("recorded.live", "stable");
  const facade = facadeWith({
    session: session({ reply: receipt(live), onInvoke: kind => asked.push(kind) }),
    capabilityManifest: () => manifest("stale.configured"),
  });

  const response = await facade.query({ queryName: "capabilities.get", input: {} });
  assert.equal(response.ok, true);
  if (!response.ok) return;
  assert.deepEqual(asked, ["runtime.capabilities"], "the query must be the one the bridge serves");
  assert.equal(response.result.hash, live.hash);
  assert.equal(response.result.capabilities[0]?.id, "recorded.live");
});

test("capabilities.get falls back to the configured manifest when the Runtime refuses", async () => {
  const configured = manifest("configured.fallback", "limited");
  const facade = facadeWith({
    session: session({ reply: receipt(undefined, "failed") }),
    capabilityManifest: () => configured,
  });

  const response = await facade.query({ queryName: "capabilities.get", input: {} });
  assert.equal(response.ok, true);
  if (!response.ok) return;
  assert.equal(response.result.hash, configured.hash);
});

test("capabilities.get survives a Runtime that throws instead of answering", async () => {
  const configured = manifest("configured.after-throw");
  const facade = facadeWith({
    session: session({ reply: new Error("socket closed") }),
    capabilityManifest: () => configured,
  });

  const response = await facade.query({ queryName: "capabilities.get", input: {} });
  assert.equal(response.ok, true);
  if (!response.ok) return;
  assert.equal(response.result.hash, configured.hash);
});

test("capabilities.get returns a neutral manifest when nothing is connected", async () => {
  const facade = new StudioHostClientFacade({
    authority: {
      authorityId: "authority" as PublicAuthorityIdentity["authorityId"],
      authorityEpoch: 1 as PublicAuthorityIdentity["authorityEpoch"],
    },
    platform: "win32",
    arch: "x64",
    backend: {} as HostBackend,
    capabilityManifest: () => undefined,
    commandManifest: () => undefined,
    catalog: { list: () => [] },
    diagnostics: createDefaultHostDiagnosticsFactory(),
    install: async () => ({ status: "installed", signature: "verified" }),
  });

  const response = await facade.query({ queryName: "capabilities.get", input: {} });
  assert.equal(response.ok, true);
  if (!response.ok) return;
  // Nothing is known, so nothing may be advertised as available.
  assert.ok(response.result.capabilities.every(entry => entry.grade === "unavailable"));
});
