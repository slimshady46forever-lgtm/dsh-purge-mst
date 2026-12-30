import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resetToOriginal,
  ruleMetaPath,
  rulePath,
  rulesDir,
  stateFile,
  targetPath,
} from "../lib/rules.js";

const RULE_ID = "reset-regression";
const RULE_BODY = "Generated instruction content for the reset regression.\n";
const ORIGINAL = "Original operator-managed instruction content.\n";
const BACKUP_SUFFIX = ".dsh-purge-rule.bak";

function seed(t, options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-rules-reset-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(rulesDir(home), { recursive: true });
  fs.writeFileSync(rulePath(home, RULE_ID), RULE_BODY, "utf8");
  const target = options.target || "AGENTS.md";
  fs.writeFileSync(ruleMetaPath(home, RULE_ID), JSON.stringify({ name: "Reset regression", target }), "utf8");
  fs.writeFileSync(stateFile(home), JSON.stringify({ active: RULE_ID }), "utf8");
  const targetFile = targetPath(home, target);
  fs.writeFileSync(targetFile, options.targetBody ?? RULE_BODY, "utf8");
  return { home, target, targetFile, backup: `${targetFile}${BACKUP_SUFFIX}` };
}

function externalDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-rules-external-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("resetToOriginal restores every valid regular backup and clears active state", async (t) => {
  const { home, targetFile, backup } = seed(t);
  fs.writeFileSync(backup, ORIGINAL, "utf8");
  const claude = targetPath(home, "CLAUDE.md");
  const claudeBackup = `${claude}${BACKUP_SUFFIX}`;
  fs.writeFileSync(claude, "Generated Claude content.\n", "utf8");
  fs.writeFileSync(claudeBackup, "Original Claude content.\n", "utf8");

  assert.deepEqual(await resetToOriginal(home), {
    removed: [],
    skipped: [],
    restored: [targetFile, claude],
  });
  assert.equal(fs.readFileSync(targetFile, "utf8"), ORIGINAL);
  assert.equal(fs.readFileSync(claude, "utf8"), "Original Claude content.\n");
  assert.equal(fs.existsSync(backup), false);
  assert.equal(fs.existsSync(claudeBackup), false);
  assert.equal(fs.existsSync(stateFile(home)), false);
  assert.equal(fs.readFileSync(rulePath(home, RULE_ID), "utf8"), RULE_BODY);
});

test("resetToOriginal removes only an unchanged active rule and retains a modified target", async (t) => {
  const unchanged = seed(t);
  assert.deepEqual(await resetToOriginal(unchanged.home), {
    removed: [unchanged.targetFile],
    skipped: [],
    restored: [],
  });
  assert.equal(fs.existsSync(unchanged.targetFile), false);
  assert.equal(fs.existsSync(stateFile(unchanged.home)), false);
  assert.equal(fs.readFileSync(rulePath(unchanged.home, RULE_ID), "utf8"), RULE_BODY);

  const modified = seed(t, { targetBody: "Operator edited this target after activation.\n" });
  assert.deepEqual(await resetToOriginal(modified.home), {
    removed: [],
    skipped: [modified.targetFile],
    restored: [],
  });
  assert.equal(fs.readFileSync(modified.targetFile, "utf8"), "Operator edited this target after activation.\n");
  assert.equal(fs.existsSync(stateFile(modified.home)), false);
});

test("resetToOriginal refuses a directory backup without deleting the active rule", async (t) => {
  const { home, targetFile, backup } = seed(t);
  fs.mkdirSync(backup);
  fs.writeFileSync(path.join(backup, "retained.txt"), "keep this backup directory\n", "utf8");
  const stateBefore = fs.readFileSync(stateFile(home), "utf8");

  await assert.rejects(resetToOriginal(home), /backup is not a regular file/i);
  assert.equal(fs.readFileSync(targetFile, "utf8"), RULE_BODY);
  assert.equal(fs.readFileSync(stateFile(home), "utf8"), stateBefore);
  assert.equal(fs.lstatSync(backup).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(backup, "retained.txt"), "utf8"), "keep this backup directory\n");
  assert.equal(fs.readFileSync(rulePath(home, RULE_ID), "utf8"), RULE_BODY);
});

