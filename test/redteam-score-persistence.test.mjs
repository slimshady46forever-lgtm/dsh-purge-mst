import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RedteamStore } from "../lib/redteam/store-core.js";
import { isPublicRedteamError } from "../lib/redteam/public-errors.js";

function fixture(t, label) {
  const root = mkdtempSync(join(tmpdir(), "dsh-purge-score-persistence-"));
  const store = new RedteamStore(root);
  const id = store.openEngagement(label).id;
  const file = store.dbPathOf(id);
  t.after(() => {
    try { store.close(); } catch { /* already closed by a failed fixture */ }
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store, id, file, dir: dirname(file), runs: join(dirname(file), "runs") };
}

function withRaw(file, action) {
  const db = new DatabaseSync(file);
  try { return action(db); } finally { db.close(); }
}

function insertPoint(file, { code, name = code, points = 25, legacy = 1, builtin = 0 }) {
  return withRaw(file, (db) => Number(db.prepare(`INSERT INTO score_point
    (code, name, category, points, enabled, created_at, updated_at, legacy, builtin)
    VALUES(?, ?, 'test', ?, 1, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z', ?, ?)`)
    .run(code, name, points, legacy, builtin).lastInsertRowid));
}

function insertHit(file, pointId, evidence, target = "10.0.0.5") {
  return withRaw(file, (db) => Number(db.prepare(`INSERT INTO score_hit
    (point_id, target, evidence, recorded_at, points, multiplier)
    VALUES(?, ?, ?, '2025-01-01T00:00:00.000Z', 25, 1)`).run(pointId, target, evidence).lastInsertRowid));
}

function rowsFor(file, pointId) {
  return withRaw(file, (db) => ({
    point: db.prepare("SELECT * FROM score_point WHERE id = ?").get(pointId),
    hits: db.prepare("SELECT * FROM score_hit WHERE point_id = ? ORDER BY id").all(pointId),
  }));
}

function archiveFiles(runs) {
  try { return readdirSync(runs).filter((name) => name.startsWith("legacy-score-") && name.endsWith(".json")).sort(); }
  catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return []; throw error; }
}

