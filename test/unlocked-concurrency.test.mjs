import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { readTuning, writeTuning, withTuningLock } from "../lib/tuning.js";
import { readBoost, writeBoost } from "../lib/boost.js";
import {
  activateUnlockedMode,
  deactivateUnlockedMode,
  evaluateUnlockedMode,
  readUnlockedMode,
  reconcileUnlockedMode,
  unlockedModeFile,
} from "../lib/unlocked-mode.js";
import { acquireMaintenanceLock } from "../lib/maintenance-lock.js";
import { createUnlockedRequestHandler } from "../lib/unlocked-http.js";
import { createBoostRequestHandler, parseBoostPatch } from "../lib/settings-http.js";

const runtime = {
  hooksAttached: true,
  steeringAttached: true,
  guardAttached: true,
  coordinator: {},
};

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-concurrency-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

async function withServer(t, handler) {
  const server = http.createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  return function request({ method = "GET", body } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(body);
      const outgoing = http.request({
        host: "127.0.0.1",
        port,
        method,
        headers: {
          ...(payload ? { "content-type": "application/json", "content-length": String(payload.length) } : {}),
        },
      }, (incoming) => {
        const chunks = [];
        incoming.on("data", (chunk) => chunks.push(chunk));
        incoming.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          resolve({ status: incoming.statusCode, headers: incoming.headers, json: JSON.parse(raw) });
        });
      });
      outgoing.on("error", reject);
      if (payload) outgoing.write(payload);
      outgoing.end();
    });
  };
}

test("revision tokens reject stale intent and a generation prevents ABA replay", (t) => {
  const home = temporaryHome(t);
  const original = writeTuning({ boost: false, injectPosition: "tail", refusalRetry: false }, home);
  const off = evaluateUnlockedMode(home, runtime);
  assert.match(off.revision, /^rev1:[0-9a-f]{64}$/);
  assert.equal(evaluateUnlockedMode(home).revision, off.revision, "runtime attachment is not persisted state");

  const enabled = activateUnlockedMode(home, runtime, { expectedRevision: off.revision });
  assert.equal(enabled.status, "active");
  assert.equal(enabled.changed, true);
  assert.notEqual(enabled.revision, off.revision);
  const persisted = fs.readFileSync(unlockedModeFile(home), "utf8");

  const repeated = activateUnlockedMode(home, runtime, { expectedRevision: enabled.revision });
  assert.equal(repeated.changed, false);
  assert.equal(repeated.revision, enabled.revision);
  assert.equal(fs.readFileSync(unlockedModeFile(home), "utf8"), persisted, "a no-op does not rewrite the snapshot");

  assert.throws(
    () => activateUnlockedMode(home, runtime, { expectedRevision: off.revision }),
    (error) => error.code === "REVISION_MISMATCH" && error.current.revision === enabled.revision,
    "retrying a successful activation with its old token must not be reported as another commit",
  );
  assert.throws(
    () => deactivateUnlockedMode(home, runtime, { expectedRevision: off.revision }),
    (error) => error.code === "REVISION_MISMATCH" && error.current.revision === enabled.revision,
  );
  assert.equal(readTuning(home).refusalRetry, true);
  assert.equal(readUnlockedMode(home).enabled, true);

  const disabled = deactivateUnlockedMode(home, runtime, { expectedRevision: enabled.revision });
  assert.equal(disabled.status, "off");
  assert.equal(disabled.changed, true);
  assert.deepEqual(readTuning(home), original);
  const offAgain = deactivateUnlockedMode(home, runtime, { expectedRevision: disabled.revision });
  assert.equal(offAgain.changed, false);
  assert.equal(offAgain.revision, disabled.revision);

  // The effective tuning is byte-for-byte equivalent to the first Off state,
  // but this is a later committed transition. Its token must be different.
  assert.notEqual(disabled.revision, off.revision);
  const reenabled = activateUnlockedMode(home, runtime, { expectedRevision: disabled.revision });
  const restored = deactivateUnlockedMode(home, runtime, { expectedRevision: reenabled.revision });
  assert.deepEqual(readTuning(home), original);
  assert.notEqual(restored.revision, off.revision);
  assert.throws(
    () => activateUnlockedMode(home, runtime, { expectedRevision: off.revision }),
    (error) => error.code === "REVISION_MISMATCH" && error.current.revision === restored.revision,
    "an old Off token must not become valid again after an enable/disable cycle",
  );
  assert.equal(readUnlockedMode(home).snapshot, null);
});

