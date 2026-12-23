import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { canonicalJson, type CapabilityManifest } from "@tarness/studio-protocol";
import { withDesktopCapabilities } from "../src/desktop-capabilities.js";

const BROWSER_IDS = [
  "browser.tabs.get", "browser.native.open", "browser.native.close", "browser.managed.prepare",
  "browser.observe.prepare", "browser.relayHost.status", "browser.relayHost.install", "browser.relayHost.repair",
  "browser.relayHost.uninstall", "browser.relayHost.sync", "browser.webmcp.list", "browser.webmcp.invoke",
] as const;

function manifest(capabilities: CapabilityManifest["capabilities"], hash = "0".repeat(64)): CapabilityManifest {
  return { profile: "limited", generatedAt: "2026-12-21T00:00:00.000Z", hash, capabilities };
}

const KERNEL_ONLY = manifest([
  { id: "session.list", grade: "stable", version: 1, evidence: "kernel" },
]);

function expectedHash(capabilities: CapabilityManifest["capabilities"]): string {
  return createHash("sha256")
    .update(canonicalJson(capabilities.map(entry => ({ id: entry.id, grade: entry.grade, version: entry.version }))))
    .digest("hex");
}

test("desktop browser capabilities are merged into a kernel-only manifest and the hash is recomputed", () => {
  const merged = withDesktopCapabilities(KERNEL_ONLY)!;
  assert.notEqual(merged, KERNEL_ONLY);
  for (const id of BROWSER_IDS) {
    assert.ok(merged.capabilities.some(entry => entry.id === id), `missing ${id}`);
  }
  assert.ok(merged.capabilities.some(entry => entry.id === "session.list"));
  assert.equal(merged.hash, expectedHash(merged.capabilities));
  assert.notEqual(merged.hash, KERNEL_ONLY.hash);
});

test("merging is idempotent and preserves kernel entries that already declare browser capabilities", () => {
  const once = withDesktopCapabilities(KERNEL_ONLY)!;
  const twice = withDesktopCapabilities(once);
  assert.equal(twice, once);

  const withBrowser = manifest([
    ...KERNEL_ONLY.capabilities,
    { id: "browser.tabs.get", grade: "stable", version: 3, evidence: "kernel-declared" },
  ]);
  const merged = withDesktopCapabilities(withBrowser)!;
  const tabs = merged.capabilities.filter(entry => entry.id === "browser.tabs.get");
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0]!.version, 3); // kernel declaration wins, not duplicated/overwritten
  assert.equal(merged.hash, expectedHash(merged.capabilities));
});

test("an undefined manifest stays undefined (no runtime, no capabilities)", () => {
  assert.equal(withDesktopCapabilities(undefined), undefined);
});

test("grades state real executors: desktop-executed browser ops limited, unexecuted ones unavailable", () => {
  const merged = withDesktopCapabilities(KERNEL_ONLY)!;
  const grade = (id: string) => merged.capabilities.find(entry => entry.id === id)?.grade;
  for (const id of ["browser.managed.prepare", "browser.tabs.get", "browser.observe.prepare", "browser.native.open", "browser.native.close"]) {
    assert.equal(grade(id), "limited", `${id} is executed by the Desktop executor`);
  }
  for (const id of ["browser.relayHost.status", "browser.relayHost.install", "browser.relayHost.repair", "browser.relayHost.uninstall",
    "browser.relayHost.sync", "browser.webmcp.list", "browser.webmcp.invoke"]) {
    assert.equal(grade(id), "unavailable", `${id} must not over-claim support`);
  }
});