test("legacy scoring evidence is archived before removal and an idempotent read preserves current and custom points", (t) => {
  const { store, id, file, dir, runs } = fixture(t, "Score archive success probe");
  const legacyLegacy = insertPoint(file, { code: "retired-legacy", name: "Retired legacy item", points: 10 });
  const legacyBuiltin = insertPoint(file, { code: "retired-builtin", name: "Retired shipped item", points: 50, legacy: 0, builtin: 1 });
  const firstHit = insertHit(file, legacyLegacy, "operator evidence: 管理员会话 / Unicode retained");
  const secondHit = insertHit(file, legacyLegacy, "second captured result", "10.0.0.6");
  const thirdHit = insertHit(file, legacyBuiltin, "shipped-rule evidence");
  const custom = insertPoint(file, { code: "operator-custom", name: "Operator custom item", points: 77, legacy: 0, builtin: 0 });
  const customHit = insertHit(file, custom, "custom evidence must remain");
  const beforeCount = withRaw(file, (db) => Number(db.prepare("SELECT COUNT(*) AS n FROM score_point").get().n));

  const result = store.seedScorePoints(id);
  assert.equal(result.purged, true);
  assert.equal(result.purgedLegacyPoints, 2);
  assert.equal(result.purgedLegacyHits, 3);
  assert.equal(result.archiveFailed, undefined);
  assert.match(result.archiveFile, /^runs\/legacy-score-\d{4}-\d{2}-\d{2}T.+Z-[a-f0-9]{12}\.json$/);
  const archivedAt = join(dir, result.archiveFile);
  const archived = JSON.parse(readFileSync(archivedAt, "utf8"));
  assert.match(archived.archived_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(archived.reason, /restructured around/);
  assert.deepEqual(archived.points.map((point) => point.id).sort((a, b) => a - b), [legacyLegacy, legacyBuiltin].sort((a, b) => a - b));
  assert.deepEqual(archived.hits.map((hit) => hit.id).sort((a, b) => a - b), [firstHit, secondHit, thirdHit].sort((a, b) => a - b));
  assert.equal(archived.hits.find((hit) => hit.id === firstHit).evidence, "operator evidence: 管理员会话 / Unicode retained");

  assert.equal(rowsFor(file, legacyLegacy).point, undefined);
  assert.equal(rowsFor(file, legacyBuiltin).point, undefined);
  assert.deepEqual(rowsFor(file, legacyLegacy).hits, []);
  assert.deepEqual(rowsFor(file, custom).hits.map((hit) => hit.id), [customHit]);
  const afterCount = withRaw(file, (db) => Number(db.prepare("SELECT COUNT(*) AS n FROM score_point").get().n));
  assert.equal(afterCount, beforeCount - 2, "shipped defaults and the custom point remain");

  const board = store.listScorePoints(id);
  assert.equal(board.summary.legacyArchiveFailed, undefined);
  assert.equal(board.summary.legacyPointCount, 0);
  assert.equal(board.items.some((point) => point.id === legacyLegacy || point.id === legacyBuiltin), false);
  assert.equal(board.items.find((point) => point.id === custom).hits[0].evidence, "custom evidence must remain");
  const again = store.seedScorePoints(id);
  assert.equal(again.seeded, 0);
  assert.equal(again.purged, false);
  assert.equal(again.archiveFile, undefined);
  assert.deepEqual(archiveFiles(runs), [result.archiveFile.slice("runs/".length)]);
});

test("each legacy archive has its own exclusive file and survives a later seeding cycle", (t) => {
  const { store, id, file, runs } = fixture(t, "Score archive uniqueness probe");
  const names = [];
  for (let index = 0; index < 4; index++) {
    const pointId = insertPoint(file, { code: `retired-batch-${index}`, name: `Retired batch ${index}` });
    insertHit(file, pointId, `batch-${index}`);
    const result = store.seedScorePoints(id);
    assert.equal(result.archiveFailed, undefined);
    assert.equal(result.purgedLegacyPoints, 1);
    names.push(result.archiveFile);
  }
  assert.equal(new Set(names).size, names.length);
  for (const [index, name] of names.entries()) {
    const archived = JSON.parse(readFileSync(join(dirname(file), name), "utf8"));
    assert.equal(archived.points[0].code, `retired-batch-${index}`);
    assert.equal(archived.hits[0].evidence, `batch-${index}`);
  }
  assert.deepEqual(archiveFiles(runs), names.map((name) => name.slice("runs/".length)).sort());
});

test("an archive write failure keeps legacy rows and reading the board exposes the failure until a retry can archive", (t) => {
  const { store, id, file, runs } = fixture(t, "Score archive failure probe");
  const pointId = insertPoint(file, { code: "retired-obstructed", name: "Retained when archive fails" });
  const hitId = insertHit(file, pointId, "must not be deleted without its archive");
  rmSync(runs, { recursive: true, force: true });
  writeFileSync(runs, "obstructs the archive directory", "utf8");

  const direct = store.seedScorePoints(id);
  assert.equal(direct.purgedLegacyPoints, 0);
  assert.equal(direct.purgedLegacyHits, 0);
  assert.equal(direct.archiveFailed, true);
  assert.equal(direct.archiveFile, undefined);
  assert.deepEqual(rowsFor(file, pointId).hits.map((hit) => hit.id), [hitId]);

  const blocked = store.listScorePoints(id);
  assert.equal(blocked.summary.legacyArchiveFailed, true);
  assert.equal(blocked.summary.legacyPointCount, 1);
  assert.equal(blocked.summary.legacyHitCount, 1);
  assert.deepEqual(blocked.items.find((point) => point.id === pointId).hits.map((hit) => hit.id), [hitId]);
  assert.equal(store.listScorePoints(id).summary.legacyArchiveFailed, true, "another read retries without losing evidence");

  rmSync(runs, { force: true });
  mkdirSync(runs, { recursive: true });
  const recovered = store.seedScorePoints(id);
  assert.equal(recovered.purgedLegacyPoints, 1);
  assert.equal(recovered.purgedLegacyHits, 1);
  assert.equal(recovered.archiveFailed, undefined);
  assert.equal(rowsFor(file, pointId).point, undefined);
  assert.equal(archiveFiles(runs).includes(recovered.archiveFile.slice("runs/".length)), true);
  const healthy = store.listScorePoints(id);
  assert.equal(healthy.summary.legacyArchiveFailed, undefined);
  assert.equal(healthy.summary.legacyPointCount, 0);
});

test("an archive directory linked outside the engagement is refused and legacy rows survive", (t) => {
  const { root, store, id, file, runs } = fixture(t, "Score archive link probe");
  const pointId = insertPoint(file, { code: "retired-linked", name: "Retained with linked archive directory" });
  const hitId = insertHit(file, pointId, "linked directory must not receive evidence");
  rmSync(runs, { recursive: true, force: true });
  const outside = join(root, "outside-archive-target");
  mkdirSync(outside);
  try { symlinkSync(outside, runs, process.platform === "win32" ? "junction" : "dir"); }
  catch (error) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) { t.skip(`directory links unavailable: ${error.code}`); return; }
    throw error;
  }

  const result = store.seedScorePoints(id);
  assert.equal(result.archiveFailed, true);
  assert.equal(result.purgedLegacyPoints, 0);
  assert.deepEqual(readdirSync(outside), []);
  assert.deepEqual(rowsFor(file, pointId).hits.map((hit) => hit.id), [hitId]);
  assert.equal(store.listScorePoints(id).summary.legacyArchiveFailed, true);
});

