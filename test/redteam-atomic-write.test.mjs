import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { atomicWriteFileSync } from "../lib/redteam/atomic-write.js";
import { configPathOf, loadPlatformConfig, savePlatformConfig } from "../lib/redteam/platform-config.js";
import { saveMaxAgents, settingsPathOf } from "../lib/redteam/settings.js";

const FIXED_NOW = 1760000000000;

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-round36-atomic-write-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  return dir;
}

function legacyTempPath(file) {
  return `${file}.tmp-${process.pid}-${FIXED_NOW.toString(36)}`;
}

function withLegacyClock(action) {
  const originalNow = Date.now;
  Date.now = () => FIXED_NOW;
  try {
    return action();
  } finally {
    Date.now = originalNow;
  }
}

function tryFileSymlink(t, target, link) {
  try {
    fs.symlinkSync(target, link, "file");
    return true;
  } catch (error) {
    if (["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error?.code)) {
      t.diagnostic(`file symlinks unavailable: ${error.code}`);
      return false;
    }
    throw error;
  }
}

function patchBuiltin(t, moduleObject, key, replacement) {
  const original = moduleObject[key];
  moduleObject[key] = replacement;
  syncBuiltinESMExports();
  t.after(() => {
    moduleObject[key] = original;
    syncBuiltinESMExports();
  });
  return original;
}

test("direct replacement ignores and preserves a file planted at the legacy predictable temp name", (t) => {
  const root = temporaryDirectory(t);
  const file = path.join(root, "settings.json");
  const legacy = legacyTempPath(file);
  const sentinel = "preexisting file at the predictable staging name";
  fs.writeFileSync(file, '{"maxAgents":3}\n');
  fs.writeFileSync(legacy, sentinel);

  withLegacyClock(() => atomicWriteFileSync(file, '{"maxAgents":7}\n'));
  assert.equal(fs.readFileSync(file, "utf8"), '{"maxAgents":7}\n');
  assert.equal(fs.readFileSync(legacy, "utf8"), sentinel);

  withLegacyClock(() => atomicWriteFileSync(file, '{"maxAgents":8}\n'));
  assert.equal(fs.readFileSync(file, "utf8"), '{"maxAgents":8}\n');
  assert.equal(fs.readFileSync(legacy, "utf8"), sentinel);
  assert.deepEqual(fs.readdirSync(root).sort(), ["settings.json", path.basename(legacy)].sort());
});

test("platform configuration updates leave an existing legacy temp-named file untouched", (t) => {
  const root = temporaryDirectory(t);
  const file = configPathOf(root);
  const legacy = legacyTempPath(file);
  fs.writeFileSync(legacy, "unrelated operator file");

  const saved = withLegacyClock(() => savePlatformConfig({ notes: "Round 36 operator update" }, root));
  assert.equal(saved.notes, "Round 36 operator update");
  assert.equal(fs.readFileSync(legacy, "utf8"), "unrelated operator file");
  assert.equal(fs.lstatSync(file).isFile(), true);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).notes, "Round 36 operator update");
  assert.equal(loadPlatformConfig(root).notes, "Round 36 operator update");
  assert.deepEqual(fs.readdirSync(root).sort(), ["config.json", path.basename(legacy)].sort());
});

test("a supported file symlink at the legacy temp name cannot redirect a real settings write", (t) => {
  const root = temporaryDirectory(t);
  const outside = temporaryDirectory(t);
  const file = settingsPathOf(root);
  const legacy = legacyTempPath(file);
  const victim = path.join(outside, "private.txt");
  fs.writeFileSync(victim, "external private bytes");
  if (!tryFileSymlink(t, victim, legacy)) return;

  assert.equal(withLegacyClock(() => saveMaxAgents(root, 7)), 7);
  assert.equal(fs.readFileSync(victim, "utf8"), "external private bytes");
  assert.equal(fs.lstatSync(legacy).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(file).isFile(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { maxAgents: 7 });
  assert.deepEqual(fs.readdirSync(root).sort(), ["settings.json", path.basename(legacy)].sort());
  assert.deepEqual(fs.readdirSync(outside), ["private.txt"]);
});

test("rename failure removes only the owned staging file and preserves the target and legacy path", (t) => {
  const root = temporaryDirectory(t);
  const target = path.join(root, "settings.json");
  const legacy = legacyTempPath(target);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "keep.txt"), "existing directory sentinel");
  fs.writeFileSync(legacy, "legacy path sentinel");

  assert.throws(
    () => withLegacyClock(() => atomicWriteFileSync(target, '{"maxAgents":7}\n')),
    (error) => error instanceof Error && typeof error.code === "string",
  );
  assert.equal(fs.lstatSync(target).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(target, "keep.txt"), "utf8"), "existing directory sentinel");
  assert.equal(fs.readFileSync(legacy, "utf8"), "legacy path sentinel");
  assert.deepEqual(fs.readdirSync(root).sort(), ["settings.json", path.basename(legacy)].sort());
});

