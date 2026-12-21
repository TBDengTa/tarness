import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SkillshareResultMap } from "@tarness/studio-protocol";
import { createDshExtensionBridge } from "../src/dsh-extensions-bridge.js";
import type { DshCapabilityAdapters } from "../src/dsh-capabilities.js";

const fakeCapabilities = {} as DshCapabilityAdapters;

function makeBridge() {
  const profile = mkdtempSync(join(tmpdir(), "tarness-skillshare-profile-"));
  const project = mkdtempSync(join(tmpdir(), "tarness-skillshare-project-"));
  mkdirSync(profile, { recursive: true });
  const bridge = createDshExtensionBridge({
    profileDirectory: profile,
    getCwd: () => project,
    registryUrl: () => "http://127.0.0.1:9",
    capabilities: fakeCapabilities,
  });
  return {
    bridge,
    profile,
    project,
    dispose: () => {
      rmSync(profile, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    },
  };
}

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as unknown as Response;
}

function requestUrl(input: string | URL | Request): string {
  return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function storedZip(files: Array<{ name: string; data: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.from(file.data, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const localFull = Buffer.concat([local, name, data]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(localFull);
    centrals.push(Buffer.concat([central, name]));
    offset += localFull.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

test("DSH market reads bundled skills locally without calling the network", async () => {
  const env = makeBridge();
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error("DSH market must not call fetch");
  }) as typeof fetch;
  try {
    const home = await env.bridge.skillshare.command("skillshare.home", { source: "dsh" }) as SkillshareResultMap["skillshare.home"];
    assert.ok((home.stats?.packages ?? 0) > 0);
    assert.equal(home.totalKind, "exact");
    assert.ok(home.recent.length > 0);
    assert.ok(home.recent.every(hit => hit.source === "dsh"));
    assert.ok(home.recent.some(hit => hit.package === "pdf-toolkit" && hit.category === "办公套件"));
    assert.ok(home.recent.some(hit => hit.package === "pdf-toolkit" && hit.tags?.includes("OCR")));

    const search = await env.bridge.skillshare.command("skillshare.search", { source: "dsh", query: "pdf" }) as SkillshareResultMap["skillshare.search"];
    assert.ok(search.hits.length > 0);
    assert.ok(search.hits.every(hit => hit.source === "dsh"));
    assert.ok(search.hits.some(hit => hit.package === "pdf-toolkit"));
    assert.equal(search.totalKind, "exact");
    assert.equal(search.total, search.hits.length);
    assert.equal(search.hasMore, false);

    const categorySearch = await env.bridge.skillshare.command("skillshare.search", { source: "dsh", query: "办公套件" }) as SkillshareResultMap["skillshare.search"];
    assert.ok(categorySearch.hits.some(hit => hit.package === "pdf-toolkit"));

    const detail = await env.bridge.skillshare.command("skillshare.package", { source: "dsh", package: "pdf-toolkit" }) as SkillshareResultMap["skillshare.package"];
    assert.equal(detail.source, "dsh");
    assert.equal(detail.category, "办公套件");
    assert.match(detail.readme ?? "", /category: 办公套件/u);
    assert.match(detail.readme ?? "", /# PDF 处理/u);
    assert.equal(detail.selected?.version.integrity, "bundled:dsh");
    assert.equal(detail.selected?.publisher, "DSH");
    assert.equal(detail.selected?.provenance, "DSH 内置精选技能");
    assert.deepEqual(detail.selected?.files.map(file => file.path), ["SKILL.md"]);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    env.dispose();
  }
});

test("ClawHub market pages the catalog with cursors and marks search results as capped", async () => {
  const env = makeBridge();
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  const remoteItem = {
    slug: "remote-pdf",
    ownerHandle: "alice",
    summary: "Remote PDF toolkit",
    stats: { downloads: 42 },
    latestVersion: { version: "2.1.0" },
    updatedAt: 1000,
    install: { reference: "alice/remote-pdf" },
  };
  const secondItem = {
    slug: "remote-notes",
    ownerHandle: "alice",
    summary: "Remote notes toolkit",
    stats: { downloads: 7 },
    latestVersion: { version: "1.0.0" },
    updatedAt: 2000,
    install: { reference: "alice/remote-notes" },
  };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(requestUrl(input));
    requested.push(url.toString());
    if (url.pathname === "/api/v1/skills") {
      if (url.searchParams.get("cursor") === "cursor-2") return jsonResponse({ items: [remoteItem, secondItem], nextCursor: "cursor-3" });
      return jsonResponse({ items: [remoteItem], nextCursor: "cursor-2" });
    }
    if (url.pathname === "/api/v1/search") return jsonResponse({ results: [remoteItem] });
    if (url.pathname === "/api/v1/skills/remote-pdf") {
      return jsonResponse({
        skill: { summary: "Remote PDF toolkit", topics: ["pdf"], tags: { latest: "2.1.0" }, updatedAt: 1000 },
        latestVersion: { version: "2.1.0", license: "MIT", createdAt: 1000 },
      });
    }
    return jsonResponse({});
  }) as typeof fetch;
  try {
    const home = await env.bridge.skillshare.command("skillshare.home", { source: "clawhub" }) as SkillshareResultMap["skillshare.home"];
    assert.equal(home.recent.length, 1);
    assert.equal(home.recent[0]?.package, "alice/remote-pdf");
    assert.equal(home.recent[0]?.source, "clawhub");
    assert.equal(home.totalKind, "unknown");
    assert.equal(home.stats?.packages, undefined);
    assert.equal(requested.filter(url => url.includes("/api/v1/skills?")).length, 3);

    const search = await env.bridge.skillshare.command("skillshare.search", { source: "clawhub", query: "pdf" }) as SkillshareResultMap["skillshare.search"];
    assert.equal(search.hits.length, 1);
    assert.equal(search.hits[0]?.package, "alice/remote-pdf");
    assert.equal(search.hits[0]?.source, "clawhub");
    assert.equal(search.totalKind, "capped");
    assert.equal(search.searchCapped, true);
    assert.equal(search.hasMore, false);
    assert.equal(search.total, undefined);
    assert.ok(requested.some(url => url.includes("/api/v1/search?q=pdf&limit=100")));

    const firstPage = await env.bridge.skillshare.command("skillshare.search", { source: "clawhub", query: "", sort: "downloads" }) as SkillshareResultMap["skillshare.search"];
    assert.equal(firstPage.hits[0]?.package, "alice/remote-pdf");
    assert.equal(firstPage.totalKind, "unknown");
    assert.equal(firstPage.total, undefined);
    assert.equal(firstPage.hasMore, true);
    assert.equal(firstPage.nextCursor, "cursor-2");
    assert.equal(firstPage.perPage, 48);
    assert.ok(requested.some(url => url.includes("/api/v1/skills?limit=48&sort=downloads")));

    const secondPage = await env.bridge.skillshare.command("skillshare.search", { source: "clawhub", query: "", sort: "downloads", cursor: firstPage.nextCursor }) as SkillshareResultMap["skillshare.search"];
    assert.deepEqual(secondPage.hits.map(hit => hit.package), ["alice/remote-pdf", "alice/remote-notes"]);
    assert.equal(secondPage.hasMore, true);
    assert.equal(secondPage.nextCursor, "cursor-3");
    assert.ok(secondPage.hits.every(hit => hit.source === "clawhub"));
    assert.ok(requested.some(url => url.includes("cursor=cursor-2")));

    const detail = await env.bridge.skillshare.command("skillshare.package", { source: "clawhub", package: "alice/remote-pdf" }) as SkillshareResultMap["skillshare.package"];
    assert.equal(detail.source, "clawhub");
    assert.equal(detail.readme, undefined);
    assert.equal(detail.selected?.publisher, "alice");
    assert.match(detail.selected?.provenance ?? "", /ClawHub · MIT/u);
    assert.equal(detail.versions[0]?.version, "2.1.0");
    assert.ok(requested.some(url => url.includes("/api/v1/skills/remote-pdf?owner=alice")));
  } finally {
    globalThis.fetch = originalFetch;
    env.dispose();
  }
});

test("install review and execution stay isolated by market source", async () => {
  const env = makeBridge();
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error("source-isolated local operations must not call fetch");
  }) as typeof fetch;
  try {
    const prepared = await env.bridge.skillshare.command("skillshare.prepare", {
      source: "dsh",
      action: { type: "install", specs: ["pdf-toolkit"], scope: "project", source: "dsh" },
    }) as SkillshareResultMap["skillshare.prepare"];
    assert.equal(prepared.review.source, "dsh");
    assert.equal(prepared.review.changes[0]?.package, "pdf-toolkit");
    assert.equal(prepared.review.changes[0]?.to, "1.0.0");
    assert.equal(prepared.review.files[0]?.path, "pdf-toolkit/SKILL.md");

    const executed = await env.bridge.skillshare.command("skillshare.execute", {
      id: prepared.review.id,
      digest: prepared.review.digest,
      allowScripts: false,
      allowSecrets: false,
    }) as SkillshareResultMap["skillshare.execute"];
    assert.equal(executed.action.state, "completed");
    assert.match(executed.action.message ?? "", /DSH 市场：pdf-toolkit/u);
    assert.ok(existsSync(join(env.project, ".dsh", "skills", "pdf-toolkit", "SKILL.md")));

    const installed = await env.bridge.skillshare.command("skillshare.installed", {}) as SkillshareResultMap["skillshare.installed"];
    assert.ok(installed.skills.some(row => row.package === "pdf-toolkit" && row.scope === "project" && row.version === "1.0.0"));

    const clawPrepared = await env.bridge.skillshare.command("skillshare.prepare", {
      source: "clawhub",
      action: { type: "install", specs: ["pdf-toolkit"], scope: "project", source: "clawhub" },
    }) as SkillshareResultMap["skillshare.prepare"];
    assert.equal(clawPrepared.review.source, "clawhub");
    assert.equal(clawPrepared.review.changes.length, 0);
    assert.equal(clawPrepared.review.files.length, 0);
    const clawExecuted = await env.bridge.skillshare.command("skillshare.execute", {
      id: clawPrepared.review.id,
      digest: clawPrepared.review.digest,
      allowScripts: false,
      allowSecrets: false,
    }) as SkillshareResultMap["skillshare.execute"];
    assert.equal(clawExecuted.action.state, "failed");
    assert.match(clawExecuted.action.message ?? "", /ClawHub 需要 owner\/slug/u);

    const wrongSource = await env.bridge.skillshare.command("skillshare.prepare", {
      source: "dsh",
      action: { type: "install", specs: ["alice/remote-pdf"], scope: "project", source: "dsh" },
    }) as SkillshareResultMap["skillshare.prepare"];
    assert.equal(wrongSource.review.changes.length, 0);
    const wrongExecuted = await env.bridge.skillshare.command("skillshare.execute", {
      id: wrongSource.review.id,
      digest: wrongSource.review.digest,
      allowScripts: false,
      allowSecrets: false,
    }) as SkillshareResultMap["skillshare.execute"];
    assert.equal(wrongExecuted.action.state, "failed");
    assert.match(wrongExecuted.action.message ?? "", /DSH 市场中未找到该技能/u);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    env.dispose();
  }
});

