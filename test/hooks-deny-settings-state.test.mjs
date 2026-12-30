import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { hookDenySettingsPath, loadHookDenySettings, saveHookDenySettings } from "../lib/hooks-deny.js";

const STATE_ERROR = "Hooks-deny settings are corrupt or unavailable; refusing to overwrite them.";

function temporaryParent(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-round40-hooks-deny-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  return parent;
}

function settingsFixture(parent, name) {
  const root = path.join(parent, name);
  const file = hookDenySettingsPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { root, file };
}

function assertRefused(action) {
  let raised;
  try {
    action();
  } catch (error) {
    raised = error;
  }
  assert.equal(raised?.message, STATE_ERROR);
  assert.equal(Object.hasOwn(raised, "cause"), true);
  assert.equal(raised.cause instanceof Error, true);
  assert.equal(raised.message.includes(path.sep), false);
  return raised;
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

test("first save and valid regular settings keep their existing behavior and canonical shape", (t) => {
  const parent = temporaryParent(t);
  const { root, file } = settingsFixture(parent, "healthy");
  fs.rmSync(file, { force: true });
  assert.equal(fs.existsSync(file), false);

  assert.deepEqual(saveHookDenySettings(root, {}), { ok: true, hooksDenyBypass: true, path: file });
  assert.equal(fs.readFileSync(file, "utf8"), '{\n  "hooksDenyBypass": true\n}\n');
  assert.deepEqual(saveHookDenySettings(root, { hooksDenyBypass: false }), { ok: true, hooksDenyBypass: false, path: file });
  assert.equal(fs.readFileSync(file, "utf8"), '{\n  "hooksDenyBypass": false\n}\n');
  assert.equal(loadHookDenySettings(root).hooksDenyBypass, false);

  fs.writeFileSync(file, '{"hooksDenyBypass":false,"extension":{"legacy":true}}\n');
  assert.equal(loadHookDenySettings(root).hooksDenyBypass, false);
  const retained = saveHookDenySettings(root, { hooksDenyBypass: "not-a-boolean", ignored: true });
  assert.equal(retained.ok, true);
  assert.equal(retained.hooksDenyBypass, false);
  assert.equal(fs.readFileSync(file, "utf8"), '{\n  "hooksDenyBypass": false\n}\n');

  fs.writeFileSync(file, "{}\n");
  assert.equal(loadHookDenySettings(root).hooksDenyBypass, true);
  assert.equal(saveHookDenySettings(root, { hooksDenyBypass: false }).hooksDenyBypass, false);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["hooks-deny.json"]);
});

test("corrupt, wrong-shape and non-boolean regular settings are refused without rewriting bytes", (t) => {
  const parent = temporaryParent(t);
  const documents = [
    ["empty", ""],
    ["whitespace", "  \n"],
    ["truncated", "{"],
    ["trailing", '{"hooksDenyBypass":false} trailing\n'],
    ["null", "null\n"],
    ["boolean", "true\n"],
    ["number", "7\n"],
    ["string", '"settings"\n'],
    ["empty-array", "[]\n"],
    ["array-value", '[{"hooksDenyBypass":false}]\n'],
    ["string-value", '{"hooksDenyBypass":"false"}\n'],
    ["number-value", '{"hooksDenyBypass":0}\n'],
    ["null-value", '{"hooksDenyBypass":null}\n'],
    ["object-value", '{"hooksDenyBypass":{}}\n'],
    ["array-boolean", '{"hooksDenyBypass":[]}\n'],
    ["proto-key", '{"hooksDenyBypass":false,"__proto__":{"polluted":true}}\n'],
    ["constructor-key", '{"hooksDenyBypass":false,"constructor":{"prototype":{"polluted":true}}}\n'],
    ["prototype-key", '{"hooksDenyBypass":false,"prototype":{"polluted":true}}\n'],
  ];

  for (const [label, document] of documents) {
    const { root, file } = settingsFixture(parent, label);
    fs.writeFileSync(file, document);
    const sibling = path.join(path.dirname(file), "unrelated.txt");
    fs.writeFileSync(sibling, "unrelated operator bytes");
    const before = fs.readFileSync(file);

    assert.equal(typeof loadHookDenySettings(root).hooksDenyBypass, "boolean", `${label}: load remains non-throwing`);
    assertRefused(() => saveHookDenySettings(root, {}));
    assertRefused(() => saveHookDenySettings(root, { hooksDenyBypass: false }));
    assert.equal(Buffer.compare(fs.readFileSync(file), before), 0, `${label}: original bytes preserved`);
    assert.equal(fs.readFileSync(sibling, "utf8"), "unrelated operator bytes");
    assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ["hooks-deny.json", "unrelated.txt"], `${label}: no owned stage`);
  }
});

