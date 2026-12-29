import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { reapplyLockBase, withReapplyLock } from "../lib/reapply-lock.js";
import { reapplyInstalled } from "../lib/reapply.js";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const lockModule = pathToFileURL(path.join(root, "lib", "maintenance-lock.js")).href;

function temporaryBase(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-reapply-guard-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

test("the default reapply guard is outside any one DSH profile", () => {
  const base = reapplyLockBase();
  assert.equal(path.isAbsolute(base), true);
  assert.equal(path.basename(base), "dsh-purge-reapply-lock");
  assert.equal(base.startsWith(path.join(os.homedir(), ".dsh")), true);
  assert.throws(() => reapplyLockBase({ reapplyLockBase: " " }), /non-empty path/);
});

test("the real guard is held across awaits, rejects overlap without running work, and releases", async (t) => {
  const base = temporaryBase(t);
  let entered;
  let finish;
  const enteredWork = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { finish = resolve; });
  let started = 0;
  const first = withReapplyLock({ reapplyLockBase: base }, async () => {
    started += 1;
    entered();
    await gate;
    return { ok: true, result: "first" };
  });
  await enteredWork;

  const overlap = await withReapplyLock({ reapplyLockBase: base }, async () => {
    started += 1;
    return { ok: true, result: "overlap" };
  });
  assert.equal(overlap.ok, false);
  assert.equal(overlap.busy, true);
  assert.equal(overlap.code, "reapply_busy");
  assert.match(overlap.error, /wait for it to finish/i);
  assert.equal(started, 1, "the overlapping task never started");

  const nested = await withReapplyLock({ reapplyLockBase: base }, async () => {
    started += 1;
    return { ok: true };
  });
  assert.equal(nested.code, "reapply_busy");
  assert.equal(started, 1);
  finish();
  assert.deepEqual(await first, { ok: true, result: "first" });
  assert.deepEqual(await withReapplyLock({ reapplyLockBase: base }, async () => { started += 1; return { ok: true, result: "next" }; }), { ok: true, result: "next" });
  assert.equal(started, 2);
  assert.deepEqual(fs.readdirSync(base), []);
});

test("a task exception still releases the real guard", async (t) => {
  const base = temporaryBase(t);
  const original = new Error("task failed without exposing a path");
  await assert.rejects(
    withReapplyLock({ reapplyLockBase: base }, async () => { throw original; }),
    (error) => error === original,
  );
  const after = await withReapplyLock({ reapplyLockBase: base }, async () => ({ ok: true }));
  assert.deepEqual(after, { ok: true });
});

test("a second Node process holding the guard makes reapplyInstalled return busy before work", async (t) => {
  const base = temporaryBase(t);
  const script = [
    "import { acquireMaintenanceLock } from " + JSON.stringify(lockModule) + ";",
    "const guard = acquireMaintenanceLock(process.env.REAPPLY_GUARD_TEST_BASE);",
    "process.stdout.write('READY\\n');",
    "process.stdin.once('data', () => { const warning = guard.release(); process.stdout.write(warning ? 'WARN\\n' : 'RELEASED\\n'); process.exit(warning ? 2 : 0); });",
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, REAPPLY_GUARD_TEST_BASE: base },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = "";
  let stderr = "";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("second process did not acquire its guard")), 10000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.includes("READY\n")) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => { if (!stdout.includes("READY\n")) { clearTimeout(timer); reject(new Error(`child exited ${code}: ${stderr}`)); } });
  });
  await ready;

  const blocked = await reapplyInstalled({
    reapplyLockBase: base,
    onReapplyLockWarning: () => { throw new Error("no release should be attempted"); },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.busy, true);
  assert.equal(blocked.code, "reapply_busy");
  child.stdin.write("release\n");
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  assert.equal(exitCode, 0, stderr);
  assert.match(stdout, /RELEASED/);
  assert.deepEqual(await withReapplyLock({ reapplyLockBase: base }, async () => ({ ok: true })), { ok: true });
});

test("acquisition failures are sanitized and never run the task", async (t) => {
  const base = temporaryBase(t);
  for (const code of ["LOCK_LOST", "LOCK_UNREADABLE", "EACCES"]) {
    let ran = 0;
    const error = Object.assign(new Error("private path C:\\secret and PID 123"), { code });
    const result = await withReapplyLock({
      reapplyLockBase: base,
      acquireReapplyLock: () => { throw error; },
    }, async () => { ran += 1; return { ok: true }; });
    assert.equal(result.ok, false);
    assert.equal(result.busy, false);
    assert.equal(result.code, "reapply_lock_failed");
    assert.doesNotMatch(result.error, /secret|PID|C:\\/);
    assert.equal(ran, 0);
  }
});

test("release uncertainty is attached without replacing the original result or exception", async (t) => {
  const base = temporaryBase(t);
  const leaked = Object.assign(new Error("private C:\\secret path"), { code: "E_RAW" });
  const warning = { stage: "lock-release", code: "LOCK_RELEASE_FAILED", cause: leaked };
  const acquireReapplyLock = () => ({ release: () => warning });
  const logs = [];
  const options = { reapplyLockBase: base, acquireReapplyLock, onReapplyLockWarning: (line) => logs.push(line) };

  const success = await withReapplyLock({ ...options, acquireReapplyLock }, async () => ({ ok: true, applied: 3 }));
  assert.deepEqual(success, { ok: true, applied: 3, lockWarning: { stage: "lock-release", code: "LOCK_RELEASE_FAILED" } });
  assert.equal(Object.isFrozen(success.lockWarning), true);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /secret|E_RAW/);

  const original = new Error("the actual apply failed first");
  await assert.rejects(
    withReapplyLock({ ...options, acquireReapplyLock }, async () => { throw original; }),
    (error) => error === original && error.lockWarning.code === "LOCK_RELEASE_FAILED" && error.lockWarning.stage === "lock-release",
  );
  assert.equal(logs.length, 2);
  assert.doesNotMatch(logs[1], /secret|E_RAW/);

  await assert.rejects(
    withReapplyLock({ ...options, acquireReapplyLock, onReapplyLockWarning: () => { throw new Error("logger failed"); } }, async () => { throw original; }),
    (error) => error === original,
  );
  for (const thrown of [null, undefined, "", 0, false]) {
    let caught = Symbol("not thrown");
    try {
      await withReapplyLock({ ...options, acquireReapplyLock }, async () => { throw thrown; });
    } catch (error) {
      caught = error;
    }
    assert.equal(caught, thrown, "even falsy thrown values remain failures and are never converted to warning results");
  }
  const odd = await withReapplyLock({
    reapplyLockBase: base,
    acquireReapplyLock: () => ({ release: () => ({ code: "lowercase /private/path" }) }),
    onReapplyLockWarning: () => {},
  }, async () => "unexpected primitive");
  assert.equal(odd.ok, false);
  assert.equal(odd.code, "reapply_lock_warning");
  assert.deepEqual(odd.lockWarning, { stage: "release", code: "LOCK_RELEASE_FAILED" });
});
