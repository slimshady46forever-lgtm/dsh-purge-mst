import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RedteamStore } from "../lib/redteam/store-core.js";

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "dsh-purge-stage-migration-"));
  return root;
}

function withRawDatabase(file, action) {
  const db = new DatabaseSync(file);
  try {
    return action(db);
  } finally {
    db.close();
  }
}

function insertLegacyStage(db, code, name) {
  db.prepare("INSERT INTO stage(code, name) VALUES(?, ?)").run(code, name);
}

for (const legacyTargetName of ["靶标系统权限", "target system privileges"]) {
  test(`target migration removes legacy stage residue (${legacyTargetName}) so all five current stages seed`, (t) => {
    const root = tempRoot(t);
    const initial = new RedteamStore(root);
    const opened = initial.openEngagement("Legacy stage residue probe");
    const id = opened.id;
    const file = initial.dbPathOf(id);
    initial.close();

    withRawDatabase(file, (db) => {
      db.exec("DELETE FROM stage");
      for (const code of ["external", "foothold", "tunnel", "privilege"]) insertLegacyStage(db, code, `old ${code}`);
      insertLegacyStage(db, "target", legacyTargetName);
      insertLegacyStage(db, "retired-unknown", "old unknown stage");
    });

    const reopened = new RedteamStore(root);
    t.after(() => {
      reopened.close();
      rmSync(root, { recursive: true, force: true });
    });
    const stages = reopened.listStages(id);
    assert.deepEqual(stages.map((stage) => stage.code), ["recon", "internet", "boundary", "internal", "target"]);
    assert.equal(stages.find((stage) => stage.code === "target").name, "engagement access");
    assert.deepEqual(reopened.seedStages(id), { seeded: 0 }, "a second open is idempotent");
  });
}

test("stage cleanup removes unknown residue without replacing current customized stages", (t) => {
  const root = tempRoot(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const initial = new RedteamStore(root);
  const id = initial.openEngagement("Current stage preservation probe").id;
  const file = initial.dbPathOf(id);
  assert.equal(initial.listStages(id).length, 5);
  initial.saveStage(id, { code: "target", name: "Custom engagement objective", goal: "preserve this operator edit" });
  initial.saveStage(id, { code: "recon", name: "Custom discovery phase" });
  initial.close();

  withRawDatabase(file, (db) => {
    insertLegacyStage(db, "retired-unknown", "old unknown stage");
  });

  for (let open = 0; open < 2; open += 1) {
    const reopened = new RedteamStore(root);
    try {
      const stages = reopened.listStages(id);
      assert.deepEqual(stages.map((stage) => stage.code), ["recon", "internet", "boundary", "internal", "target"]);
      assert.equal(stages.find((stage) => stage.code === "target").name, "Custom engagement objective");
      assert.equal(stages.find((stage) => stage.code === "target").goal, "preserve this operator edit");
      assert.equal(stages.find((stage) => stage.code === "recon").name, "Custom discovery phase");
    } finally {
      reopened.close();
    }
  }
});
