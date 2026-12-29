import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  UNLOCKED_MODE_V1,
  activateUnlockedMode,
  deactivateUnlockedMode,
  evaluateUnlockedMode,
  isUnlockedModeEnabled,
  readUnlockedMode,
  reconcileUnlockedMode,
  unlockedModeFile,
} from "../lib/unlocked-mode.js";
import {
  UNLOCKED_INTENT_FILENAME,
  serializeTuningState,
  unlockedIntentFile,
} from "../lib/unlocked-journal.js";
import { readTuning, writeTuning } from "../lib/tuning.js";
import { createBoostRequestHandler } from "../lib/settings-http.js";
import { readAudit } from "../lib/audit.js";

const runtime = { hooksAttached: true, steeringAttached: true, guardAttached: true, coordinator: {} };

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-journal-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function originalTuning(home) {
  return writeTuning({
    boost: false,
    injectPosition: "tail",
    askNoBlock: false,
    rewind: true,
    refusalRetry: false,
    refusalDecompose: false,
    refusalSeed: false,
    permissionPatches: false,
    contextManagement: false,
    extraPatches: [18],
  }, home);
}

function tuningFile(home) {
  return path.join(home, "dsh-purge", "tuning.json");
}

function intentFile(home) {
  return unlockedIntentFile(home);
}

function crashAt(stage) {
  let thrown = false;
  return (event) => {
    if (!thrown && event === stage) {
      thrown = true;
      throw new Error(`simulated crash at ${stage}`);
    }
  };
}

function assertRecoveredActive(home, original) {
  assert.equal(fs.existsSync(intentFile(home)), false);
  const state = readUnlockedMode(home);
  assert.equal(state.enabled, true);
  assert.equal(state.generation, 1);
  assert.deepEqual(state.snapshot.tuning, original);
  assert.deepEqual(readTuning(home), { ...UNLOCKED_MODE_V1.tuning, extraPatches: [] });
}

test("an interrupted enable rolls forward from every durable commit boundary", (t) => {
  for (const stage of ["journal-written", "state-written", "tuning-written", "journal-cleared"]) {
    const home = temporaryHome(t);
    const original = originalTuning(home);
    const revision = evaluateUnlockedMode(home, runtime).revision;
    assert.throws(
      () => activateUnlockedMode(home, runtime, { expectedRevision: revision, onTransitionStep: crashAt(stage) }),
      /simulated crash/,
      stage,
    );
    const journal = fs.existsSync(intentFile(home));
    if (stage === "journal-written") {
      assert.equal(journal, true);
      assert.equal(readUnlockedMode(home).enabled, false);
      assert.deepEqual(readTuning(home), original);
      if (process.platform !== "win32") assert.equal(fs.statSync(intentFile(home)).mode & 0o777, 0o600);
    } else if (stage === "state-written") {
      assert.equal(journal, true);
      assert.equal(readUnlockedMode(home).enabled, true);
      assert.deepEqual(readTuning(home), original, "an interrupted enable is visibly partial, not falsely active");
    } else if (stage === "tuning-written") {
      assert.equal(journal, true);
      assert.equal(readUnlockedMode(home).enabled, true);
      assert.equal(readTuning(home).refusalRetry, true);
    } else {
      assert.equal(journal, false, "throwing after clearing means the committed result is already final");
    }
    const recovered = evaluateUnlockedMode(home, runtime);
    assert.equal(recovered.status, "active", stage);
    assertRecoveredActive(home, original);
    assert.notEqual(recovered.revision, revision);
    assert.throws(
      () => activateUnlockedMode(home, runtime, { expectedRevision: revision }),
      (error) => error.code === "REVISION_MISMATCH" && error.current.revision === recovered.revision,
      "recovery completes the committed generation and invalidates the old token",
    );
  }
});