test("staging creation is exclusive and refuses an existing randomized path", (t) => {
  const root = temporaryDirectory(t);
  const target = path.join(root, "settings.json");
  const uuid = "00000000-0000-4000-8000-000000000036";
  const collision = `${target}.${process.pid}.${uuid}.tmp`;
  fs.writeFileSync(target, '{"maxAgents":3}\n');
  fs.writeFileSync(collision, "preexisting randomized staging sentinel");
  patchBuiltin(t, crypto, "randomUUID", () => uuid);
  const openCalls = [];
  const originalOpenSync = patchBuiltin(t, fs, "openSync", (...args) => {
    openCalls.push(args);
    return originalOpenSync(...args);
  });

  assert.throws(
    () => atomicWriteFileSync(target, '{"maxAgents":7}\n'),
    (error) => error?.code === "EEXIST",
  );
  assert.deepEqual(openCalls, [[collision, "wx", 0o600]]);
  assert.equal(fs.readFileSync(target, "utf8"), '{"maxAgents":3}\n');
  assert.equal(fs.readFileSync(collision, "utf8"), "preexisting randomized staging sentinel");
  assert.deepEqual(fs.readdirSync(root).sort(), ["settings.json", path.basename(collision)].sort());
});

test("fsync ignores only unsupported codes and a failed sync does not replace the target", (t) => {
  const root = temporaryDirectory(t);
  const target = path.join(root, "settings.json");
  fs.writeFileSync(target, '{"maxAgents":3}\n');
  let failure;
  patchBuiltin(t, fs, "fsyncSync", () => { throw failure; });

  for (const code of ["EINVAL", "ENOTSUP"]) {
    failure = Object.assign(new Error(`synthetic ${code}`), { code });
    atomicWriteFileSync(target, `{"maxAgents":7,"sync":"${code}"}\n`);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), { maxAgents: 7, sync: code });
  }

  const before = fs.readFileSync(target, "utf8");
  const denied = Object.assign(new Error("synthetic fsync failure"), { code: "EIO" });
  failure = denied;
  assert.throws(() => atomicWriteFileSync(target, '{"maxAgents":99}\n'), (error) => error === denied);
  assert.equal(fs.readFileSync(target, "utf8"), before);
  assert.deepEqual(fs.readdirSync(root), ["settings.json"]);
});

test("close failure propagates once without a second close or replacing the target", (t) => {
  const root = temporaryDirectory(t);
  const target = path.join(root, "settings.json");
  fs.writeFileSync(target, '{"maxAgents":3}\n');
  const originalCloseSync = fs.closeSync;
  const denied = Object.assign(new Error("synthetic close failure"), { code: "EIO" });
  let closeCalls = 0;
  patchBuiltin(t, fs, "closeSync", (fd) => {
    closeCalls += 1;
    originalCloseSync(fd);
    throw denied;
  });

  assert.throws(() => atomicWriteFileSync(target, '{"maxAgents":99}\n'), (error) => error === denied);
  assert.equal(closeCalls, 1);
  assert.equal(Object.hasOwn(denied, "cleanupError"), false);
  assert.equal(fs.readFileSync(target, "utf8"), '{"maxAgents":3}\n');
  assert.deepEqual(fs.readdirSync(root), ["settings.json"]);
});
