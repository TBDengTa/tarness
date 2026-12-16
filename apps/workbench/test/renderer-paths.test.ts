import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRendererDist } from "../src/renderer-paths.js";

test("resolveRendererDist prefers the packaged resources/renderer layout", async () => {
  const root = await mkdtemp(join(tmpdir(), "tarness-renderer-paths-"));
  try {
    const appPath = join(root, "resources", "app");
    await mkdir(join(root, "resources", "renderer", "dist"), { recursive: true });
    await mkdir(join(root, "resources", "workbench-renderer", "dist"), { recursive: true });
    assert.equal(resolveRendererDist(appPath), join(root, "resources", "renderer", "dist"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveRendererDist falls back to the workspace sibling for local dev", async () => {
  const root = await mkdtemp(join(tmpdir(), "tarness-renderer-paths-"));
  try {
    const appPath = join(root, "apps", "workbench");
    await mkdir(join(root, "apps", "workbench-renderer", "dist"), { recursive: true });
    assert.equal(resolveRendererDist(appPath), join(root, "apps", "workbench-renderer", "dist"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});