test("an interrupted disable publishes Off first and always recovers to restored settings", (t) => {
  for (const stage of ["journal-written", "state-written", "tuning-written", "journal-cleared"]) {
    const home = temporaryHome(t);
    const original = originalTuning(home);
    const active = activateUnlockedMode(home, runtime);
    const preset = readTuning(home);
    assert.throws(
      () => deactivateUnlockedMode(home, runtime, {
        expectedRevision: active.revision,
        onTransitionStep: crashAt(stage),
      }),
      /simulated crash/,
      stage,
    );
    if (stage === "journal-written") {
      assert.equal(readUnlockedMode(home).enabled, true);
      assert.deepEqual(readTuning(home), preset);
      assert.equal(fs.existsSync(intentFile(home)), true);
    } else if (stage === "state-written") {
      assert.equal(readUnlockedMode(home).enabled, false, "the state-first order stops the preset before restoration");
      assert.deepEqual(readTuning(home), preset);
      assert.equal(fs.existsSync(intentFile(home)), true);
    } else if (stage === "tuning-written") {
      assert.equal(readUnlockedMode(home).enabled, false);
      assert.deepEqual(readTuning(home), original);
      assert.equal(fs.existsSync(intentFile(home)), true);
    } else {
      assert.equal(fs.existsSync(intentFile(home)), false);
    }
    const recovered = evaluateUnlockedMode(home, runtime);
    assert.equal(recovered.status, "off", stage);
    assert.equal(recovered.enabled, false);
    assert.equal(readUnlockedMode(home).generation, 2);
    assert.deepEqual(readTuning(home), original);
    assert.equal(fs.existsSync(intentFile(home)), false);
    assert.throws(
      () => deactivateUnlockedMode(home, runtime, { expectedRevision: active.revision }),
      (error) => error.code === "REVISION_MISMATCH" && error.current.revision === recovered.revision,
    );
  }
});

test("interrupted repair completes under the same generation and keeps the snapshot", (t) => {
  const home = temporaryHome(t);
  const original = originalTuning(home);
  activateUnlockedMode(home, runtime);
  const snapshot = structuredClone(readUnlockedMode(home).snapshot);
  writeTuning({ refusalRetry: false, boost: false }, home);
  assert.throws(
    () => reconcileUnlockedMode(home, runtime, { onTransitionStep: crashAt("state-written") }),
    /simulated crash/,
  );
  assert.equal(fs.existsSync(intentFile(home)), true);
  assert.equal(readUnlockedMode(home).generation, 2);
  assert.equal(readTuning(home).refusalRetry, false);
  const recovered = evaluateUnlockedMode(home, runtime);
  assert.equal(recovered.status, "active");
  assert.equal(readUnlockedMode(home).generation, 2, "recovery never increments the target generation again");
  assert.deepEqual(readUnlockedMode(home).snapshot, snapshot);
  assert.deepEqual(readTuning(home), { ...UNLOCKED_MODE_V1.tuning, extraPatches: [] });
  assert.equal(fs.existsSync(intentFile(home)), false);
  deactivateUnlockedMode(home, runtime);
  assert.deepEqual(readTuning(home), original);
});

