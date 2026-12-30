import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RedteamStore, dispatch } from "../lib/redteam/store-core.js";

const LINK_UNAVAILABLE = new Set(["EPERM", "EACCES", "ENOTSUP", "EINVAL"]);
const CACHE_NAME = ".nuclei-index.json";

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "dsh-purge-nuclei-index-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  const templatesDir = join(root, "toolkit", "nuclei-templates");
  mkdirSync(templatesDir, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const store = new RedteamStore(root);
  t.after(() => {
    store.close();
    rmSync(base, { recursive: true, force: true });
  });
  return { root, outside, templatesDir, pocs: join(root, "pocs"), cache: join(root, "pocs", CACHE_NAME), store };
}

function writeTemplate(path, { name, severity = "medium", tags = "fixture" }) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `id: fixture\ninfo:\n  name: ${name}\n  severity: ${severity}\n  tags: ${tags}\n`, "utf8");
}

function tryLink(t, target, link, kind) {
  try {
    symlinkSync(target, link, kind);
    return true;
  } catch (error) {
    if (!LINK_UNAVAILABLE.has(error?.code)) throw error;
    t.diagnostic(`${kind} links unavailable (${error.code}); link-specific assertions skipped`);
    return false;
  }
}

function cachedItems(cache) {
  return JSON.parse(readFileSync(cache, "utf8")).items;
}

test("regular YAML templates are indexed and cached without changing search or stats shapes", (t) => {
  const { templatesDir, pocs, cache, store } = fixture(t);
  writeTemplate(join(templatesDir, "alpha.yaml"), { name: "Alpha Template", severity: "high", tags: "alpha, network" });
  writeTemplate(join(templatesDir, "nested", "CVE-2026-12345.yml"), {
    name: "Nested CVE", severity: "critical", tags: "cve, web",
  });
  writeFileSync(join(templatesDir, "notes.txt"), "name: ignored\n", "utf8");

  assert.deepEqual(store.templateStats(), { dir: templatesDir, total: 2, cve: 1 });
  assert.deepEqual(store.searchTemplates("alpha"), {
    dir: templatesDir, total: 2, items: [{ path: "alpha.yaml", name: "Alpha Template", severity: "high", tags: "alpha, network" }],
  });
  assert.deepEqual(dispatch(store, { op: "templateStats" }), {
    ok: true, stats: { dir: templatesDir, total: 2, cve: 1 },
  });
  assert.deepEqual(dispatch(store, { op: "templateSearch", q: "nested", limit: 5 }), {
    ok: true, dir: templatesDir, total: 2,
    items: [{ path: "nested/CVE-2026-12345.yml", name: "Nested CVE", severity: "critical", tags: "cve, web" }],
  });
  assert.equal(lstatSync(cache).isFile(), true);
  assert.equal(JSON.parse(readFileSync(cache, "utf8")).dir, templatesDir);
  assert.deepEqual(cachedItems(cache).map((item) => item[0]).sort(), ["alpha.yaml", "nested/CVE-2026-12345.yml"]);
  assert.deepEqual(readdirSync(pocs).filter((name) => name.endsWith(".tmp")), []);
  assert.equal(store.searchTemplates("").total, 2);
});

test("linked template files are omitted from search, stats and the cache without touching their targets", (t) => {
  const { outside, templatesDir, cache, store } = fixture(t);
  writeTemplate(join(templatesDir, "regular.yaml"), { name: "Regular Template", severity: "low", tags: "regular" });
  const external = join(outside, "external-secret.yaml");
  const absent = join(outside, "missing-template.yaml");
  writeTemplate(external, { name: "EXTERNAL_SECRET_META", severity: "critical", tags: "private" });
  const externalBefore = readFileSync(external, "utf8");
  if (!tryLink(t, external, join(templatesDir, "linked.yaml"), "file")) return;
  if (!tryLink(t, absent, join(templatesDir, "dangling.yaml"), "file")) return;

  assert.deepEqual(store.templateStats(), { dir: templatesDir, total: 1, cve: 0 });
  assert.deepEqual(store.searchTemplates("EXTERNAL_SECRET"), { dir: templatesDir, total: 1, items: [] });
  assert.deepEqual(store.searchTemplates("regular"), {
    dir: templatesDir, total: 1,
    items: [{ path: "regular.yaml", name: "Regular Template", severity: "low", tags: "regular" }],
  });
  assert.deepEqual(cachedItems(cache).map((item) => item[0]), ["regular.yaml"]);
  assert.equal(readFileSync(external, "utf8"), externalBefore);
  assert.equal(existsSync(absent), false);
  assert.equal(lstatSync(join(templatesDir, "linked.yaml")).isSymbolicLink(), true);
  assert.equal(lstatSync(join(templatesDir, "dangling.yaml")).isSymbolicLink(), true);
});

