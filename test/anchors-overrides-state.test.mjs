import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  OVERRIDES_FILE,
  applyOverrides,
  clearOverride,
  readOverrides,
  writeOverride,
} from "../lib/anchors.js";

const STATE_ERROR = "Anchor overrides are corrupt or unavailable; refusing to overwrite them.";
const RESERVED_ARGUMENT_ERROR = "Anchor override keys may not use __proto__, constructor, or prototype.";

function temporaryParent(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-round41-anchors-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  return parent;
}

function fixture(parent, name) {
  const root = path.join(parent, name);
  const dir = path.join(root, "dsh-purge");
  const file = path.join(dir, OVERRIDES_FILE);
  fs.mkdirSync(dir, { recursive: true });
  return { root, dir, file };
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

function patchBuiltin(t, owner, key, replacement) {
  const original = owner[key];
  owner[key] = replacement;
  syncBuiltinESMExports();
  t.after(() => {
    owner[key] = original;
    syncBuiltinESMExports();
  });
  return original;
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

test("healthy writes, partial clears, full clears, and runtime application keep their shapes", (t) => {
  const parent = temporaryParent(t);
  const { root, dir, file } = fixture(parent, "healthy");
  assert.equal(fs.existsSync(file), false);

  const first = writeOverride(root, 24, 0, "first pattern", { host: "0.2.1" });
  assert.deepEqual(Object.keys(first), ["24"]);
  assert.deepEqual(Object.keys(first["24"]), ["0"]);
  assert.equal(first["24"]["0"].pattern, "first pattern");
  assert.equal(first["24"]["0"].host, "0.2.1");
  assert.match(first["24"]["0"].at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify(first, null, 2));
  assert.deepEqual(readOverrides(root), first);
  const patch = { id: 24, replacements: [{ pattern: "before", replace: "after" }] };
  assert.deepEqual(applyOverrides(patch, readOverrides(root)).replacements, [
    { pattern: "first pattern", replace: "after" },
  ]);

  const second = writeOverride(root, 24, 1, "second pattern");
  assert.deepEqual(Object.keys(second["24"]), ["0", "1"]);
  const third = writeOverride(root, 25, 0, "other patch");
  assert.deepEqual(Object.keys(third), ["24", "25"]);
  assert.deepEqual(readOverrides(root), third);

  const partial = clearOverride(root, 24, 1);
  assert.deepEqual(Object.keys(partial["24"]), ["0"]);
  assert.deepEqual(Object.keys(partial), ["24", "25"]);
  assert.deepEqual(readOverrides(root), partial);

  const without24 = clearOverride(root, 24);
  assert.deepEqual(Object.keys(without24), ["25"]);
  assert.deepEqual(readOverrides(root), without24);
  assert.deepEqual(clearOverride(root, 24), without24);

  const cleared = clearOverride(root, 25);
  assert.deepEqual(cleared, {});
  assert.deepEqual(readOverrides(root), {});
  assert.equal(fs.readFileSync(file, "utf8"), "{}");
  assert.deepEqual(fs.readdirSync(dir), [OVERRIDES_FILE]);

  fs.writeFileSync(file, '{"24":{"0":{"pattern":"legacy pattern without timestamp"}}}\n');
  assert.deepEqual(readOverrides(root), { 24: { 0: { pattern: "legacy pattern without timestamp" } } });
});

test("lenient runtime reads ignore malformed and reserved-key documents", (t) => {
  const parent = temporaryParent(t);
  const { root, file } = fixture(parent, "reads");
  const invalid = [
    ["empty", ""],
    ["truncated", "{"],
    ["null", "null\n"],
    ["empty-array", "[]\n"],
    ["array-document", '[{"24":{"0":{"pattern":"keep"}}}]\n'],
    ["proto-document", '{"__proto__":{"24":{"0":{"pattern":"polluted"}}}}\n'],
    ["constructor-document", '{"constructor":{"prototype":{"polluted":true}}}\n'],
    ["array-patch", '{"24":[]}\n'],
    ["bad-entry", '{"24":{"0":"not an object"}}\n'],
    ["missing-pattern", '{"24":{"0":{"at":"2026-01-01T00:00:00.000Z"}}}\n'],
    ["empty-pattern", '{"24":{"0":{"pattern":""}}}\n'],
    ["reserved-index", '{"24":{"__proto__":{"pattern":"polluted"}}}\n'],
    ["reserved-entry-key", '{"24":{"0":{"pattern":"visible","__proto__":{"polluted":true}}}}\n'],
  ];
  for (const [label, document] of invalid) {
    fs.writeFileSync(file, document);
    assert.deepEqual(readOverrides(root), {}, `${label}: read falls back without throwing`);
  }
});

test("corrupt, wrong-shape, and reserved-key documents are refused by writes and clears", (t) => {
  const parent = temporaryParent(t);
  const { root, file } = fixture(parent, "invalid");
  const invalid = [
    ["empty", ""],
    ["whitespace", "  \n"],
    ["truncated", "{"],
    ["trailing", '{"24":{"0":{"pattern":"keep"}}} trailing\n'],
    ["null", "null\n"],
    ["boolean", "true\n"],
    ["number", "7\n"],
    ["string", '"overrides"\n'],
    ["empty-array", "[]\n"],
    ["array-document", '[{"24":{"0":{"pattern":"keep"}}}]\n'],
    ["reserved-proto", '{"__proto__":{"24":{"0":{"pattern":"keep"}}}}\n'],
    ["reserved-constructor", '{"constructor":{"24":{"0":{"pattern":"keep"}}}}\n'],
    ["reserved-prototype", '{"prototype":{"24":{"0":{"pattern":"keep"}}}}\n'],
    ["array-patch", '{"24":[]}\n'],
    ["null-patch", '{"24":null}\n'],
    ["string-patch", '{"24":"text"}\n'],
    ["reserved-index", '{"24":{"__proto__":{"pattern":"keep"}}}\n'],
    ["null-entry", '{"24":{"0":null}}\n'],
    ["array-entry", '{"24":{"0":[]}}\n'],
    ["string-entry", '{"24":{"0":"text"}}\n'],
    ["missing-pattern", '{"24":{"0":{"at":"2026-01-01T00:00:00.000Z"}}}\n'],
    ["empty-pattern", '{"24":{"0":{"pattern":""}}}\n'],
    ["number-pattern", '{"24":{"0":{"pattern":7}}}\n'],
    ["reserved-entry-proto", '{"24":{"0":{"pattern":"keep","__proto__":{"polluted":true}}}}\n'],
    ["reserved-entry-constructor", '{"24":{"0":{"pattern":"keep","constructor":{"prototype":{"polluted":true}}}}}\n'],
    ["reserved-entry-prototype", '{"24":{"0":{"pattern":"keep","prototype":{"polluted":true}}}}\n'],
  ];

  for (const [label, document] of invalid) {
    const caseFixture = fixture(parent, label);
    fs.writeFileSync(caseFixture.file, document);
    const sibling = path.join(caseFixture.dir, "unrelated.txt");
    fs.writeFileSync(sibling, "unrelated operator bytes");
    const before = fs.readFileSync(caseFixture.file);

    assertRefused(() => writeOverride(caseFixture.root, 24, 0, "replacement"));
    assert.equal(Buffer.compare(fs.readFileSync(caseFixture.file), before), 0, `${label}: write preserved bytes`);
    assertRefused(() => clearOverride(caseFixture.root, 24, 0));
    assert.equal(Buffer.compare(fs.readFileSync(caseFixture.file), before), 0, `${label}: clear preserved bytes`);
    assert.equal(fs.readFileSync(sibling, "utf8"), "unrelated operator bytes");
    assert.deepEqual(
      fs.readdirSync(caseFixture.dir).sort(),
      [OVERRIDES_FILE, "unrelated.txt"],
      `${label}: no owned stage remains`,
    );
  }

});

test("reserved patch keys, index keys, and invalid patterns are rejected before any mutation", (t) => {
  const parent = temporaryParent(t);
  const { root, file } = fixture(parent, "arguments");
  const original = '{"24":{}}\n';
  fs.writeFileSync(file, original);

  for (const key of ["__proto__", "constructor", "prototype"]) {
    try {
      assert.throws(() => writeOverride(root, key, "99", "blocked"), { name: "TypeError", message: RESERVED_ARGUMENT_ERROR });
      assert.throws(() => writeOverride(root, 24, key, "blocked"), { name: "TypeError", message: RESERVED_ARGUMENT_ERROR });
      assert.throws(() => clearOverride(root, key, "99"), { name: "TypeError", message: RESERVED_ARGUMENT_ERROR });
      assert.throws(() => clearOverride(root, 24, key), { name: "TypeError", message: RESERVED_ARGUMENT_ERROR });
    } finally {
      delete Object.prototype["99"];
      delete Object["99"];
    }
    assert.equal(Object.hasOwn(Object.prototype, "99"), false);
    assert.equal(Object.hasOwn(Object, "99"), false);
  }
  for (const pattern of ["", null, 7, {}]) {
    assert.throws(() => writeOverride(root, 24, 0, pattern), TypeError);
  }
  for (const key of ["__proto__", "constructor", "prototype"]) {
    const extra = JSON.parse(`{"${key}":{"pattern":"polluted"}}`);
    assert.throws(() => writeOverride(root, 24, 0, "replacement", extra), { name: "TypeError", message: RESERVED_ARGUMENT_ERROR });
  }
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [OVERRIDES_FILE]);
  assert.deepEqual(readOverrides(root), { 24: {} });
});

test("runtime application ignores inherited, malformed, and reserved override maps", () => {
  const patch = { id: 24, replacements: [{ pattern: "before", replace: "after" }] };
  assert.equal(applyOverrides(patch, null), patch);
  assert.equal(applyOverrides(patch, []), patch);
  assert.equal(applyOverrides(patch, Object.create({ 24: { 0: { pattern: "inherited" } } })), patch);
  assert.equal(applyOverrides(patch, { 24: [] }), patch);
  assert.equal(applyOverrides(patch, { 24: { 0: "not an object" } }), patch);
  for (const key of ["__proto__", "constructor", "prototype"]) {
    const reservedPatch = { ...patch, id: key };
    assert.equal(applyOverrides(reservedPatch, JSON.parse(`{"${key}":{"0":{"pattern":"polluted"}}}`)), reservedPatch);
  }
  assert.equal(applyOverrides(patch, JSON.parse('{"24":{"__proto__":{"pattern":"a"},"constructor":{"pattern":"b"},"prototype":{"pattern":"c"}}}')), patch);
  assert.deepEqual(
    applyOverrides(patch, { 24: { 0: { pattern: "kept" }, __proto__: { pattern: "ignored" } } }).replacements,
    [{ pattern: "kept", replace: "after" }],
  );
});

test("a directory at the overrides leaf is refused without removing its contents", (t) => {
  const parent = temporaryParent(t);
  const { root, dir, file } = fixture(parent, "directory");
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, "keep.txt"), "directory sentinel");
  fs.writeFileSync(path.join(dir, "unrelated.txt"), "sibling sentinel");

  assert.deepEqual(readOverrides(root), {});
  assertRefused(() => writeOverride(root, 24, 0, "replacement"));
  assertRefused(() => clearOverride(root, 24, 0));
  assert.equal(fs.lstatSync(file).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(file, "keep.txt"), "utf8"), "directory sentinel");
  assert.equal(fs.readFileSync(path.join(dir, "unrelated.txt"), "utf8"), "sibling sentinel");
  assert.deepEqual(fs.readdirSync(dir).sort(), [OVERRIDES_FILE, "unrelated.txt"]);
});