test("reconciliation invalidates drift-era tokens and preserves the original rollback snapshot", (t) => {
  const home = temporaryHome(t);
  const original = writeTuning({ refusalRetry: false, boost: false }, home);
  const off = evaluateUnlockedMode(home, runtime);
  const active = activateUnlockedMode(home, runtime, { expectedRevision: off.revision });
  const originalSnapshot = structuredClone(readUnlockedMode(home).snapshot);
  assert.deepEqual(originalSnapshot.tuning, original);

  writeTuning({ refusalRetry: false }, home);
  const drift = evaluateUnlockedMode(home, runtime);
  assert.equal(drift.status, "partial");
  assert.deepEqual(drift.mismatchedTuning, ["refusalRetry"]);
  assert.notEqual(drift.revision, active.revision);

  const repaired = reconcileUnlockedMode(home, runtime);
  assert.equal(repaired.changed, true);
  assert.equal(repaired.status, "active");
  assert.deepEqual(repaired.mismatchedTuning, []);
  assert.notEqual(repaired.revision, drift.revision);
  assert.notEqual(repaired.revision, active.revision, "repair is a new generation, not a return to an old token");
  assert.deepEqual(readUnlockedMode(home).snapshot, originalSnapshot);
  const again = reconcileUnlockedMode(home, runtime);
  assert.equal(again.changed, false);
  assert.equal(again.revision, repaired.revision);

  assert.throws(
    () => deactivateUnlockedMode(home, runtime, { expectedRevision: drift.revision }),
    (error) => error.code === "REVISION_MISMATCH" && error.current.revision === repaired.revision,
  );
  assert.throws(
    () => deactivateUnlockedMode(home, runtime, { expectedRevision: active.revision }),
    (error) => error.code === "REVISION_MISMATCH",
  );
  assert.equal(readUnlockedMode(home).enabled, true);
  const disabled = deactivateUnlockedMode(home, runtime, { expectedRevision: repaired.revision });
  assert.deepEqual(readTuning(home), original);
  assert.equal(disabled.status, "off");
});

test("legacy writers and preset transitions cannot run inside another tuning transaction", (t) => {
  const home = temporaryHome(t);
  const original = writeTuning({ boost: false }, home);
  const off = evaluateUnlockedMode(home, runtime);
  let checks = 0;
  withTuningLock(home, ({ write }) => {
    const busy = (error) => error.code === "MAINTENANCE_BUSY";
    assert.throws(() => writeTuning({ rewind: true }, home), busy);
    assert.throws(() => writeBoost(true, home), busy);
    assert.throws(() => activateUnlockedMode(home, runtime, { expectedRevision: off.revision }), busy);
    assert.throws(() => reconcileUnlockedMode(home, runtime), busy);
    assert.throws(() => evaluateUnlockedMode(home, runtime), busy);
    assert.deepEqual(readTuning(home), original);
    assert.equal(readUnlockedMode(home).enabled, false);
    write({ rewind: true });
    checks += 1;
  });
  assert.equal(checks, 1);
  assert.equal(readTuning(home).rewind, true);
  const enabled = activateUnlockedMode(home, runtime, { expectedRevision: evaluateUnlockedMode(home, runtime).revision });
  assert.equal(enabled.status, "active");
});

