import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  UNLOCKED_MODE_V1,
  activateUnlockedMode,
  createUnlockedCoordinator,
  deactivateUnlockedMode,
  evaluateUnlockedMode,
  readUnlockedMode,
  reconcileUnlockedMode,
  unlockedModeFile,
} from "../lib/unlocked-mode.js";
import { readTuning, writeTuning } from "../lib/tuning.js";

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-unlocked-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

const liveRuntime = { hooksAttached: true, steeringAttached: true, guardAttached: true, coordinator: {} };

test("activation is a reversible preset with one authoritative persisted state", (t) => {
  const home = temporaryHome(t);
  const original = writeTuning(
    {
      boost: false,
      injectPosition: "tail",
      askNoBlock: false,
      rewind: true,
      refusalRetry: false,
      refusalDecompose: false,
      refusalSeed: false,
      permissionPatches: false,
      contextManagement: true,
      extraPatches: [18, 19],
    },
    home,
  );

  const active = activateUnlockedMode(home, liveRuntime);
  assert.equal(active.status, "active");
  assert.equal(active.enabled, true);
  assert.equal(active.tuningActive, true);
  assert.equal(active.snapshotPresent, true);
  assert.deepEqual(active.layers, {
    steering: true,
    refusalRetry: true,
    refusalGuard: true,
    correctionBudget: true,
  });
  assert.deepEqual(readTuning(home), {
    ...UNLOCKED_MODE_V1.tuning,
    extraPatches: [],
  });
  assert.equal(readUnlockedMode(home).enabled, true);

  // A second enable must not replace the original rollback snapshot.
  writeTuning({ boost: false }, home);
  activateUnlockedMode(home);
  assert.deepEqual(readUnlockedMode(home).snapshot.tuning, original);

  const off = deactivateUnlockedMode(home);
  assert.equal(off.status, "off");
  assert.equal(off.enabled, false);
  assert.equal(off.snapshotPresent, false);
  assert.deepEqual(readTuning(home), original);
  assert.equal(readUnlockedMode(home).enabled, false);

  // Disabling when already Off is harmless and changes nothing.
  assert.equal(deactivateUnlockedMode(home).status, "off");
  assert.deepEqual(readTuning(home), original);
});

test("drift becomes partial and reconcile repairs it without losing rollback", (t) => {
  const home = temporaryHome(t);
  const original = readTuning(home);
  activateUnlockedMode(home);

  writeTuning({ boost: false, refusalRetry: false, extraPatches: [19] }, home);
  const partial = evaluateUnlockedMode(home, liveRuntime);
  assert.equal(partial.status, "partial");
  assert.equal(partial.enabled, true);
  assert.equal(partial.tuningActive, false);
  assert.deepEqual(partial.mismatchedTuning.sort(), [
    "boost",
    "contextManagement",
    "extraPatches",
    "refusalRetry",
  ]);
  assert.equal(partial.layers.steering, false);
  assert.equal(partial.layers.refusalRetry, false);
  assert.equal(partial.layers.refusalGuard, false);

  const repaired = reconcileUnlockedMode(home, liveRuntime);
  assert.equal(repaired.status, "active");
  assert.equal(repaired.tuningActive, true);
  assert.deepEqual(repaired.mismatchedTuning, []);
  assert.deepEqual(readTuning(home).extraPatches, []);

  assert.equal(reconcileUnlockedMode(home, liveRuntime).status, "active", "reconcile is idempotent");
  deactivateUnlockedMode(home);
  assert.deepEqual(readTuning(home), original);
});

test("status reports attachment explicitly and never infers it from disk", (t) => {
  const home = temporaryHome(t);
  activateUnlockedMode(home);

  // CLI/disk-only view: persisted intent is valid, but this process has not
  // reported its live attachments.
  const diskOnly = evaluateUnlockedMode(home);
  assert.equal(diskOnly.status, "restart_required");
  assert.equal(diskOnly.enabled, true);
  assert.equal(diskOnly.tuningActive, true);
  assert.deepEqual(diskOnly.attached, { hooks: false, steering: false, guard: false, budget: false });
  assert.deepEqual(diskOnly.layers, {
    steering: false,
    refusalRetry: false,
    refusalGuard: false,
    correctionBudget: false,
  });
  assert.equal(evaluateUnlockedMode(home, liveRuntime).status, "active");
  assert.equal(
    evaluateUnlockedMode(home, { ...liveRuntime, hooksAttached: false }).status,
    "restart_required",
  );
  const missingSteering = evaluateUnlockedMode(home, { ...liveRuntime, steeringAttached: false });
  assert.equal(missingSteering.status, "restart_required");
  assert.equal(missingSteering.layers.steering, false);
  assert.equal(missingSteering.layers.refusalRetry, true);
  const missingGuard = evaluateUnlockedMode(home, {
    ...liveRuntime,
    guardAttached: false,
  });
  assert.equal(missingGuard.status, "restart_required");
  assert.equal(missingGuard.layers.refusalGuard, false);
  assert.equal(
    missingGuard.layers.correctionBudget,
    true,
    "stream retries still consume the shared coordinator when the idle guard is unavailable",
  );
  const noBudget = evaluateUnlockedMode(home, { hooksAttached: true, steeringAttached: true, guardAttached: true });
  assert.equal(noBudget.status, "restart_required", "active requires every shared-budget dependency");
  assert.equal(noBudget.layers.correctionBudget, false);
  assert.equal(evaluateUnlockedMode(home, liveRuntime).correctionLimit, 8);
  assert.equal(
    createUnlockedCoordinator().snapshot("probe").limit,
    UNLOCKED_MODE_V1.correctionLimit,
    "the production coordinator reserves two follow-up slots beyond the six request strategies",
  );
  const off = deactivateUnlockedMode(home, liveRuntime);
  assert.equal(off.status, "off");
  assert.deepEqual(off.attached, { hooks: true, steering: true, guard: true, budget: true });
  assert.equal(Object.values(off.layers).some(Boolean), false);
});

test("an enabled state without its rollback snapshot is rejected", (t) => {
  const home = temporaryHome(t);
  const file = unlockedModeFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: 1, enabled: true, snapshot: null }), "utf8");
  assert.throws(() => readUnlockedMode(home), /without a rollback snapshot/);
});
