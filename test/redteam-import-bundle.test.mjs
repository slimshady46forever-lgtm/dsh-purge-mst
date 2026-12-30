import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RedteamStore, dispatch } from "../lib/redteam/store-core.js";

const IMPORT_TABLES = [
  "scan_run", "segment", "asset", "asset_name", "port",
  "service", "fingerprint", "observation", "edge",
];

function fixture(t, label) {
  const root = mkdtempSync(join(tmpdir(), "dsh-purge-import-bundle-"));
  const store = new RedteamStore(root);
  const id = store.openEngagement(label).id;
  const file = store.dbPathOf(id);
  t.after(() => {
    try { store.close(); } catch { /* already closed by a failed fixture */ }
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store, id, file };
}

function withRaw(file, action) {
  const db = new DatabaseSync(file);
  try { return action(db); } finally { db.close(); }
}

function tableCounts(file) {
  return withRaw(file, (db) => Object.fromEntries(IMPORT_TABLES.map((table) => [
    table, Number(Object.values(db.prepare(`SELECT COUNT(*) FROM ${table}`).get())[0]),
  ])));
}

const EMPTY_COUNTS = Object.fromEntries(IMPORT_TABLES.map((table) => [table, 0]));

function richBundle() {
  return {
    scan: {
      tool: "nmap",
      argv: ["-sV", "10.20.30.0/24"],
      agent_session_id: "round34-import-session",
    },
    segments: [{
      cidr: "10.20.30.0/24",
      org: "Example Org",
      asn: "AS64500",
      country: "US",
      city: "Test City",
      source: "round34-fixture",
    }],
    assets: [{
      ip: "10.20.30.40",
      state: "live",
      primary_name: "host.example.test",
      provenance: "active",
      tool: "nmap",
      names: [{ name: "host.example.test", kind: "domain", provenance: "passive" }],
      ports: [{
        port: 443,
        proto: "tcp",
        state: "open",
        service: "https",
        product: "Example Server",
        version: "1.0",
        banner: "Example greeting",
        url: "https://host.example.test/",
        title: "Example title",
        fingerprints: [{
          category: "framework",
          vendor: "Example Vendor",
          product: "Example Framework",
          version: "2.0",
          evidence: "response header",
          confidence: 0.9,
        }],
      }],
    }],
    edges: [{
      src_kind: "domain",
      src_id: "host.example.test",
      dst_kind: "asset",
      dst_id: "asset:example",
      relation: "resolves",
      confidence: 0.8,
    }],
  };
}

test("a complete bundle commits its scan, inventory records, observations, and edge", (t) => {
  const { store, id, file } = fixture(t, "Import complete bundle probe");
  const bundle = richBundle();
  const result = store.importBundle(id, bundle);

  assert.equal(result.scan_run_id, 1);
  assert.deepEqual(result.counts, {
    segments: 1, assets: 1, ports: 1, services: 1, fingerprints: 1, names: 1, edges: 1,
  });
  assert.deepEqual(result.stats, {
    segments: 1,
    assets: 1,
    liveAssets: 1,
    openPorts: 1,
    services: 1,
    fingerprints: 1,
    passiveSignals: 1,
    activeSignals: 4,
    vulns: 0,
    credentials: 0,
    accesses: 0,
    untestedAssets: 1,
    blockedAssets: 0,
  });
  assert.deepEqual(tableCounts(file), {
    scan_run: 1,
    segment: 1,
    asset: 1,
    asset_name: 1,
    port: 1,
    service: 1,
    fingerprint: 1,
    observation: 5,
    edge: 2,
  });
  const stored = withRaw(file, (db) => ({
    scan: db.prepare("SELECT agent_session_id, tool, argv, status, finished_at FROM scan_run WHERE id = ?").get(result.scan_run_id),
    asset: db.prepare("SELECT ip, primary_name, state FROM asset").get(),
    port: db.prepare("SELECT port, proto, banner FROM port").get(),
    service: db.prepare("SELECT name, product, version FROM service").get(),
    edge: db.prepare("SELECT src_id, dst_id, relation FROM edge WHERE dst_id = 'asset:example'").get(),
  }));
  assert.deepEqual({ ...stored.scan }, {
    agent_session_id: "round34-import-session",
    tool: "nmap",
    argv: JSON.stringify(["-sV", "10.20.30.0/24"]),
    status: "completed",
    finished_at: null,
  });
  assert.deepEqual({ ...stored.asset }, {
    ip: bundle.assets[0].ip,
    primary_name: "host.example.test",
    state: "live",
  });
  assert.deepEqual({ ...stored.port }, {
    port: 443,
    proto: "tcp",
    banner: "Example greeting",
  });
  assert.deepEqual({ ...stored.service }, {
    name: "https",
    product: "Example Server",
    version: "1.0",
  });
  assert.deepEqual({ ...stored.edge }, {
    src_id: "host.example.test",
    dst_id: "asset:example",
    relation: "resolves",
  });
});

test("a later invalid asset rolls back the scan marker and every earlier inventory write", (t) => {
  const { store, id, file } = fixture(t, "Import invalid second asset probe");
  const bundle = richBundle();
  bundle.assets.push({ state: "live", provenance: "active" });

  assert.throws(() => store.importBundle(id, bundle), /NOT NULL constraint failed|Provided value cannot be bound to SQLite parameter/);
  assert.deepEqual(tableCounts(file), EMPTY_COUNTS);
  assert.deepEqual(store.stats(id), {
    segments: 0,
    assets: 0,
    liveAssets: 0,
    openPorts: 0,
    services: 0,
    fingerprints: 0,
    passiveSignals: 0,
    activeSignals: 0,
    vulns: 0,
    credentials: 0,
    accesses: 0,
    untestedAssets: 0,
    blockedAssets: 0,
  });
});

test("an invalid port fails the whole import and a later valid import still succeeds", (t) => {
  const { store, id, file } = fixture(t, "Import invalid port probe");
  const invalid = richBundle();
  invalid.assets[0].ports[0].port = "not-a-number";

  assert.throws(() => store.importBundle(id, invalid), /NOT NULL constraint failed/);
  assert.deepEqual(tableCounts(file), EMPTY_COUNTS);

  const result = store.importBundle(id, richBundle());
  assert.equal(result.scan_run_id, 1);
  assert.deepEqual(result.counts, {
    segments: 1, assets: 1, ports: 1, services: 1, fingerprints: 1, names: 1, edges: 1,
  });
  assert.equal(tableCounts(file).scan_run, 1);
  assert.equal(tableCounts(file).asset, 1);
});

test("an invalid edge rolls back the scan and all valid assets that preceded it", (t) => {
  const { store, id, file } = fixture(t, "Import invalid edge probe");
  const bundle = richBundle();
  bundle.edges[0].src_kind = null;

  assert.throws(() => store.importBundle(id, bundle), /NOT NULL constraint failed/);
  assert.deepEqual(tableCounts(file), EMPTY_COUNTS);
  const result = dispatch(store, { op: "import", id, engagement: id, ...richBundle() });
  assert.equal(result.ok, true);
  assert.equal(result.scan_run_id, 1);
  assert.equal(result.counts.edges, 1);
});

test("a SQLite error that auto-rolls back the transaction is preserved by the import handler", (t) => {
  const { store, id, file } = fixture(t, "Import trigger rollback probe");
  withRaw(file, (db) => db.exec(`
    CREATE TRIGGER refuse_imported_port BEFORE INSERT ON port
    BEGIN
      SELECT RAISE(ROLLBACK, 'import port constraint refused');
    END;
  `));

  assert.throws(() => store.importBundle(id, richBundle()), /import port constraint refused/);
  assert.deepEqual(tableCounts(file), EMPTY_COUNTS);

  withRaw(file, (db) => db.exec("DROP TRIGGER refuse_imported_port"));
  const result = store.importBundle(id, richBundle());
  assert.equal(result.scan_run_id, 1);
  assert.equal(result.counts.ports, 1);
  assert.equal(tableCounts(file).scan_run, 1);
});
