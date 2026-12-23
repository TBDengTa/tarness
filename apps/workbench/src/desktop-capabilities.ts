/**
 * Desktop-provided capabilities merged into the Runtime capability manifest.
 *
 * The DSH Runtime bridge publishes only kernel capabilities; the built-in
 * (managed) browser is a Desktop Host feature reached through the chrome IPC
 * surface (`ompStudioChrome.managedBrowser`), not through kernel commands.
 * Grades here state what the Desktop can actually execute today:
 *  - managed.prepare: the embedded browser adapter (create/read/present/control).
 *  - the rest of the browser.* family: no executor exists yet on the built-in
 *    DSH Runtime (the kernel SDK exposes no browser port, and desktop
 *    observation only consumes Runtime-owned descriptors), so they are published
 *    as `unavailable` rather than over-claiming support.
 */
import { createHash } from "node:crypto";
import { canonicalJson, type CapabilityManifest, type CapabilityManifestEntry } from "@tarness/studio-protocol";

/** Browser operations and the Desktop executor that backs them (or their absence). */
const DESKTOP_BROWSER_CAPABILITIES: readonly CapabilityManifestEntry[] = [
  { id: "browser.managed.prepare", grade: "limited", version: 1, evidence: "Tarness Desktop: embedded managed browser via chrome IPC" },
  { id: "browser.tabs.get", grade: "limited", version: 1, evidence: "Tarness Desktop: native browser window executor lists owned tabs" },
  { id: "browser.observe.prepare", grade: "limited", version: 1, evidence: "Tarness Desktop: private observation socket served by the desktop executor" },
  { id: "browser.native.open", grade: "limited", version: 1, evidence: "Tarness Desktop: opens a native Desktop browser window" },
  { id: "browser.native.close", grade: "limited", version: 1, evidence: "Tarness Desktop: closes an owned native Desktop browser window" },
  { id: "browser.relayHost.status", grade: "unavailable", version: 1, evidence: "Tarness Desktop: Chrome relay host installer/executor not built yet" },
  { id: "browser.relayHost.install", grade: "unavailable", version: 1, evidence: "Tarness Desktop: Chrome relay host installer/executor not built yet" },
  { id: "browser.relayHost.repair", grade: "unavailable", version: 1, evidence: "Tarness Desktop: Chrome relay host installer/executor not built yet" },
  { id: "browser.relayHost.uninstall", grade: "unavailable", version: 1, evidence: "Tarness Desktop: Chrome relay host installer/executor not built yet" },
  { id: "browser.relayHost.sync", grade: "unavailable", version: 1, evidence: "Tarness Desktop: Chrome relay host installer/executor not built yet" },
  { id: "browser.webmcp.list", grade: "unavailable", version: 1, evidence: "Tarness Desktop: WebMCP inspection needs a Runtime browser executor" },
  { id: "browser.webmcp.invoke", grade: "unavailable", version: 1, evidence: "Tarness Desktop: WebMCP inspection needs a Runtime browser executor" },
];

function hashCapabilities(capabilities: readonly CapabilityManifestEntry[]): string {
  return createHash("sha256")
    .update(canonicalJson(capabilities.map(entry => ({ id: entry.id, grade: entry.grade, version: entry.version }))))
    .digest("hex");
}

/** Append Desktop browser capabilities the Runtime manifest does not already declare. */
export function withDesktopCapabilities(manifest: CapabilityManifest | undefined): CapabilityManifest | undefined {
  if (manifest === undefined) return undefined;
  const present = new Set(manifest.capabilities.map(entry => entry.id));
  const added = DESKTOP_BROWSER_CAPABILITIES.filter(entry => !present.has(entry.id));
  if (added.length === 0) return manifest;
  const capabilities = [...manifest.capabilities, ...added];
  return { ...manifest, capabilities, hash: hashCapabilities(capabilities) };
}