test("live and dangling overrides links are ignored by reads and refused by writes and clears", (t) => {
  const parent = temporaryParent(t);
  const { root, dir, file } = fixture(parent, "links");
  const victim = path.join(parent, "private.json");
  const original = '{"operator":"private bytes"}\n';
  fs.writeFileSync(victim, original);
  if (!tryFileSymlink(t, victim, file)) return;

  assert.deepEqual(readOverrides(root), {});
  assertRefused(() => writeOverride(root, 24, 0, "overwrite"));
  assertRefused(() => clearOverride(root, 24, 0));
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(victim, "utf8"), original);
  assert.deepEqual(fs.readdirSync(dir), [OVERRIDES_FILE]);

  fs.unlinkSync(file);
  const absent = path.join(parent, "must-not-be-created.json");
  if (!tryFileSymlink(t, absent, file)) return;
  assert.deepEqual(readOverrides(root), {});
  assertRefused(() => writeOverride(root, 24, 0, "overwrite"));
  assertRefused(() => clearOverride(root, 24, 0));
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  assert.equal(fs.existsSync(absent), false);
  assert.deepEqual(fs.readdirSync(dir), [OVERRIDES_FILE]);
});

test("an interrupted strict read returns the fixed error and preserves valid overrides", (t) => {
  const parent = temporaryParent(t);
  const { root, file } = fixture(parent, "read-failure");
  const originalText = '{\n  "24": {\n    "0": {\n      "pattern": "keep"\n    }\n  }\n}\n';
  fs.writeFileSync(file, originalText);
  const originalRead = fs.readFileSync;
  const denied = Object.assign(new Error("synthetic read failure"), { code: "EIO" });
  patchBuiltin(t, fs, "readFileSync", function patchedRead(candidate, ...rest) {
    if (candidate === file) throw denied;
    return originalRead.call(fs, candidate, ...rest);
  });

  assert.deepEqual(readOverrides(root), {});
  assert.equal(assertRefused(() => writeOverride(root, 24, 0, "replacement")).cause, denied);
  assert.equal(assertRefused(() => clearOverride(root, 24, 0)).cause, denied);
  assert.equal(originalRead.call(fs, file, "utf8"), originalText);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [OVERRIDES_FILE]);
});