test("a directory at the settings leaf is refused without removing its contents", (t) => {
  const parent = temporaryParent(t);
  const { root, file } = settingsFixture(parent, "directory");
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, "keep.txt"), "directory sentinel");
  const sibling = path.join(path.dirname(file), "unrelated.txt");
  fs.writeFileSync(sibling, "sibling sentinel");

  assert.equal(loadHookDenySettings(root).hooksDenyBypass, true);
  assertRefused(() => saveHookDenySettings(root, { hooksDenyBypass: false }));
  assert.equal(fs.lstatSync(file).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(file, "keep.txt"), "utf8"), "directory sentinel");
  assert.equal(fs.readFileSync(sibling, "utf8"), "sibling sentinel");
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ["hooks-deny.json", "unrelated.txt"]);
});

test("live and dangling settings links are refused without touching their targets", (t) => {
  const parent = temporaryParent(t);
  const { root, file } = settingsFixture(parent, "links");
  const victim = path.join(parent, "private.txt");
  fs.writeFileSync(victim, "external private bytes");
  if (!tryFileSymlink(t, victim, file)) return;

  assert.equal(loadHookDenySettings(root).hooksDenyBypass, true);
  assertRefused(() => saveHookDenySettings(root, { hooksDenyBypass: false }));
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(victim, "utf8"), "external private bytes");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["hooks-deny.json"]);

  fs.unlinkSync(file);
  const absent = path.join(parent, "must-not-be-created.txt");
  if (!tryFileSymlink(t, absent, file)) return;
  assert.equal(loadHookDenySettings(root).hooksDenyBypass, true);
  assertRefused(() => saveHookDenySettings(root, { hooksDenyBypass: false }));
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  assert.equal(fs.existsSync(absent), false);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["hooks-deny.json"]);
});

test("an interrupted strict read returns the fixed error and preserves valid settings", (t) => {
  const parent = temporaryParent(t);
  const { root, file } = settingsFixture(parent, "read-failure");
  const originalText = '{\n  "hooksDenyBypass": false\n}\n';
  fs.writeFileSync(file, originalText);
  const originalRead = fs.readFileSync;
  const denied = Object.assign(new Error("synthetic read failure"), { code: "EIO" });
  fs.readFileSync = function patchedRead(candidate, ...rest) {
    if (candidate === file) throw denied;
    return originalRead.call(fs, candidate, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.readFileSync = originalRead;
    syncBuiltinESMExports();
  });

  assert.equal(loadHookDenySettings(root).hooksDenyBypass, true);
  const raised = assertRefused(() => saveHookDenySettings(root, { hooksDenyBypass: true }));
  assert.equal(raised.cause, denied);
  assert.equal(originalRead.call(fs, file, "utf8"), originalText);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["hooks-deny.json"]);
});

test("a non-directory parent is reported as the fixed state error without replacing it", (t) => {
  const parent = temporaryParent(t);
  const root = path.join(parent, "blocked-home");
  fs.mkdirSync(root);
  const blockedParent = path.join(root, "dsh-purge");
  fs.writeFileSync(blockedParent, "parent file sentinel");

  assert.equal(loadHookDenySettings(root).hooksDenyBypass, true);
  assertRefused(() => saveHookDenySettings(root, { hooksDenyBypass: false }));
  assert.equal(fs.lstatSync(blockedParent).isFile(), true);
  assert.equal(fs.readFileSync(blockedParent, "utf8"), "parent file sentinel");
  assert.deepEqual(fs.readdirSync(root), ["dsh-purge"]);
});