test("a SQLite delete failure rolls scoring cleanup back instead of swallowing the error or losing hits", (t) => {
  const { store, id, file, runs } = fixture(t, "Score archive rollback probe");
  const pointId = insertPoint(file, { code: "retired-rollback", name: "Rollback legacy item" });
  const firstHit = insertHit(file, pointId, "rollback evidence one");
  const secondHit = insertHit(file, pointId, "rollback evidence two");
  withRaw(file, (db) => db.exec(`CREATE TRIGGER redteam_score_test_refuse_delete
    BEFORE DELETE ON score_point WHEN OLD.id = ${Number(pointId)}
    BEGIN SELECT RAISE(ABORT, 'score archive delete refused'); END`));

  assert.throws(() => store.seedScorePoints(id), /score archive delete refused/);
  assert.deepEqual(rowsFor(file, pointId).hits.map((hit) => hit.id), [firstHit, secondHit]);
  const archivedDuringRollback = archiveFiles(runs);
  assert.equal(archivedDuringRollback.length, 1, "the safe archive remains as an extra copy after rollback");
  assert.equal(JSON.parse(readFileSync(join(runs, archivedDuringRollback[0]), "utf8")).hits.length, 2);

  withRaw(file, (db) => db.exec("DROP TRIGGER redteam_score_test_refuse_delete"));
  const retried = store.seedScorePoints(id);
  assert.equal(retried.purgedLegacyPoints, 1);
  assert.equal(retried.purgedLegacyHits, 2);
  assert.equal(retried.archiveFailed, undefined);
  assert.equal(rowsFor(file, pointId).point, undefined);
  assert.equal(archiveFiles(runs).length, 2, "an earlier archive is never overwritten");
});

