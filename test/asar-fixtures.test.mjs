import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  extractAsar,
  overlayAsarUnpacked,
  verifyStagedAsar,
} from "../lib/extract-asar.js";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// Small real Chromium-pickle ASAR fixtures. They exercise the production
// reader, extractor, sidecar overlay, and post-copy verifier — not a VM mock.
function makeArchive(t, { packed = [], unpacked = [] } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dsh-purge-asar-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const asar = path.join(dir, "app.asar");
  const sidecar = `${asar}.unpacked`;
  const stage = path.join(dir, "stage");
  const header = { files: {} };

  function leaf(rel) {
    const parts = rel.split("/");
    let directory = header;
    for (const part of parts.slice(0, -1)) {
      directory.files[part] ??= { files: {} };
      directory = directory.files[part];
    }
    directory.files[parts.at(-1)] ??= {};
    return directory.files[parts.at(-1)];
  }

  const chunks = [];
  let offset = 0;
  for (const item of packed) {
    const data = Buffer.from(item.data);
    const entry = leaf(item.path);
    Object.assign(entry, { size: data.length, offset: String(offset) });
    if (item.integrity !== false) {
      entry.integrity = { algorithm: "SHA256", hash: sha256(data), blockSize: 4 };
    }
    Object.assign(entry, item.header);
    chunks.push(data);
    offset += data.length;
  }

  for (const item of unpacked) {
    const data = Buffer.from(item.data);
    const entry = leaf(item.path);
    Object.assign(entry, { unpacked: true, size: data.length });
    if (item.integrity !== false) {
      entry.integrity = { algorithm: "SHA256", hash: sha256(data), blockSize: 4 };
    }
    Object.assign(entry, item.header);
    if (item.writeSidecar !== false) {
      const destination = path.join(sidecar, ...item.path.split("/"));
      mkdirSync(path.dirname(destination), { recursive: true });
      writeFileSync(destination, data);
    }
  }

  const json = Buffer.from(JSON.stringify(header), "utf8");
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(8 + json.length, 4);
  prefix.writeUInt32LE(8 + json.length, 8);
  prefix.writeUInt32LE(json.length, 12);
  const body = Buffer.concat(chunks);
  writeFileSync(asar, Buffer.concat([prefix, json, body]));
  return { dir, asar, sidecar, stage, header, dataOffset: 16 + json.length, body };
}

function extractAndOverlay(t, specification) {
  const fixture = makeArchive(t, specification);
  extractAsar(fixture.asar, fixture.stage);
  const overlay = overlayAsarUnpacked(fixture.asar, fixture.stage);
  return { ...fixture, overlay };
}

test("real ASAR fixture extracts packed files and overlays declared unpacked files", (t) => {
  const fixture = extractAndOverlay(t, {
    packed: [
      { path: "app.js", data: Buffer.from("module.exports = 42;\n") },
      { path: "lib/data.bin", data: Buffer.from([0, 1, 2, 127, 128, 255]) },
    ],
    unpacked: [{ path: "native/addon.node", data: Buffer.from("native payload") }],
  });
  assert.equal(fixture.overlay.copied, 1);
  assert.equal(readFileSync(path.join(fixture.stage, "app.js"), "utf8"), "module.exports = 42;\n");
  assert.deepEqual([...readFileSync(path.join(fixture.stage, "lib/data.bin"))], [0, 1, 2, 127, 128, 255]);
  assert.equal(readFileSync(path.join(fixture.stage, "native/addon.node"), "utf8"), "native payload");
  assert.doesNotThrow(() => verifyStagedAsar(fixture.asar, fixture.stage));
});

test("a same-size change to a packed file is rejected when header integrity is present", (t) => {
  const fixture = extractAndOverlay(t, {
    packed: [{ path: "app.js", data: Buffer.from("original") }],
  });
  writeFileSync(path.join(fixture.stage, "app.js"), "modified");
  assert.throws(
    () => verifyStagedAsar(fixture.asar, fixture.stage),
    /Unpacking incomplete\..*SHA256 mismatch: app\.js/,
  );
});

test("packed files without declared integrity retain the legacy size-only compatibility path", (t) => {
  const fixture = extractAndOverlay(t, {
    packed: [{ path: "legacy.js", data: Buffer.from("original"), integrity: false }],
  });
  writeFileSync(path.join(fixture.stage, "legacy.js"), "modified");
  assert.doesNotThrow(() => verifyStagedAsar(fixture.asar, fixture.stage));
});

test("a same-size change to an unpacked file with declared integrity is rejected without a matching official sidecar", (t) => {
  const fixture = extractAndOverlay(t, {
    unpacked: [{ path: "native/addon.node", data: Buffer.from("official") }],
  });
  writeFileSync(path.join(fixture.stage, "native/addon.node"), "tampered");
  assert.throws(
    () => verifyStagedAsar(fixture.asar, fixture.stage),
    /Unpacking incomplete\..*SHA256 mismatch: native\/addon\.node/,
  );
});