test("two concurrent enable requests with one token have one winner and cannot overwrite the snapshot", async (t) => {
  const home = temporaryHome(t);
  const original = writeTuning({ boost: false, refusalRetry: false }, home);
  const diagnostics = [];
  const request = await withServer(t, createUnlockedRequestHandler({
    resolveHome: () => home,
    runtime,
    onDiagnostic: (code) => diagnostics.push(code),
  }));
  const initial = await request();
  assert.equal(initial.status, 200);
  assert.equal(initial.json.status, "off");

  const missing = await request({ method: "POST", body: '{"enabled":true}' });
  assert.equal(missing.status, 428);
  assert.equal(missing.json.code, "revision_required");
  for (const token of [null, "", "rev1:1234", `rev1:${"A".repeat(64)}`, `sha256:${"a".repeat(64)}`]) {
    const malformed = await request({ method: "POST", body: JSON.stringify({ enabled: true, expectedRevision: token }) });
    assert.equal(malformed.status, 400, String(token));
    assert.equal(malformed.json.code, "invalid_revision");
  }
  assert.equal(readUnlockedMode(home).enabled, false);
  assert.deepEqual(readTuning(home), original);

  const body = JSON.stringify({ enabled: true, expectedRevision: initial.json.revision });
  const replies = await Promise.all([
    request({ method: "POST", body }),
    request({ method: "POST", body }),
  ]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
  const winner = replies.find((reply) => reply.status === 200);
  const loser = replies.find((reply) => reply.status === 409);
  assert.equal(winner.json.changed, true);
  assert.equal(winner.json.status, "active");
  assert.equal(loser.json.code, "stale_revision");
  assert.equal(loser.json.revision, winner.json.revision);
  assert.deepEqual(readUnlockedMode(home).snapshot.tuning, original);

  const retry = await request({ method: "POST", body });
  assert.equal(retry.status, 409, "a lost success response is retried as stale, never as a second commit");
  assert.equal(retry.json.revision, winner.json.revision);
  assert.deepEqual(readUnlockedMode(home).snapshot.tuning, original);
  assert.deepEqual(diagnostics, [], "expected revision conflicts are not operational warnings");
});

test("a held maintenance lock yields a retryable busy response without changing mode or tuning", async (t) => {
  const home = temporaryHome(t);
  const original = writeTuning({ boost: false, refusalRetry: false }, home);
  const unlocked = await withServer(t, createUnlockedRequestHandler({ resolveHome: () => home, runtime }));
  const boost = await withServer(t, createBoostRequestHandler({ resolveHome: () => home, runtime }));
  const initial = await unlocked();
  const active = await unlocked({
    method: "POST",
    body: JSON.stringify({ enabled: true, expectedRevision: initial.json.revision }),
  });
  assert.equal(active.status, 200);
  const activeTuning = readTuning(home);

  const lock = acquireMaintenanceLock(path.join(home, "dsh-purge"));
  let blockedMode;
  let blockedBoost;
  try {
    blockedMode = await unlocked({
      method: "POST",
      body: JSON.stringify({ enabled: false, expectedRevision: active.json.revision }),
    });
    blockedBoost = await boost({ method: "POST", body: '{"enabled":false}' });
  } finally {
    assert.equal(lock.release(), null);
  }
  for (const response of [blockedMode, blockedBoost]) {
    assert.equal(response.status, 503);
    assert.equal(response.json.code, "state_busy");
    assert.equal(response.headers["retry-after"], "1");
    assert.equal(response.headers["cache-control"], "no-store");
  }
  assert.equal(readUnlockedMode(home).enabled, true);
  assert.deepEqual(readTuning(home), activeTuning);
  assert.equal(readBoost(home), true);

  const disabled = await unlocked({
    method: "POST",
    body: JSON.stringify({ enabled: false, expectedRevision: active.json.revision }),
  });
  assert.equal(disabled.status, 200, "the same intent remains usable after the lock is released");
  assert.equal(disabled.json.status, "off");
  assert.deepEqual(readTuning(home), original);
});

test("Boost updates compare revisions and check preset ownership inside the shared transaction", async (t) => {
  const home = temporaryHome(t);
  writeTuning({ boost: false, refusalRetry: false }, home);
  const unlocked = await withServer(t, createUnlockedRequestHandler({ resolveHome: () => home, runtime }));
  const boost = await withServer(t, createBoostRequestHandler({ resolveHome: () => home }));
  const initial = await unlocked();
  assert.equal(parseBoostPatch({ enabled: false }).expectedRevision, undefined);
  assert.equal(parseBoostPatch({ enabled: false, expectedRevision: initial.json.revision }).expectedRevision, initial.json.revision);
  for (const token of [null, "", "rev1:123", `rev1:${"G".repeat(64)}`, 7]) {
    assert.deepEqual(parseBoostPatch({ enabled: false, expectedRevision: token }), { ok: false, code: "invalid_revision" });
  }

  const malformed = await boost({ method: "POST", body: '{"enabled":false,"expectedRevision":"bad"}' });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.json.code, "invalid_revision");
  const stale = await boost({
    method: "POST",
    body: JSON.stringify({ enabled: false, expectedRevision: `rev1:${"a".repeat(64)}` }),
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, "stale_revision");
  assert.equal(stale.json.revision, initial.json.revision);
  assert.equal(readBoost(home), false);

  // One token, one commit: a legacy edit and activation race on the same
  // observed Off state. Rewind must change (the preset requires it false).
  const oldRevision = (await unlocked()).json.revision;
  const legacyEdit = JSON.stringify({ rewind: true, expectedRevision: oldRevision });
  const activate = JSON.stringify({ enabled: true, expectedRevision: oldRevision });
  const [boostReply, modeReply] = await Promise.all([
    boost({ method: "POST", body: legacyEdit }),
    unlocked({ method: "POST", body: activate }),
  ]);
  assert.deepEqual([boostReply.status, modeReply.status].sort(), [200, 409]);
  const now = readUnlockedMode(home);
  if (now.enabled) {
    assert.equal(modeReply.status, 200);
    assert.equal(boostReply.status, 409);
    assert.equal(boostReply.json.code, "stale_revision");
    assert.equal(readBoost(home), true, "the enabled preset is never left partially overridden");
    assert.equal(readTuning(home).refusalRetry, true);
    assert.equal(readTuning(home).rewind, false);
    const blocked = await boost({
      method: "POST",
      body: JSON.stringify({ permissionPatches: false, contextManagement: true, expectedRevision: modeReply.json.revision }),
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json.code, "unlocked_mode_conflict");
    assert.equal(blocked.json.revision, modeReply.json.revision);
    assert.equal(readTuning(home).contextManagement, false);
  } else {
    assert.equal(boostReply.status, 200);
    assert.equal(modeReply.status, 409);
    assert.equal(modeReply.json.code, "stale_revision");
    assert.equal(modeReply.json.revision, (await unlocked()).json.revision);
    assert.equal(readBoost(home), false);
    assert.deepEqual(readTuning(home).refusalRetry, false);
    assert.equal(readTuning(home).rewind, true);
  }
});