test("a linked cache cannot inject template metadata into search or stats", (t) => {
  const { outside, templatesDir, pocs, cache, store } = fixture(t);
  writeTemplate(join(templatesDir, "regular.yaml"), { name: "Regular Template", severity: "low", tags: "regular" });
  mkdirSync(pocs, { recursive: true });
  const external = join(outside, "external-cache.json");
  const original = JSON.stringify({
    built_at: Date.now(), dir: templatesDir,
    items: [["forged.yaml", "POISONED_FROM_EXTERNAL_CACHE", "high", "fake"]],
  });
  writeFileSync(external, original, "utf8");
  if (!tryLink(t, external, cache, "file")) return;

  assert.deepEqual(store.searchTemplates("POISONED"), { dir: templatesDir, total: 1, items: [] });
  assert.deepEqual(store.templateStats(), { dir: templatesDir, total: 1, cve: 0 });
  assert.deepEqual(store.searchTemplates("regular"), {
    dir: templatesDir, total: 1,
    items: [{ path: "regular.yaml", name: "Regular Template", severity: "low", tags: "regular" }],
  });
  assert.equal(readFileSync(external, "utf8"), original);
  assert.equal(lstatSync(cache).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(pocs).filter((name) => name.endsWith(".tmp")), []);
});

test("rebuilding a stale linked cache never overwrites its external target", (t) => {
  const { outside, templatesDir, pocs, cache, store } = fixture(t);
  writeTemplate(join(templatesDir, "regular.yaml"), { name: "Regular Template", severity: "low", tags: "regular" });
  mkdirSync(pocs, { recursive: true });
  const external = join(outside, "cache-victim.txt");
  const original = "OUTSIDE_CACHE_VICTIM_MUST_NOT_CHANGE";
  writeFileSync(external, original, "utf8");
  if (!tryLink(t, external, cache, "file")) return;

  assert.deepEqual(store.templateStats(), { dir: templatesDir, total: 1, cve: 0 });
  assert.equal(readFileSync(external, "utf8"), original);
  assert.equal(lstatSync(cache).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(pocs).filter((name) => name.endsWith(".tmp")), []);
});

test("a dangling cache link is never used to create an external file", (t) => {
  const { outside, templatesDir, pocs, cache, store } = fixture(t);
  writeTemplate(join(templatesDir, "regular.yaml"), { name: "Regular Template", severity: "low", tags: "regular" });
  mkdirSync(pocs, { recursive: true });
  const absent = join(outside, "must-not-be-created-cache.json");
  if (!tryLink(t, absent, cache, "file")) return;

  assert.deepEqual(store.templateStats(), { dir: templatesDir, total: 1, cve: 0 });
  assert.deepEqual(store.searchTemplates("regular"), {
    dir: templatesDir, total: 1,
    items: [{ path: "regular.yaml", name: "Regular Template", severity: "low", tags: "regular" }],
  });
  assert.equal(existsSync(absent), false);
  assert.equal(lstatSync(cache).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(pocs).filter((name) => name.endsWith(".tmp")), []);
});

test("a linked pocs directory is neither read nor written through", (t) => {
  const { outside, templatesDir, pocs, store } = fixture(t);
  writeTemplate(join(templatesDir, "regular.yaml"), { name: "Regular Template", severity: "low", tags: "regular" });
  const externalDir = join(outside, "linked-pocs");
  mkdirSync(externalDir);
  const poisoned = JSON.stringify({
    built_at: Date.now(),
    dir: templatesDir,
    items: [["outside.yaml", "OUTSIDE_SECRET_MARKER", "critical", "leak"]],
  });
  writeFileSync(join(externalDir, ".nuclei-index.json"), poisoned, "utf8");
  const kind = process.platform === "win32" ? "junction" : "dir";
  if (!tryLink(t, externalDir, pocs, kind)) return;

  assert.deepEqual(store.templateStats(), { dir: templatesDir, total: 1, cve: 0 });
  assert.deepEqual(store.searchTemplates("regular"), {
    dir: templatesDir, total: 1,
    items: [{ path: "regular.yaml", name: "Regular Template", severity: "low", tags: "regular" }],
  });
  assert.deepEqual(readdirSync(externalDir), [".nuclei-index.json"]);
  assert.equal(readFileSync(join(externalDir, ".nuclei-index.json"), "utf8"), poisoned);
  assert.equal(lstatSync(pocs).isSymbolicLink(), true);
});

test("an unusable cache directory does not break retrieval or leave staged files", (t) => {
  const { templatesDir, pocs, cache, store } = fixture(t);
  writeTemplate(join(templatesDir, "regular.yaml"), { name: "Regular Template", severity: "low", tags: "regular" });
  mkdirSync(cache, { recursive: true });
  const sentinel = join(cache, "sentinel.txt");
  writeFileSync(sentinel, "CACHE_DIRECTORY_SENTINEL", "utf8");

  assert.deepEqual(store.templateStats(), { dir: templatesDir, total: 1, cve: 0 });
  assert.deepEqual(store.searchTemplates("regular"), {
    dir: templatesDir, total: 1,
    items: [{ path: "regular.yaml", name: "Regular Template", severity: "low", tags: "regular" }],
  });
  assert.equal(lstatSync(cache).isDirectory(), true);
  assert.equal(readFileSync(sentinel, "utf8"), "CACHE_DIRECTORY_SENTINEL");
  assert.deepEqual(readdirSync(pocs).filter((name) => name.endsWith(".tmp")), []);
});