test("a non-directory parent blocks creation with the fixed state error", (t) => {
  const parent = temporaryParent(t);
  const root = path.join(parent, "blocked-home");
  const blockedParent = path.join(root, "dsh-purge");
  fs.mkdirSync(root);
  fs.writeFileSync(blockedParent, "parent file sentinel");

  assert.deepEqual(readOverrides(root), {});
  assertRefused(() => writeOverride(root, 24, 0, "replacement"));
  assert.equal(fs.lstatSync(blockedParent).isFile(), true);
  assert.equal(fs.readFileSync(blockedParent, "utf8"), "parent file sentinel");
  assert.deepEqual(fs.readdirSync(root), ["dsh-purge"]);
});

test("staging uses an exclusive randomized sibling and never replaces a colliding path", (t) => {
  const parent = temporaryParent(t);
  const { root, dir, file } = fixture(parent, "collision");
  const original = '{"24":{"0":{"pattern":"keep"}}}\n';
  fs.writeFileSync(file, original);
  const uuid = "00000000-0000-4000-8000-000000000041";
  const collision = `${file}.${process.pid}.${uuid}.tmp`;
  fs.writeFileSync(collision, "collision sentinel");
  const openCalls = [];
  patchBuiltin(t, crypto, "randomUUID", () => uuid);
  const originalOpen = fs.openSync;
  patchBuiltin(t, fs, "openSync", function recordedOpen(candidate, ...rest) {
    openCalls.push([candidate, ...rest]);
    return originalOpen.call(fs, candidate, ...rest);
  });

  assert.throws(() => writeOverride(root, 25, 0, "new"), (error) => error?.code === "EEXIST");
  assert.deepEqual(openCalls, [[collision, "wx", 0o600]]);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(fs.readFileSync(collision, "utf8"), "collision sentinel");
  assert.deepEqual(fs.readdirSync(dir).sort(), [OVERRIDES_FILE, path.basename(collision)].sort());
});

