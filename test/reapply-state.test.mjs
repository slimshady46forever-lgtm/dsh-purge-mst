import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ensureInstalledRevSeed,
  markPatchesApplied,
  markSettleRestart,
  readAppliedStamp,
  shouldSkipSettleRestart,
} from "../lib/reapply.js";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const packageVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;

function useTempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-reapply-"));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const stateDir = path.join(home, "dsh-purge");
  return {
    home,
    stateDir,
    applied: path.join(stateDir, "applied.json"),
    rev: path.join(stateDir, "installed-rev"),
    guard: path.join(stateDir, "settle-restart.guard"),
  };
}

function assertNoTemps(stateDir) {
  assert.deepEqual(fs.readdirSync(stateDir).filter((name) => name.endsWith(".tmp")), []);
}

test("alignment stamps are written as complete private records", (t) => {
  const fixture = useTempHome(t);
  markPatchesApplied("0123456789abcdef");

  assert.equal(fs.readFileSync(fixture.rev, "utf8"), "0123456789abcdef\n");
  assert.deepEqual(readAppliedStamp(), { version: packageVersion, sha: "0123456789abcdef" });
  const raw = fs.readFileSync(fixture.applied, "utf8");
  assert.ok(raw.endsWith("\n"));
  assert.equal(JSON.parse(raw).version, packageVersion);
  assert.equal(JSON.parse(raw).sha, "0123456789abcdef");
  assert.ok(Number.isFinite(Date.parse(JSON.parse(raw).at)));
  assertNoTemps(fixture.stateDir);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(fixture.rev).mode & 0o777, 0o600);
    assert.equal(fs.statSync(fixture.applied).mode & 0o777, 0o600);
  }
});

test("a failed stamp publication leaves the previous complete record intact", (t) => {
  const fixture = useTempHome(t);
  markPatchesApplied("oldsha");
  const previousStamp = fs.readFileSync(fixture.applied, "utf8");
  const previousRev = fs.readFileSync(fixture.rev, "utf8");
  fs.unlinkSync(fixture.rev);
  const renameSync = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === fixture.applied) {
      const error = new Error("simulated stamp publication failure");
      error.code = "EIO";
      throw error;
    }
    return renameSync(from, to);
  };
  try {
    assert.throws(() => markPatchesApplied("newsha"), /simulated stamp publication failure/);
  } finally {
    fs.renameSync = renameSync;
  }

  assert.equal(fs.readFileSync(fixture.applied, "utf8"), previousStamp);
  assert.deepEqual(readAppliedStamp(), { version: packageVersion, sha: "oldsha" });
  // Each stamp is atomic; this pair is deliberately not presented as a
  // multi-file transaction. The first replacement completed before the fault.
  assert.equal(fs.readFileSync(fixture.rev, "utf8"), "newsha\n");
  assert.notEqual(fs.readFileSync(fixture.rev, "utf8"), previousRev);
  assertNoTemps(fixture.stateDir);
});

test("damaged or missing legacy state is replaced with a valid stamp and seed", (t) => {
  const fixture = useTempHome(t);
  fs.mkdirSync(fixture.stateDir, { recursive: true });
  fs.writeFileSync(fixture.applied, '{"version":', "utf8");
  fs.writeFileSync(fixture.rev, "apply:old-version\n", "utf8");
  assert.equal(readAppliedStamp(), null);

  markPatchesApplied("recoveredsha");
  assert.deepEqual(readAppliedStamp(), { version: packageVersion, sha: "recoveredsha" });
  assert.equal(ensureInstalledRevSeed(), "recoveredsha");
  assert.equal(fs.readFileSync(fixture.rev, "utf8"), "recoveredsha\n");

  fs.unlinkSync(fixture.rev);
  assert.equal(ensureInstalledRevSeed(), "recoveredsha");
  assert.equal(fs.readFileSync(fixture.rev, "utf8"), "recoveredsha\n");
  assertNoTemps(fixture.stateDir);
});

test("settle restart guard replaces atomically and becomes readable immediately", (t) => {
  const fixture = useTempHome(t);
  markSettleRestart();
  const first = JSON.parse(fs.readFileSync(fixture.guard, "utf8"));
  assert.equal(first.version, packageVersion);
  assert.ok(Number.isFinite(Date.parse(first.at)));
  assert.equal(shouldSkipSettleRestart(), true);

  markSettleRestart();
  const second = JSON.parse(fs.readFileSync(fixture.guard, "utf8"));
  assert.equal(second.version, packageVersion);
  assert.ok(Date.parse(second.at) >= Date.parse(first.at));
  assert.equal(shouldSkipSettleRestart(), true);
  assertNoTemps(fixture.stateDir);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(fixture.guard).mode & 0o777, 0o600);
  }
});
