import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import vm from "node:vm";
import { read, between } from "./helpers.mjs";

function loadSessionOwner() {
  const source = read("lib/core.js");
  const text = between(source, "function sessionOwner(file, oldName, newName) {", "export function targetFiles(");
  const context = { path: path.posix, fs: { readFileSync() { throw new Error("must be overridden"); } } };
  return { fn: vm.runInNewContext(`(${text})`, context), context };
}

test("0.3 owner resolution accepts release candidates and later patch versions", () => {
  const { fn, context } = loadSessionOwner();
  const original = "/host/@deepseek-ai/old-owner/lib/index.js";
  for (const version of ["0.3.0-rc.1", "0.3.0-rc.2", "0.3.0-rc.12", "0.3.7", "0.3.99-beta.1"]) {
    context.fs.readFileSync = (file) => {
      assert.equal(file, "/host/@deepseek-ai/old-owner/package.json");
      return JSON.stringify({ name: "@deepseek-ai/old-owner", version });
    };
    assert.equal(fn(original, "old-owner", "new-owner"), "/host/@deepseek-ai/new-owner/lib/index.js", version);
  }
});

test("owner resolution rejects other lines, spoofed names, malformed metadata, and missing files", () => {
  const { fn, context } = loadSessionOwner();
  const original = "/host/@deepseek-ai/old-owner/lib/index.js";
  for (const version of ["0.2.2", "0.4.0", "1.0.0", "0.31.0", "10.3.0", "v0.3.0", "0.3", "", undefined]) {
    context.fs.readFileSync = () => JSON.stringify({ name: "@deepseek-ai/old-owner", version });
    assert.equal(fn(original, "old-owner", "new-owner"), original, String(version));
  }
  context.fs.readFileSync = () => JSON.stringify({ name: "@deepseek-ai/different", version: "0.3.0" });
  assert.equal(fn(original, "old-owner", "new-owner"), original);
  context.fs.readFileSync = () => "{not json";
  assert.equal(fn(original, "old-owner", "new-owner"), original);
  context.fs.readFileSync = () => { throw new Error("ENOENT"); };
  assert.equal(fn(original, "old-owner", "new-owner"), original);
});

function loadMatchesUnpackedSource() {
  const source = read("lib/extract-asar.js");
  const text = between(source, "function matchesUnpackedSource(", "/** Check the complete manifest");
  const entries = new Map();
  const context = {
    path: path.posix,
    fileDigestHex(_disk, file) { return entries.get(file)?.digest ?? "missing"; },
  };
  const disk = {
    lstatSync(file) {
      const entry = entries.get(file);
      if (!entry) throw new Error("ENOENT");
      return { size: entry.size, isFile: () => entry.isFile };
    },
  };
  return { fn: vm.runInNewContext(`(${text})`, context), entries, disk };
}

test("unpacked fallback accepts only an existing regular byte-identical official sidecar", () => {
  const { fn, entries, disk } = loadMatchesUnpackedSource();
  const asarPath = "/host/resources/app.asar";
  const rel = "native/tool.node";
  const source = path.posix.join(`${asarPath}.unpacked`, ...rel.split("/"));
  entries.set(source, { digest: "abc123", isFile: true, size: 42 });
  assert.equal(fn(disk, asarPath, rel, "abc123", 42, Buffer.alloc(0)), true);
  assert.equal(fn(disk, asarPath, rel, "different", 42, Buffer.alloc(0)), false);
  assert.equal(fn(disk, asarPath, rel, "abc123", 41, Buffer.alloc(0)), false);
  entries.set(source, { digest: "abc123", isFile: false, size: 42 });
  assert.equal(fn(disk, asarPath, rel, "abc123", 42, Buffer.alloc(0)), false);
  entries.delete(source);
  assert.equal(fn(disk, asarPath, rel, "abc123", 42, Buffer.alloc(0)), false);
});

test("verified staging still prefers signed digests and treats unexpected entries as fatal", () => {
  const source = read("lib/extract-asar.js");
  const signed = source.indexOf("if (signedDigest) {");
  const sidecar = source.indexOf("if (matchesUnpackedSource(");
  const rejection = source.indexOf("throw new Error(`unexpected entry type, size or link target:");
  assert.ok(signed > 0 && sidecar > signed && rejection > sidecar, "verification order changed unexpectedly");
  assert.match(source.slice(signed, sidecar), /verifyFileDigest\(disk, file, signedDigest/);
  assert.match(source, /throw new Error\(`SHA256 mismatch: \$\{rel\}`\)/);
  assert.match(source, /invalid unpacked integrity/);
});

function loadHealVersionDrift(overrides = {}) {
  const source = read("lib/reapply.js");
  const helpers = between(source, "function isApplyPlaceholder(", "function writeInstalledRev(")
    .replace(/^export\s+/gm, "");
  const text = between(source, "export async function healVersionDrift(", "export function healEmptyAppliedStamp()")
    .replace(/^export\s+/, "");
  const state = { writes: [], ...overrides };
  const context = {
    readAppliedStamp: () => state.stamp,
    pluginVersion: () => state.version,
    hostReadyForVersionDriftHeal: state.hostCheck || (async () => true),
    writeAppliedStamp: (value) => state.writes.push(value),
    installedRev: () => state.installedRev || "",
  };
  return { fn: vm.runInNewContext(`(() => { ${helpers}\n${text}\nreturn healVersionDrift; })()`, context), state };
}

test("version-drift repair reconciles only a confirmed clean applied host", async () => {
  let { fn, state } = loadHealVersionDrift({ stamp: { version: "old", sha: "oldsha" }, version: "new", installedRev: "newrev" });
  assert.equal(await fn(), true);
  assert.deepEqual(state.writes, ["newrev"]);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "old", sha: "oldsha" }, version: "new", installedRev: "" }));
  assert.equal(await fn(), true);
  assert.deepEqual(state.writes, ["oldsha"]);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "old" }, version: "new", hostCheck: () => false }));
  assert.equal(await fn(), false);
  assert.deepEqual(state.writes, []);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "old" }, version: "new", hostCheck: () => { throw new Error("probe failed"); } }));
  assert.equal(await fn(), false);
  assert.deepEqual(state.writes, []);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "old" }, version: "new", hostCheck: async () => { throw new Error("patch scan failed"); } }));
  assert.equal(await fn(), false);
  assert.deepEqual(state.writes, []);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "same" }, version: "same" }));
  assert.equal(await fn(), false);
  assert.deepEqual(state.writes, []);

  ({ fn, state } = loadHealVersionDrift({ stamp: null, version: "new" }));
  assert.equal(await fn(), false);
  assert.deepEqual(state.writes, []);
});