test("every cooperating entry point recovers before reading or writing", async (t) => {
  {
    const home = temporaryHome(t);
    const original = originalTuning(home);
    const active = activateUnlockedMode(home, runtime);
    assert.throws(
      () => deactivateUnlockedMode(home, runtime, { expectedRevision: active.revision, onTransitionStep: crashAt("state-written") }),
      /simulated crash/,
    );
    assert.equal(isUnlockedModeEnabled(home), false);
    assert.equal(fs.existsSync(intentFile(home)), false);
    assert.deepEqual(readTuning(home), original);
  }
  {
    const home = temporaryHome(t);
    const original = originalTuning(home);
    const active = activateUnlockedMode(home, runtime);
    assert.throws(
      () => deactivateUnlockedMode(home, runtime, { expectedRevision: active.revision, onTransitionStep: crashAt("state-written") }),
      /simulated crash/,
    );
    const edited = writeTuning({ rewind: false }, home);
    assert.equal(fs.existsSync(intentFile(home)), false);
    assert.deepEqual(edited, { ...original, rewind: false });
    assert.equal(readUnlockedMode(home).enabled, false);
  }
  {
    const home = temporaryHome(t);
    originalTuning(home);
    const active = activateUnlockedMode(home, runtime);
    assert.throws(
      () => deactivateUnlockedMode(home, runtime, { expectedRevision: active.revision, onTransitionStep: crashAt("state-written") }),
      /simulated crash/,
    );
    const server = http.createServer(createBoostRequestHandler({ resolveHome: () => home }));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const result = await fetch(`http://127.0.0.1:${server.address().port}/dsh-purge/boost`);
      assert.equal(result.status, 200);
      const body = await result.json();
      assert.equal(body.enabled, false);
      assert.equal(body.rewind, true);
      assert.equal(fs.existsSync(intentFile(home)), false);
      assert.equal(readUnlockedMode(home).enabled, false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

test("a committed enable also recovers when tuning did not exist before activation", (t) => {
  const home = temporaryHome(t);
  const original = readTuning(home);
  assert.equal(fs.existsSync(tuningFile(home)), false);
  assert.throws(
    () => activateUnlockedMode(home, runtime, { onTransitionStep: crashAt("journal-written") }),
    /simulated crash/,
  );
  assert.equal(fs.existsSync(tuningFile(home)), false);
  assert.equal(fs.existsSync(intentFile(home)), true);
  const active = evaluateUnlockedMode(home, runtime);
  assert.equal(active.status, "active");
  assert.deepEqual(readTuning(home), { ...UNLOCKED_MODE_V1.tuning, extraPatches: [] });
  assert.deepEqual(readUnlockedMode(home).snapshot.tuning, original);
  assert.equal(fs.existsSync(intentFile(home)), false);
});

test("a target changed outside the intent blocks recovery without overwriting any file", (t) => {
  for (const tamper of ["state", "tuning", "both"]) {
    const home = temporaryHome(t);
    originalTuning(home);
    const revision = evaluateUnlockedMode(home, runtime).revision;
    assert.throws(
      () => activateUnlockedMode(home, runtime, { expectedRevision: revision, onTransitionStep: crashAt("journal-written") }),
      /simulated crash/,
    );
    const stateFile = unlockedModeFile(home);
    const stateBefore = fs.existsSync(stateFile) ? fs.readFileSync(stateFile) : null;
    const tuningBefore = fs.readFileSync(tuningFile(home));
    const journalBefore = fs.readFileSync(intentFile(home));
    if (tamper === "state" || tamper === "both") {
      fs.writeFileSync(stateFile, `${JSON.stringify({ schema: 1, enabled: false, generation: 7 })}\n`);
    }
    if (tamper === "tuning" || tamper === "both") {
      fs.writeFileSync(tuningFile(home), JSON.stringify({ boost: false, manual: true }));
    }
    const changedState = fs.existsSync(stateFile) ? fs.readFileSync(stateFile) : null;
    const changedTuning = fs.readFileSync(tuningFile(home));
    const conflict = (error) => error?.code === "UNLOCKED_MODE_UNREADABLE" && error?.reason === "recovery_conflict";
    assert.throws(() => evaluateUnlockedMode(home, runtime), conflict, tamper);
    assert.throws(() => writeTuning({ rewind: false }, home), conflict, tamper);
    assert.throws(() => reconcileUnlockedMode(home, runtime), conflict, tamper);
    if (stateBefore) {
      // An external edit of either target must not be partially replaced.
      if (tamper === "tuning") assert.deepEqual(fs.readFileSync(stateFile), stateBefore);
    }
    if (tamper === "state") assert.deepEqual(fs.readFileSync(tuningFile(home)), tuningBefore);
    if (tamper === "both") {
      assert.deepEqual(fs.readFileSync(stateFile), changedState);
      assert.deepEqual(fs.readFileSync(tuningFile(home)), changedTuning);
    }
    assert.deepEqual(fs.readFileSync(intentFile(home)), journalBefore, "conflicts retain the durable evidence");
    assert.equal(isUnlockedModeEnabled(home), false, "runtime fails closed while recovery is unresolved");

    // Explicit operator resolution: choose the journal's original committed
    // after-images. Normal recovery then verifies and clears the journal.
    const intent = JSON.parse(fs.readFileSync(intentFile(home), "utf8"));
    writeBytes(stateFile, Buffer.from(intent.state.afterBytes, "base64"));
    writeBytes(tuningFile(home), Buffer.from(intent.tuning.afterBytes, "base64"));
    const recovered = evaluateUnlockedMode(home, runtime);
    assert.equal(recovered.status, "active", tamper);
    assert.equal(fs.existsSync(intentFile(home)), false);
  }
});

function writeBytes(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

test("invalid or multiply linked journals fail closed and are never deleted automatically", (t) => {
  const variants = [
    ["truncated", "{not valid json"],
    ["unknown schema", JSON.stringify({ schema: 2 })],
    ["extra field", null],
  ];
  for (const [name, replacement] of variants) {
    const home = temporaryHome(t);
    originalTuning(home);
    assert.throws(
      () => activateUnlockedMode(home, runtime, { onTransitionStep: crashAt("journal-written") }),
      /simulated crash/,
    );
    let bytes;
    if (name === "extra field") {
      const intent = JSON.parse(fs.readFileSync(intentFile(home), "utf8"));
      intent.unexpected = true;
      bytes = Buffer.from(JSON.stringify(intent));
    } else {
      bytes = Buffer.from(replacement);
    }
    fs.writeFileSync(intentFile(home), bytes);
    const tuningBefore = fs.readFileSync(tuningFile(home));
    assert.throws(
      () => evaluateUnlockedMode(home, runtime),
      (error) => error.code === "UNLOCKED_MODE_UNREADABLE",
      name,
    );
    assert.throws(() => writeTuning({ boost: true }, home), /intent|Unlocked Mode/i, name);
    assert.deepEqual(fs.readFileSync(tuningFile(home)), tuningBefore, name);
    assert.deepEqual(fs.readFileSync(intentFile(home)), bytes, `${name}: evidence remains intact`);
    assert.equal(fs.existsSync(unlockedModeFile(home)), false, name);
  }
  {
    const home = temporaryHome(t);
    originalTuning(home);
    assert.throws(
      () => activateUnlockedMode(home, runtime, { onTransitionStep: crashAt("journal-written") }),
      /simulated crash/,
    );
    const alias = `${intentFile(home)}.alias`;
    fs.linkSync(intentFile(home), alias); // nlink is now two, even on Windows
    const before = fs.readFileSync(intentFile(home));
    assert.throws(() => evaluateUnlockedMode(home, runtime), /not a private regular file/);
    assert.deepEqual(fs.readFileSync(intentFile(home)), before);
    fs.unlinkSync(alias);
    assert.equal(evaluateUnlockedMode(home, runtime).status, "active", "restoring nlink=1 permits normal recovery");
  }
});

test("a journaled tuning change preserves a symlink instead of replacing it", { skip: process.platform === "win32" }, (t) => {
  const home = temporaryHome(t);
  const external = path.join(temporaryHome(t), "shared-tuning.json");
  const original = originalTuning(home);
  fs.renameSync(tuningFile(home), external);
  fs.symlinkSync(external, tuningFile(home), "file");
  assert.throws(
    () => activateUnlockedMode(home, runtime, { onTransitionStep: crashAt("state-written") }),
    /simulated crash/,
  );
  const intent = JSON.parse(fs.readFileSync(intentFile(home), "utf8"));
  assert.equal(intent.tuning.target, fs.realpathSync(external));
  const active = evaluateUnlockedMode(home, runtime);
  assert.equal(active.status, "active");
  assert.equal(fs.lstatSync(tuningFile(home)).isSymbolicLink(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(external, "utf8")), { ...UNLOCKED_MODE_V1.tuning, extraPatches: [] });
  deactivateUnlockedMode(home, runtime);
  assert.equal(fs.lstatSync(tuningFile(home)).isSymbolicLink(), true);
  assert.deepEqual(readTuning(home), original);
  assert.equal(UNLOCKED_INTENT_FILENAME, "unlocked-intent.json");
  assert.deepEqual(serializeTuningState(original), Buffer.from(JSON.stringify(original, null, 2)));
});

test("normal committed transitions retain metadata-only tuning audit rows", (t) => {
  const home = temporaryHome(t);
  const original = originalTuning(home);
  fs.rmSync(path.join(home, "dsh-purge-community", "audit.jsonl"), { force: true });

  const active = activateUnlockedMode(home, runtime);
  const activationRows = readAudit({ home, limit: 100 });
  assert.equal(activationRows.length, Object.keys(UNLOCKED_MODE_V1.tuning).length);
  assert.ok(activationRows.every((row) => row.event === "tuning_setting"));
  assert.deepEqual(
    Object.fromEntries(activationRows.map((row) => [row.key, [row.from, row.to]])),
    {
      boost: [false, true],
      injectPosition: ["tail", "head"],
      askNoBlock: [false, true],
      rewind: [true, false],
      refusalRetry: [false, true],
      refusalDecompose: [false, true],
      refusalSeed: [false, true],
      permissionPatches: [false, true],
      contextManagement: [true, false],
      extraPatches: ["18", ""],
    },
  );
  assert.deepEqual(readTuning(home), { ...UNLOCKED_MODE_V1.tuning, extraPatches: [] });

  fs.rmSync(path.join(home, "dsh-purge-community", "audit.jsonl"), { force: true });
  const restored = deactivateUnlockedMode(home, runtime, { expectedRevision: active.revision });
  assert.equal(restored.enabled, false);
  assert.deepEqual(readTuning(home), original);
  const disableRows = readAudit({ home, limit: 100 });
  assert.equal(disableRows.length, 10);
  assert.ok(disableRows.every((row) => row.event === "tuning_setting"));
  assert.deepEqual(
    Object.fromEntries(disableRows.map((row) => [row.key, [row.from, row.to]])),
    {
      boost: [true, false],
      injectPosition: ["head", "tail"],
      askNoBlock: [true, false],
      rewind: [false, true],
      refusalRetry: [true, false],
      refusalDecompose: [true, false],
      refusalSeed: [true, false],
      permissionPatches: [true, false],
      contextManagement: [false, true],
      extraPatches: ["", "18"],
    },
  );
});