test("stale unpacked header metadata is tolerated only for bytes identical to the official sidecar", (t) => {
  const fixture = extractAndOverlay(t, {
    unpacked: [{
      path: "native/addon.node",
      data: Buffer.from("official bytes"),
      header: { integrity: { algorithm: "SHA256", hash: "0".repeat(64) } },
    }],
  });
  assert.doesNotThrow(() => verifyStagedAsar(fixture.asar, fixture.stage));
  writeFileSync(path.join(fixture.stage, "native/addon.node"), "modified bytes");
  assert.throws(
    () => verifyStagedAsar(fixture.asar, fixture.stage),
    /Unpacking incomplete\..*SHA256 mismatch: native\/addon\.node/,
  );
});

test("invalid integrity declarations fail closed for packed and unpacked entries", (t) => {
  for (const [kind, pattern] of [["packed", /invalid packed integrity: app\.js/], ["unpacked", /invalid unpacked integrity: native\/addon\.node/]]) {
    const fixture = extractAndOverlay(t, {
      packed: kind === "packed" ? [{ path: "app.js", data: Buffer.from("bytes"), header: { integrity: { algorithm: "MD5", hash: "0".repeat(32) } } }] : [],
      unpacked: kind === "unpacked" ? [{ path: "native/addon.node", data: Buffer.from("bytes"), header: { integrity: { algorithm: "SHA256", hash: "not-a-hash" } } }] : [],
    });
    assert.throws(() => verifyStagedAsar(fixture.asar, fixture.stage), pattern, kind);
  }
});

test("verification rejects an undeclared extra regular file or directory in the stage", (t) => {
  const fixture = extractAndOverlay(t, {
    packed: [{ path: "app.js", data: Buffer.from("compiled") }],
    unpacked: [{ path: "native/addon.node", data: Buffer.from("native") }],
  });
  writeFileSync(path.join(fixture.stage, "injected.js"), "not in the manifest");
  assert.throws(
    () => verifyStagedAsar(fixture.asar, fixture.stage),
    /Unpacking incomplete\..*unexpected staged entry: injected\.js/,
  );
  unlinkSync(path.join(fixture.stage, "injected.js"));
  mkdirSync(path.join(fixture.stage, "injected-dir"));
  assert.throws(
    () => verifyStagedAsar(fixture.asar, fixture.stage),
    /Unpacking incomplete\..*unexpected staged entry: injected-dir/,
  );
});

test("overlay rejects undeclared sidecar files and directories before copying anything", (t) => {
  const fixture = makeArchive(t, {
    packed: [{ path: "app.js", data: Buffer.from("compiled") }],
    unpacked: [{ path: "native/addon.node", data: Buffer.from("native") }],
  });
  extractAsar(fixture.asar, fixture.stage);
  writeFileSync(path.join(fixture.sidecar, "injected.js"), "unexpected");
  assert.throws(
    () => overlayAsarUnpacked(fixture.asar, fixture.stage),
    /unexpected unpacked entry: injected\.js/,
  );
  assert.throws(() => readFileSync(path.join(fixture.stage, "native/addon.node")), /ENOENT/);
  assert.throws(() => readFileSync(path.join(fixture.stage, "injected.js")), /ENOENT/);
  unlinkSync(path.join(fixture.sidecar, "injected.js"));
  mkdirSync(path.join(fixture.sidecar, "injected-dir"));
  assert.throws(
    () => overlayAsarUnpacked(fixture.asar, fixture.stage),
    /unexpected unpacked entry: injected-dir/,
  );
  assert.throws(() => readFileSync(path.join(fixture.stage, "native/addon.node")), /ENOENT/);
  rmSync(path.join(fixture.sidecar, "injected-dir"), { recursive: true });
  assert.equal(overlayAsarUnpacked(fixture.asar, fixture.stage).copied, 1);
  assert.doesNotThrow(() => verifyStagedAsar(fixture.asar, fixture.stage));
});

test("a regular manifest file replaced by a directory is rejected", (t) => {
  const fixture = extractAndOverlay(t, {
    packed: [{ path: "app.js", data: Buffer.from("compiled") }],
  });
  unlinkSync(path.join(fixture.stage, "app.js"));
  mkdirSync(path.join(fixture.stage, "app.js"));
  assert.throws(
    () => verifyStagedAsar(fixture.asar, fixture.stage),
    /unexpected entry type, size or link target: app\.js/,
  );
});

test("a regular manifest file replaced by a symbolic link is rejected", { skip: process.platform === "win32" }, (t) => {
  const fixture = extractAndOverlay(t, {
    packed: [{ path: "app.js", data: Buffer.from("compiled") }],
  });
  unlinkSync(path.join(fixture.stage, "app.js"));
  writeFileSync(path.join(fixture.dir, "outside"), "compiled");
  // Imported lazily to keep the helper list above focused on fixture contents.
  return import("node:fs").then(({ symlinkSync }) => {
    symlinkSync(path.join(fixture.dir, "outside"), path.join(fixture.stage, "app.js"));
    assert.throws(
      () => verifyStagedAsar(fixture.asar, fixture.stage),
      /unexpected entry type, size or link target: app\.js/,
    );
  });
});

test("truncated ASAR headers are rejected by the production reader", (t) => {
  const fixture = makeArchive(t, { packed: [{ path: "app.js", data: Buffer.from("compiled") }] });
  writeFileSync(fixture.asar, Buffer.from([4, 0, 0, 0, 8, 0, 0, 0]));
  assert.throws(
    () => verifyStagedAsar(fixture.asar, fixture.stage),
    /Unpacking incomplete\..*asar header truncated/,
  );
});