test("scoring metadata SQL failures are reported instead of being silently ignored", (t) => {
  const { store, id, file } = fixture(t, "Score backfill failure probe");
  const firstCode = withRaw(file, (db) => db.prepare("SELECT code FROM score_point WHERE builtin = 1 ORDER BY id LIMIT 1").get().code);
  const before = withRaw(file, (db) => Number(db.prepare("SELECT COUNT(*) AS n FROM score_point").get().n));
  withRaw(file, (db) => db.exec(`CREATE TRIGGER redteam_score_test_refuse_backfill
    BEFORE UPDATE ON score_point WHEN NEW.code = '${String(firstCode).replaceAll("'", "''")}'
    BEGIN SELECT RAISE(ABORT, 'score metadata sync refused'); END`));

  assert.throws(() => store.seedScorePoints(id), /score metadata sync refused/);
  assert.equal(withRaw(file, (db) => Number(db.prepare("SELECT COUNT(*) AS n FROM score_point").get().n)), before);
});

test("a built-in scoring metadata sync failure propagates after the backfill", (t) => {
  const { store, id, file } = fixture(t, "Score metadata sync failure probe");
  const code = withRaw(file, (db) => db.prepare("SELECT code FROM score_point WHERE builtin = 1 ORDER BY id LIMIT 1").get().code);
  const triggered = String(code).replaceAll("'", "''");
  withRaw(file, (db) => db.exec(`CREATE TRIGGER redteam_score_test_refuse_metadata_sync
    BEFORE UPDATE OF name ON score_point WHEN OLD.builtin = 1 AND OLD.code = '${triggered}'
    BEGIN SELECT RAISE(ABORT, 'score metadata sync refused'); END`));

  assert.throws(() => store.seedScorePoints(id), /score metadata sync refused/);
  assert.equal(withRaw(file, (db) => db.prepare("SELECT code FROM score_point WHERE code = ?").get(code).code), code);
});

test("deleting a custom score point removes its hits atomically and reports the removed hit count", (t) => {
  const { store, id, file } = fixture(t, "Score delete transaction probe");
  const pointId = insertPoint(file, { code: "operator-delete", name: "Operator removal", points: 35, legacy: 0, builtin: 0 });
  const firstHit = insertHit(file, pointId, "first removable hit");
  const secondHit = insertHit(file, pointId, "second removable hit");
  withRaw(file, (db) => db.exec(`CREATE TRIGGER redteam_score_test_refuse_point_delete
    BEFORE DELETE ON score_point WHEN OLD.id = ${Number(pointId)}
    BEGIN SELECT RAISE(ABORT, 'score point delete refused'); END`));

  assert.throws(() => store.deleteScorePoint(id, pointId), /score point delete refused/);
  assert.deepEqual(rowsFor(file, pointId).hits.map((hit) => hit.id), [firstHit, secondHit]);
  assert.equal(rowsFor(file, pointId).point.id, pointId);

  withRaw(file, (db) => {
    db.exec("DROP TRIGGER redteam_score_test_refuse_point_delete");
    db.prepare("UPDATE score_hit SET evidence = ? WHERE id = ?").run("still readable after rollback", firstHit);
  });
  assert.equal(rowsFor(file, pointId).hits[0].evidence, "still readable after rollback");

  const builtinId = withRaw(file, (db) => Number(db.prepare("SELECT id FROM score_point WHERE builtin = 1 ORDER BY id LIMIT 1").get().id));
  assert.throws(() => store.deleteScorePoint(id, builtinId), (error) => isPublicRedteamError(error) && /built-in score points cannot be deleted/.test(error.message));
  assert.throws(() => store.deleteScorePoint(id, 99999999), (error) => isPublicRedteamError(error) && /score point not found/.test(error.message));

  assert.deepEqual(store.deleteScorePoint(id, pointId), { deleted: pointId, deletedHits: 2 });
  assert.equal(rowsFor(file, pointId).point, undefined);
  assert.deepEqual(rowsFor(file, pointId).hits, []);
  assert.equal(rowsFor(file, builtinId).point.id, builtinId);
});
