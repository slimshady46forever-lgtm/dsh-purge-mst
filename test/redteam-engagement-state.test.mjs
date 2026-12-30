import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RedteamStore, dispatch } from "../lib/redteam/store-core.js";

const META_ERROR = "Engagement metadata could not be read.";
const UNSUPPORTED_LINKS = new Set(["EPERM", "EACCES", "ENOTSUP", "EINVAL"]);

function disposableRoot(t, prefix = "dsh-purge-engagement-state-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function linkOrSkip(t, target, link, type) {
  try {
    symlinkSync(target, link, type);
    return true;
  } catch (error) {
    if (!UNSUPPORTED_LINKS.has(error?.code)) throw error;
    t.diagnostic(`link creation unavailable: ${error.code}`);
    return false;
  }
}

function noTempFiles(root) {
  assert.deepEqual(readdirSync(root).filter((name) => name.endsWith(".tmp")), []);
}

test("healthy engagement metadata and current pointer round-trip through atomic replacement", (t) => {
  const root = disposableRoot(t);
  let store = new RedteamStore(root);
  let reopened;
  try {
    const first = store.openEngagement("Healthy Alpha", ["10.0.0.0/8"]);
    assert.equal(first.id, "healthy-alpha");
    assert.equal(store.activeEngagementId(), first.id);
    assert.equal(readFileSync(store.currentPath(), "utf8"), first.id);
    assert.equal(store.setActiveEngagement("missing-engagement"), false);
    assert.equal(store.activeEngagementId(), first.id);

    const second = store.openEngagement("Healthy Beta", []);
    const rows = store.listEngagements();
    const alpha = rows.find((row) => row.id === first.id);
    assert.equal(alpha.name, "Healthy Alpha");
    assert.deepEqual(alpha.scope, ["10.0.0.0/8"]);
    assert.equal(alpha.status, "active");
    assert.match(alpha.created_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(alpha.stats);
    assert.equal(Object.hasOwn(alpha, "meta_error"), false);
    assert.ok(rows.find((row) => row.id === second.id).stats);

    assert.equal(store.setActiveEngagement(second.id), true);
    assert.equal(store.activeEngagementId(), second.id);
    assert.equal(readFileSync(store.currentPath(), "utf8"), second.id);
    assert.equal(lstatSync(store.currentPath()).isFile(), true);
    noTempFiles(root);
    store.close();
    store = undefined;

    reopened = new RedteamStore(root);
    assert.equal(reopened.activeEngagementId(), second.id);
    assert.equal(reopened.listEngagements().length, 2);
  } finally {
    store?.close();
    reopened?.close();
  }
});

test("a directory in place of engagement metadata becomes a row diagnostic without hiding healthy work", (t) => {
  const root = disposableRoot(t);
  const store = new RedteamStore(root);
  try {
    const healthy = store.openEngagement("Metadata Healthy", ["10.0.0.0/8"], { bindCurrent: false });
    const broken = store.openEngagement("Metadata Broken", [], { bindCurrent: false });
    const metaPath = store.metaPathOf(broken.id);
    rmSync(metaPath, { force: true });
    mkdirSync(metaPath);
    writeFileSync(join(metaPath, "operator-marker.txt"), "METADATA_DIRECTORY_MARKER", "utf8");

    assert.equal(store.activeEngagementId(), healthy.id);
    const rows = store.listEngagements();
    assert.equal(rows.find((row) => row.id === healthy.id).name, "Metadata Healthy");
    const row = rows.find((entry) => entry.id === broken.id);
    assert.equal(row.name, broken.id);
    assert.deepEqual(row.scope, []);
    assert.equal(row.status, "active");
    assert.equal(row.created_at, null);
    assert.equal(row.meta_error, META_ERROR);
    assert.equal(JSON.stringify(row).includes("METADATA_DIRECTORY_MARKER"), false);
    assert.equal(JSON.stringify(row).includes(metaPath), false);

    const bootstrap = dispatch(store, { op: "bootstrap" });
    assert.equal(bootstrap.ok, true);
    assert.equal(bootstrap.current, healthy.id);
    assert.equal(bootstrap.engagements.find((entry) => entry.id === healthy.id).name, "Metadata Healthy");
    const listed = bootstrap.engagements.find((entry) => entry.id === broken.id);
    assert.equal(listed.meta_error, META_ERROR);
    assert.equal(listed.stats, null);
    assert.equal(Object.hasOwn(listed, "stats_error"), false);

    assert.equal(lstatSync(metaPath).isDirectory(), true);
    assert.equal(readFileSync(join(metaPath, "operator-marker.txt"), "utf8"), "METADATA_DIRECTORY_MARKER");
  } finally {
    store.close();
  }
});

test("linked and dangling engagement metadata stay unread and isolated from listing", (t) => {
  const root = disposableRoot(t);
  const outside = disposableRoot(t, "dsh-purge-engagement-outside-");
  const store = new RedteamStore(root);
  try {
    const healthy = store.openEngagement("Linked Healthy", []);
    const linked = store.openEngagement("Linked Metadata", [], { bindCurrent: false });
    const metaPath = store.metaPathOf(linked.id);
    rmSync(metaPath, { force: true });
    const external = join(outside, "private-metadata.txt");
    const externalText = "target_name: EXTERNAL_METADATA_MARKER\ncreated_at: 9999-01-01T00:00:00.000Z\n";
    writeFileSync(external, externalText, "utf8");
    if (!linkOrSkip(t, external, metaPath, "file")) return;

    for (const state of ["live", "dangling"]) {
      if (state === "dangling") {
        unlinkSync(metaPath);
        if (!linkOrSkip(t, join(outside, "absent-metadata.txt"), metaPath, "file")) return;
      }
      const rows = store.listEngagements({ includeStats: false });
      assert.equal(rows.find((row) => row.id === healthy.id).name, "Linked Healthy");
      const row = rows.find((entry) => entry.id === linked.id);
      assert.equal(row.name, linked.id);
      assert.deepEqual(row.scope, []);
      assert.equal(row.created_at, null);
      assert.equal(row.meta_error, META_ERROR);
      assert.equal(JSON.stringify(row).includes("EXTERNAL_METADATA_MARKER"), false);
      assert.equal(JSON.stringify(row).includes(outside), false);
      const bootstrap = dispatch(store, { op: "bootstrap" });
      assert.equal(bootstrap.ok, true);
      assert.equal(bootstrap.current, healthy.id);
      assert.equal(bootstrap.engagements.find((entry) => entry.id === linked.id).meta_error, META_ERROR);
    }
    assert.equal(lstatSync(metaPath).isSymbolicLink(), true);
    assert.equal(existsSync(join(outside, "absent-metadata.txt")), false);
    assert.equal(readFileSync(external, "utf8"), externalText);
  } finally {
    store.close();
  }
});

test("linked or dangling current pointers are ignored for reads and refused for writes", async (t) => {
  const root = disposableRoot(t);
  const outside = disposableRoot(t, "dsh-purge-engagement-outside-");
  const store = new RedteamStore(root);
  try {
    const first = store.openEngagement("Pointer First", [], { bindCurrent: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = store.openEngagement("Pointer Second", [], { bindCurrent: false });
    const fallback = store.listEngagements({ includeStats: false })[0].id;
    assert.ok([first.id, second.id].includes(fallback));
    const selected = [first.id, second.id].find((id) => id !== fallback);
    assert.ok(selected);

    const victim = join(outside, "operator-pointer.txt");
    const original = ` \n${selected}\r\n`;
    writeFileSync(victim, original, "utf8");
    if (!linkOrSkip(t, victim, store.currentPath(), "file")) return;

    assert.equal(store.activeEngagementId(), fallback);
    assert.equal(store.setActiveEngagement(selected), false);
    assert.equal(store.setActiveEngagement(fallback), false);
    assert.deepEqual(dispatch(store, { op: "activateEngagement", engagement: selected }),
      { ok: false, current: fallback });
    assert.equal(readFileSync(victim, "utf8"), original);
    assert.equal(lstatSync(store.currentPath()).isSymbolicLink(), true);
    noTempFiles(root);

    unlinkSync(store.currentPath());
    const absent = join(outside, "absent-pointer.txt");
    if (!linkOrSkip(t, absent, store.currentPath(), "file")) return;
    assert.equal(store.activeEngagementId(), fallback);
    assert.equal(store.setActiveEngagement(selected), false);
    assert.deepEqual(dispatch(store, { op: "activateEngagement", engagement: selected }),
      { ok: false, current: fallback });
    assert.equal(existsSync(absent), false);
    assert.equal(lstatSync(store.currentPath()).isSymbolicLink(), true);
    const bootstrap = dispatch(store, { op: "bootstrap" });
    assert.equal(bootstrap.ok, true);
    assert.equal(bootstrap.current, fallback);
    noTempFiles(root);
  } finally {
    store.close();
  }
});

test("directories at current and assets.db are refused while a healthy pointer is recoverable", (t) => {
  const root = disposableRoot(t);
  const store = new RedteamStore(root);
  try {
    const healthy = store.openEngagement("Directory Healthy", []);
    const fakeDir = join(root, "engagements", "fake-db");
    mkdirSync(fakeDir);
    writeFileSync(join(fakeDir, "engagement.yaml"),
      "target_name: Fake DB Directory\nscope_cidrs: []\nstatus: active\ncreated_at: 2000-01-01T00:00:00.000Z\n", "utf8");
    mkdirSync(store.dbPathOf("fake-db"));
    writeFileSync(store.currentPath(), "fake-db", "utf8");
    assert.equal(store.listEngagements({ includeStats: false })[0].id, healthy.id);
    assert.equal(store.activeEngagementId(), healthy.id);
    assert.equal(store.setActiveEngagement("fake-db"), false);
    assert.equal(readFileSync(store.currentPath(), "utf8"), "fake-db");

    rmSync(store.currentPath(), { force: true });
    mkdirSync(store.currentPath());
    writeFileSync(join(store.currentPath(), "marker.txt"), "CURRENT_DIRECTORY_MARKER", "utf8");
    assert.equal(store.activeEngagementId(), healthy.id);
    assert.equal(store.setActiveEngagement(healthy.id), false);
    assert.deepEqual(dispatch(store, { op: "activateEngagement", engagement: healthy.id }),
      { ok: false, current: healthy.id });
    assert.equal(lstatSync(store.currentPath()).isDirectory(), true);
    assert.equal(readFileSync(join(store.currentPath(), "marker.txt"), "utf8"), "CURRENT_DIRECTORY_MARKER");
    noTempFiles(root);

    rmSync(store.currentPath(), { recursive: true });
    assert.equal(store.setActiveEngagement(healthy.id), true);
    assert.equal(store.activeEngagementId(), healthy.id);
    assert.equal(lstatSync(store.currentPath()).isFile(), true);
    assert.equal(readFileSync(store.currentPath(), "utf8"), healthy.id);
    noTempFiles(root);
  } finally {
    store.close();
  }
});

test("a configured linked root remains usable with leaf-only pointer checks", (t) => {
  const parent = disposableRoot(t, "dsh-purge-engagement-alias-");
  const realRoot = join(parent, "real-root");
  mkdirSync(realRoot);
  const aliasRoot = join(parent, "alias-root");
  if (!linkOrSkip(t, realRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir")) return;
  const store = new RedteamStore(aliasRoot);
  try {
    const engagement = store.openEngagement("Alias Healthy", []);
    assert.equal(store.activeEngagementId(), engagement.id);
    assert.equal(readFileSync(join(realRoot, "current"), "utf8"), engagement.id);
    assert.equal(lstatSync(join(realRoot, "current")).isFile(), true);
    assert.equal(store.setActiveEngagement(engagement.id), true);
    assert.equal(store.listEngagements().find((row) => row.id === engagement.id).name, "Alias Healthy");
    noTempFiles(realRoot);
  } finally {
    store.close();
  }
});