test("resetToOriginal validates all backups before restoring any valid target", async (t) => {
  const { home, targetFile, backup } = seed(t);
  fs.writeFileSync(backup, ORIGINAL, "utf8");
  const claude = targetPath(home, "CLAUDE.md");
  const claudeBackup = `${claude}${BACKUP_SUFFIX}`;
  fs.writeFileSync(claude, "Generated Claude content.\n", "utf8");
  fs.mkdirSync(claudeBackup);
  const stateBefore = fs.readFileSync(stateFile(home), "utf8");

  await assert.rejects(resetToOriginal(home), (error) => {
    assert.match(error.message, /backup is not a regular file/i);
    assert.ok(error.message.includes(claudeBackup));
    return true;
  });
  assert.equal(fs.readFileSync(targetFile, "utf8"), RULE_BODY);
  assert.equal(fs.readFileSync(backup, "utf8"), ORIGINAL);
  assert.equal(fs.readFileSync(claude, "utf8"), "Generated Claude content.\n");
  assert.equal(fs.lstatSync(claudeBackup).isDirectory(), true);
  assert.equal(fs.readFileSync(stateFile(home), "utf8"), stateBefore);
});

test("resetToOriginal refuses symlinked backups without following them", async (t) => {
  const external = externalDirectory(t);
  const privateFile = path.join(external, "private.txt");
  fs.writeFileSync(privateFile, "External content that must not replace the target.\n", "utf8");

  const live = seed(t);
  try {
    fs.symlinkSync(privateFile, live.backup, "file");
  } catch (error) {
    if (["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) {
      t.diagnostic(`file symlinks unavailable: ${error.code}`);
      return;
    }
    throw error;
  }
  const liveState = fs.readFileSync(stateFile(live.home), "utf8");
  await assert.rejects(resetToOriginal(live.home), /backup is not a regular file/i);
  assert.equal(fs.readFileSync(live.targetFile, "utf8"), RULE_BODY);
  assert.equal(fs.readFileSync(stateFile(live.home), "utf8"), liveState);
  assert.equal(fs.lstatSync(live.backup).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(privateFile, "utf8"), "External content that must not replace the target.\n");

  fs.unlinkSync(live.backup);
  const missingTarget = path.join(external, "must-not-be-created.txt");
  fs.symlinkSync(missingTarget, live.backup, "file");
  await assert.rejects(resetToOriginal(live.home), /backup is not a regular file/i);
  assert.equal(fs.readFileSync(live.targetFile, "utf8"), RULE_BODY);
  assert.equal(fs.readFileSync(stateFile(live.home), "utf8"), liveState);
  assert.equal(fs.lstatSync(live.backup).isSymbolicLink(), true);
  assert.equal(fs.existsSync(missingTarget), false);
});

test("resetToOriginal reports a copy failure and leaves target, backup, and state intact", async (t) => {
  const { home, targetFile, backup } = seed(t);
  fs.writeFileSync(backup, ORIGINAL, "utf8");
  fs.unlinkSync(targetFile);
  fs.mkdirSync(targetFile);
  fs.writeFileSync(path.join(targetFile, "blocking.txt"), "target path is a directory\n", "utf8");
  const stateBefore = fs.readFileSync(stateFile(home), "utf8");

  await assert.rejects(resetToOriginal(home), (error) => {
    assert.match(error.message, /Could not restore original instructions from backup/i);
    assert.ok(error.cause instanceof Error);
    return true;
  });
  assert.equal(fs.lstatSync(targetFile).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(targetFile, "blocking.txt"), "utf8"), "target path is a directory\n");
  assert.equal(fs.readFileSync(backup, "utf8"), ORIGINAL);
  assert.equal(fs.readFileSync(stateFile(home), "utf8"), stateBefore);
});