test("version-drift healing never publishes an empty or stale placeholder SHA", async () => {
  let { fn, state } = loadHealVersionDrift({ stamp: { version: "old", sha: "" }, version: "new" });
  assert.equal(await fn(), true);
  assert.deepEqual(state.writes, ["apply:new"]);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "old", sha: "0123456789abcdef" }, version: "new", installedRev: "apply:old" }));
  assert.equal(await fn(), true);
  assert.deepEqual(state.writes, ["0123456789abcdef"]);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "old", sha: "" }, version: "new", installedRev: "apply:old" }));
  assert.equal(await fn(), true);
  assert.deepEqual(state.writes, ["apply:new"]);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "old", sha: "applied" }, version: "new", installedRev: "apply:old" }));
  assert.equal(await fn(), true);
  assert.deepEqual(state.writes, ["apply:new"]);

  ({ fn, state } = loadHealVersionDrift({ stamp: { version: "old", sha: " oldsha " }, version: "new" }));
  assert.equal(await fn(), true);
  assert.deepEqual(state.writes, ["oldsha"]);
});

function loadHostCleanEnoughToKeep(state) {
  const source = read("lib/reapply.js");
  const text = between(source, "export async function hostCleanEnoughToKeep() {", "/** applied stamp present")
    .replace(/^export\s+/, "");
  const calls = { status: 0 };
  const core = {
    findAiBase: () => state.aiBase ?? "/fake/host",
    hostCleanMarkersPresent: () => state.markers ?? true,
    patchStatus: async () => {
      calls.status += 1;
      if (state.statusError) throw state.statusError;
      return state.status ?? {};
    },
  };
  return { fn: vm.runInNewContext(`(${text})`, { core }), calls };
}

test("strict clean-host proof rejects partial patch drift, not just missing markers", async () => {
  let { fn, calls } = loadHostCleanEnoughToKeep({ status: { 1: "applied", 2: "na", 3: "disabled" } });
  assert.equal(await fn(), true);
  assert.equal(calls.status, 1);

  for (const status of [{ 1: "applied", 2: "pending" }, { 1: "applied", 2: "unmatched" }]) {
    ({ fn } = loadHostCleanEnoughToKeep({ status }));
    assert.equal(await fn(), false, JSON.stringify(status));
  }
  ({ fn, calls } = loadHostCleanEnoughToKeep({ aiBase: "" }));
  assert.equal(await fn(), false);
  assert.equal(calls.status, 0);
  ({ fn, calls } = loadHostCleanEnoughToKeep({ markers: false }));
  assert.equal(await fn(), false);
  assert.equal(calls.status, 0);
  ({ fn } = loadHostCleanEnoughToKeep({ statusError: new Error("unreadable patch target") }));
  await assert.rejects(fn, /unreadable patch target/);
});

function loadVersionDriftProbe(state) {
  const source = read("lib/reapply.js");
  const text = between(source, "export async function hostReadyForVersionDriftHeal() {", "/**\n * #59/#60:")
    .replace(/^export\s+/, "");
  const calls = { clean: 0 };
  const context = {
    core: {
      desktopAsarStillSealed: () => {
        if (state.sealedError) throw state.sealedError;
        return state.sealed ?? false;
      },
    },
    hostCleanEnoughToKeep: async () => {
      calls.clean += 1;
      return state.clean;
    },
  };
  return { fn: vm.runInNewContext(`(${text})`, context), calls };
}

test("version-drift healing uses the sealed check and complete patch proof", async () => {
  let { fn, calls } = loadVersionDriftProbe({ clean: true });
  assert.equal(await fn(), true);
  assert.equal(calls.clean, 1);

  ({ fn, calls } = loadVersionDriftProbe({ clean: true, sealed: true }));
  assert.equal(await fn(), false);
  assert.equal(calls.clean, 0);
  ({ fn, calls } = loadVersionDriftProbe({ clean: false }));
  assert.equal(await fn(), false);
  assert.equal(calls.clean, 1);
  ({ fn, calls } = loadVersionDriftProbe({ clean: true, sealedError: new Error("not desktop") }));
  assert.equal(await fn(), true);
  assert.equal(calls.clean, 1);
});