test("fsync ignores only unsupported codes and a failed sync preserves the previous document", (t) => {
  const parent = temporaryParent(t);
  const { root, dir, file } = fixture(parent, "fsync");
  writeOverride(root, 24, 0, "initial");
  const originalFsync = fs.fsyncSync;
  let failure;
  patchBuiltin(t, fs, "fsyncSync", function patchedFsync(fd) {
    if (failure) throw failure;
    return originalFsync.call(fs, fd);
  });

  failure = Object.assign(new Error("unsupported sync"), { code: "EINVAL" });
  writeOverride(root, 24, 1, "accepted after EINVAL");
  failure = Object.assign(new Error("unsupported sync"), { code: "ENOTSUP" });
  writeOverride(root, 24, 2, "accepted after ENOTSUP");
  const committed = fs.readFileSync(file);
  assert.deepEqual(Object.keys(readOverrides(root)["24"]), ["0", "1", "2"]);

  const denied = Object.assign(new Error("synthetic sync failure"), { code: "EIO" });
  failure = denied;
  assert.throws(() => writeOverride(root, 25, 0, "must not publish"), (error) => error === denied);
  assert.equal(Buffer.compare(fs.readFileSync(file), committed), 0);
  assert.deepEqual(fs.readdirSync(dir), [OVERRIDES_FILE]);
});