test("ClawHub install downloads the selected skill package and records its source metadata", async () => {
  const env = makeBridge();
  const originalFetch = globalThis.fetch;
  const fetched: string[] = [];
  const archive = storedZip([{ name: "SKILL.md", data: "---\nname: remote-pdf\ndescription: Remote PDF\n---\n\n# Remote PDF\n" }]);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(requestUrl(input));
    fetched.push(url.toString());
    if (url.pathname === "/api/v1/skills/remote-pdf") {
      return jsonResponse({
        skill: { summary: "Remote PDF toolkit", topics: ["pdf"], tags: { latest: "2.1.0" }, updatedAt: 1000 },
        latestVersion: { version: "2.1.0", license: "MIT", createdAt: 1000 },
      });
    }
    if (url.pathname === "/api/v1/download") {
      assert.equal(url.searchParams.get("slug"), "remote-pdf");
      assert.equal(url.searchParams.get("owner"), "alice");
      assert.equal(url.searchParams.get("version"), "2.1.0");
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength),
      } as unknown as Response;
    }
    return jsonResponse({});
  }) as typeof fetch;
  try {
    const prepared = await env.bridge.skillshare.command("skillshare.prepare", {
      source: "clawhub",
      action: { type: "install", specs: ["alice/remote-pdf@2.1.0"], scope: "project", source: "clawhub" },
    }) as SkillshareResultMap["skillshare.prepare"];
    assert.equal(prepared.review.source, "clawhub");
    assert.equal(prepared.review.changes[0]?.package, "alice/remote-pdf");
    assert.equal(prepared.review.changes[0]?.to, "2.1.0");
    assert.equal(prepared.review.files[0]?.path, "remote-pdf/SKILL.md");

    const executed = await env.bridge.skillshare.command("skillshare.execute", {
      id: prepared.review.id,
      digest: prepared.review.digest,
      allowScripts: false,
      allowSecrets: false,
    }) as SkillshareResultMap["skillshare.execute"];
    assert.equal(executed.action.state, "completed");
    assert.match(executed.action.message ?? "", /ClawHub：alice\/remote-pdf/u);
    const installedDir = join(env.project, ".dsh", "skills", "remote-pdf");
    assert.ok(existsSync(join(installedDir, "SKILL.md")));
    const meta = JSON.parse(readFileSync(join(installedDir, ".tarness-source.json"), "utf8")) as { owner: string; slug: string; version: string };
    assert.equal(meta.owner, "alice");
    assert.equal(meta.slug, "remote-pdf");
    assert.equal(meta.version, "2.1.0");
    assert.ok(fetched.some(url => url.includes("/api/v1/download?slug=remote-pdf&owner=alice&version=2.1.0")));
  } finally {
    globalThis.fetch = originalFetch;
    env.dispose();
  }
});