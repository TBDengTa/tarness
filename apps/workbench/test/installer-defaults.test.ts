import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseInstallerDefaultsOutput, seedUpdatePrefsFromInstaller } from "../src/installer-defaults.js";
import { createUpdatePrefsStore } from "../src/update-prefs-store.js";

test("installer registry output is parsed into AutoUpdate and UpdateChannel defaults", () => {
  const output = [
    "",
    "HKEY_CURRENT_USER\\Software\\Tarness",
    "    InstallDir    REG_SZ    C:\\Users\\me\\AppData\\Local\\Programs\\Tarness",
    "    StorageRoot    REG_SZ    D:\\TarnessData",
    "    AutoUpdate    REG_SZ    0",
    "    UpdateChannel    REG_SZ    canary",
    "",
  ].join("\r\n");
  assert.deepEqual(parseInstallerDefaultsOutput(output), { autoUpdate: false, channel: "canary" });
  assert.deepEqual(parseInstallerDefaultsOutput("HKEY_CURRENT_USER\\Software\\Tarness\r\n"), {});
  assert.deepEqual(parseInstallerDefaultsOutput("    AutoUpdate    REG_SZ    1\r\n"), { autoUpdate: true });
  assert.deepEqual(parseInstallerDefaultsOutput("    UpdateChannel    REG_SZ    STABLE\r\n"), { channel: "stable" });
});

test("installer defaults seed update-prefs.json only on first launch", async () => {
  const appDataDirectory = await mkdtemp(join(tmpdir(), "tarness-installer-defaults-"));
  const seeded = await seedUpdatePrefsFromInstaller({
    appDataDirectory,
    readDefaults: () => ({ autoUpdate: false, channel: "canary" }),
  });
  assert.equal(seeded?.autoCheck, false);
  assert.equal(seeded?.autoDownload, false);
  assert.equal(seeded?.runtimeChannel, "canary");
  const written = JSON.parse(await readFile(join(appDataDirectory, "update-prefs.json"), "utf8"));
  assert.equal(written.autoCheck, false);
  assert.equal(written.autoDownload, false);
  assert.equal(written.runtimeChannel, "canary");

  // 之后的启动即使安装器注册表还有值，也不能覆盖用户已经生效的设置
  const again = await seedUpdatePrefsFromInstaller({
    appDataDirectory,
    readDefaults: () => ({ autoUpdate: true, channel: "stable" }),
  });
  assert.equal(again, undefined);
  const prefs = await createUpdatePrefsStore({ appDataDirectory }).read();
  assert.equal(prefs.runtimeChannel, "canary");
  assert.equal(prefs.autoCheck, false);
});

test("installer defaults leave user-edited prefs untouched and skip writing when nothing was chosen", async () => {
  const editedDirectory = await mkdtemp(join(tmpdir(), "tarness-installer-edited-"));
  await writeFile(join(editedDirectory, "update-prefs.json"), JSON.stringify({ autoCheck: true, runtimeChannel: "stable" }), "utf8");
  const kept = await seedUpdatePrefsFromInstaller({
    appDataDirectory: editedDirectory,
    readDefaults: () => ({ autoUpdate: false, channel: "canary" }),
  });
  assert.equal(kept, undefined);
  const pref = await createUpdatePrefsStore({ appDataDirectory: editedDirectory }).read();
  assert.equal(pref.autoCheck, true);
  assert.equal(pref.runtimeChannel, "stable");

  const emptyDirectory = await mkdtemp(join(tmpdir(), "tarness-installer-empty-"));
  const skipped = await seedUpdatePrefsFromInstaller({ appDataDirectory: emptyDirectory, readDefaults: () => ({}) });
  assert.equal(skipped, undefined);
  assert.equal(existsSync(join(emptyDirectory, "update-prefs.json")), false);
});