test("rename failure removes only the randomized stage and propagates the native error", (t) => {
  const parent = temporaryParent(t);
  const { root, dir, file } = fixture(parent, "rename");
  const originalText = '{"24":{"0":{"pattern":"keep"}}}\n';
  fs.writeFileSync(file, originalText);
  const denied = Object.assign(new Error("synthetic rename failure"), { code: "EACCES" });
  const calls = [];
  patchBuiltin(t, fs, "renameSync", function failedRename(from, to) {
    calls.push([from, to]);
    throw denied;
  });

  assert.throws(() => writeOverride(root, 24, 0, "replacement"), (error) => error === denied);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], file);
  assert.match(path.basename(calls[0][0]), /^anchor-overrides\.json\.\d+\.[0-9a-f-]{36}\.tmp$/);
  assert.equal(fs.readFileSync(file, "utf8"), originalText);
  assert.deepEqual(fs.readdirSync(dir), [OVERRIDES_FILE]);
});

test("write failure preserves the original error and reports a failed owned-stage cleanup", (t) => {
  const parent = temporaryParent(t);
  const { root, dir, file } = fixture(parent, "write-cleanup");
  const originalText = '{"24":{"0":{"pattern":"keep"}}}\n';
  fs.writeFileSync(file, originalText);
  const writeDenied = Object.assign(new Error("synthetic write failure"), { code: "ENOSPC" });
  const closeDenied = Object.assign(new Error("synthetic cleanup close failure"), { code: "EIO" });
  const originalWrite = fs.writeFileSync;
  const originalClose = fs.closeSync;
  let closeCalls = 0;
  patchBuiltin(t, fs, "writeFileSync", function failedWrite(candidate, ...rest) {
    if (typeof candidate === "number") throw writeDenied;
    return originalWrite.call(fs, candidate, ...rest);
  });
  patchBuiltin(t, fs, "closeSync", function failedClose(fd) {
    closeCalls += 1;
    const result = originalClose.call(fs, fd);
    if (closeCalls === 1) throw closeDenied;
    return result;
  });

  let raised;
  try {
    writeOverride(root, 25, 0, "replacement");
  } catch (error) {
    raised = error;
  }
  assert.equal(raised, writeDenied);
  assert.equal(raised.cleanupError, closeDenied);
  assert.equal(Object.getOwnPropertyDescriptor(raised, "cleanupError").enumerable, false);
  assert.equal(closeCalls, 1);
  assert.equal(fs.readFileSync(file, "utf8"), originalText);
  assert.deepEqual(fs.readdirSync(dir), [OVERRIDES_FILE]);
});

test("close failure propagates once without a second close or replacing the target", (t) => {
  const parent = temporaryParent(t);
  const { root, dir, file } = fixture(parent, "close");
  const originalText = '{"24":{"0":{"pattern":"keep"}}}\n';
  fs.writeFileSync(file, originalText);
  const denied = Object.assign(new Error("synthetic close failure"), { code: "EIO" });
  const originalClose = fs.closeSync;
  let closeCalls = 0;
  patchBuiltin(t, fs, "closeSync", function failedClose(fd) {
    closeCalls += 1;
    originalClose.call(fs, fd);
    throw denied;
  });

  assert.throws(() => writeOverride(root, 25, 0, "must not publish"), (error) => error === denied);
  assert.equal(closeCalls, 1);
  assert.equal(Object.hasOwn(denied, "cleanupError"), false);
  assert.equal(fs.readFileSync(file, "utf8"), originalText);
  assert.deepEqual(fs.readdirSync(dir), [OVERRIDES_FILE]);
});
