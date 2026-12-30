import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { hookDenySettingsPath, loadHookDenySettings, saveHookDenySettings } from "../lib/hooks-deny.js";

const FIXED_NOW = 1760000000000;

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-round37-hooks-deny-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  return dir;
}

function legacyTempPath(file) {
  return `${file}.${process.pid}.${FIXED_NOW}.tmp`;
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

test("hooks-deny settings ignore and preserve a file planted at the legacy predictable temp name", (t) => {
  const root = temporaryDirectory(t);
  const file = hookDenySettingsPath(root);
  const legacy = legacyTempPath(file);
  const sentinel = "preexisting file at the predictable staging name";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{\n  "hooksDenyBypass": true\n}\n');
  fs.writeFileSync(legacy, sentinel);

  const saved = withLegacyClock(() => saveHookDenySettings(root, { hooksDenyBypass: false }));
  assert.deepEqual(saved, { ok: true, hooksDenyBypass: false, path: file });
  assert.equal(fs.readFileSync(file, "utf8"), '{\n  "hooksDenyBypass": false\n}\n');
  assert.equal(fs.readFileSync(legacy, "utf8"), sentinel);
  assert.equal(loadHookDenySettings(root).hooksDenyBypass, false);

  const restored = withLegacyClock(() => saveHookDenySettings(root, { hooksDenyBypass: true }));
  assert.equal(restored.hooksDenyBypass, true);
  assert.equal(fs.readFileSync(file, "utf8"), '{\n  "hooksDenyBypass": true\n}\n');
  assert.equal(fs.readFileSync(legacy, "utf8"), sentinel);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ["hooks-deny.json", path.basename(legacy)].sort());
});

test("a supported legacy temp-name file symlink cannot redirect a real hooks-deny save", (t) => {
  const root = temporaryDirectory(t);
  const outside = temporaryDirectory(t);
  const file = hookDenySettingsPath(root);
  const legacy = legacyTempPath(file);
  const victim = path.join(outside, "private.txt");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{\n  "hooksDenyBypass": true\n}\n');
  fs.writeFileSync(victim, "external private bytes");
  if (!tryFileSymlink(t, victim, legacy)) return;

  const saved = withLegacyClock(() => saveHookDenySettings(root, { hooksDenyBypass: false }));
  assert.equal(saved.hooksDenyBypass, false);
  assert.equal(fs.readFileSync(victim, "utf8"), "external private bytes");
  assert.equal(fs.lstatSync(legacy).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(file).isFile(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { hooksDenyBypass: false });
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ["hooks-deny.json", path.basename(legacy)].sort());
  assert.deepEqual(fs.readdirSync(outside), ["private.txt"]);
});

test("a rename failure removes only the owned randomized stage and preserves the target and legacy path", (t) => {
  const root = temporaryDirectory(t);
  const target = hookDenySettingsPath(root);
  const legacy = legacyTempPath(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '{\n  "hooksDenyBypass": true\n}\n');
  fs.writeFileSync(legacy, "legacy path sentinel");
  const denied = Object.assign(new Error("synthetic rename failure"), { code: "EACCES" });
  const renames = [];
  patchBuiltin(t, fs, "renameSync", (from, to) => {
    renames.push([from, to]);
    throw denied;
  });
  assert.throws(
    () => withLegacyClock(() => saveHookDenySettings(root, { hooksDenyBypass: false })),
    (error) => error === denied,
  );
  assert.equal(renames.length, 1);
  assert.equal(renames[0][1], target);
  assert.match(path.basename(renames[0][0]), /^hooks-deny\.json\.\d+\.[0-9a-f-]{36}\.tmp$/);
  assert.equal(fs.readFileSync(target, "utf8"), '{\n  "hooksDenyBypass": true\n}\n');
  assert.equal(fs.readFileSync(legacy, "utf8"), "legacy path sentinel");
  assert.deepEqual(fs.readdirSync(path.dirname(target)).sort(), ["hooks-deny.json", path.basename(legacy)].sort());
});

test("hooks-deny staging creation is exclusive and refuses an existing randomized path", (t) => {
  const root = temporaryDirectory(t);
  const target = hookDenySettingsPath(root);
  const legacy = legacyTempPath(target);
  const uuid = "00000000-0000-4000-8000-000000000037";
  const collision = `${target}.${process.pid}.${uuid}.tmp`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '{\n  "hooksDenyBypass": true\n}\n');
  fs.writeFileSync(legacy, "legacy path sentinel");
  fs.writeFileSync(collision, "preexisting randomized staging sentinel");
  patchBuiltin(t, crypto, "randomUUID", () => uuid);
  const openCalls = [];
  const originalOpenSync = patchBuiltin(t, fs, "openSync", (...args) => {
    openCalls.push(args);
    return originalOpenSync(...args);
  });

  assert.throws(
    () => withLegacyClock(() => saveHookDenySettings(root, { hooksDenyBypass: false })),
    (error) => error?.code === "EEXIST",
  );
  assert.deepEqual(openCalls, [[collision, "wx", 0o600]]);
  assert.equal(fs.readFileSync(target, "utf8"), '{\n  "hooksDenyBypass": true\n}\n');
  assert.equal(fs.readFileSync(legacy, "utf8"), "legacy path sentinel");
  assert.equal(fs.readFileSync(collision, "utf8"), "preexisting randomized staging sentinel");
  assert.deepEqual(fs.readdirSync(path.dirname(target)).sort(), ["hooks-deny.json", path.basename(legacy), path.basename(collision)].sort());
});

test("hooks-deny fsync ignores only unsupported codes and a failed sync does not replace the target", (t) => {
  const root = temporaryDirectory(t);
  const target = hookDenySettingsPath(root);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '{\n  "hooksDenyBypass": true\n}\n');
  let failure;
  patchBuiltin(t, fs, "fsyncSync", () => { throw failure; });

  for (const code of ["EINVAL", "ENOTSUP"]) {
    failure = Object.assign(new Error(`synthetic ${code}`), { code });
    const expected = code === "EINVAL";
    const saved = saveHookDenySettings(root, { hooksDenyBypass: expected });
    assert.equal(saved.hooksDenyBypass, expected);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), { hooksDenyBypass: expected });
  }

  const before = fs.readFileSync(target, "utf8");
  const denied = Object.assign(new Error("synthetic fsync failure"), { code: "EIO" });
  failure = denied;
  assert.throws(() => saveHookDenySettings(root, { hooksDenyBypass: false }), (error) => error === denied);
  assert.equal(fs.readFileSync(target, "utf8"), before);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["hooks-deny.json"]);
});

test("a hooks-deny write failure propagates the original error and removes only its owned stage", (t) => {
  const root = temporaryDirectory(t);
  const target = hookDenySettingsPath(root);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '{\n  "hooksDenyBypass": true\n}\n');
  const denied = Object.assign(new Error("synthetic ENOSPC while writing hooks-deny settings"), { code: "ENOSPC" });
  patchBuiltin(t, fs, "writeFileSync", () => { throw denied; });

  assert.throws(() => saveHookDenySettings(root, { hooksDenyBypass: false }), (error) => error === denied);
  assert.equal(Object.hasOwn(denied, "cleanupError"), false);
  assert.equal(fs.readFileSync(target, "utf8"), '{\n  "hooksDenyBypass": true\n}\n');
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["hooks-deny.json"]);
});

test("a hooks-deny write failure stays primary when secondary close cleanup also fails", (t) => {
  const root = temporaryDirectory(t);
  const target = hookDenySettingsPath(root);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '{\n  "hooksDenyBypass": true\n}\n');
  const writeDenied = Object.assign(new Error("synthetic ENOSPC while writing hooks-deny settings"), { code: "ENOSPC" });
  const closeDenied = Object.assign(new Error("synthetic EIO while closing hooks-deny settings"), { code: "EIO" });
  const originalCloseSync = fs.closeSync;
  let closeCalls = 0;
  patchBuiltin(t, fs, "writeFileSync", () => { throw writeDenied; });
  patchBuiltin(t, fs, "closeSync", (fd) => {
    closeCalls += 1;
    originalCloseSync(fd);
    throw closeDenied;
  });

  assert.throws(() => saveHookDenySettings(root, { hooksDenyBypass: false }), (error) => error === writeDenied);
  assert.equal(writeDenied.cleanupError, closeDenied);
  assert.equal(Object.keys(writeDenied).includes("cleanupError"), false);
  assert.equal(closeCalls, 1);
  assert.equal(fs.readFileSync(target, "utf8"), '{\n  "hooksDenyBypass": true\n}\n');
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["hooks-deny.json"]);
});

test("a hooks-deny close failure propagates once without a second close or replacing the target", (t) => {
  const root = temporaryDirectory(t);
  const target = hookDenySettingsPath(root);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '{\n  "hooksDenyBypass": true\n}\n');
  const originalCloseSync = fs.closeSync;
  const denied = Object.assign(new Error("synthetic close failure"), { code: "EIO" });
  let closeCalls = 0;
  patchBuiltin(t, fs, "closeSync", (fd) => {
    closeCalls += 1;
    originalCloseSync(fd);
    throw denied;
  });

  assert.throws(() => saveHookDenySettings(root, { hooksDenyBypass: false }), (error) => error === denied);
  assert.equal(closeCalls, 1);
  assert.equal(Object.hasOwn(denied, "cleanupError"), false);
  assert.equal(fs.readFileSync(target, "utf8"), '{\n  "hooksDenyBypass": true\n}\n');
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["hooks-deny.json"]);
});
