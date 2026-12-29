import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importFromPath } from "../lib/skills.js";

test("direct skill import resolves a directory alias when checking overlap and preserves its target", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "dshp-round19-import-"));
  const home = join(root, "dsh-home");
  const skills = join(home, "skills");
  const existingId = "round19-guarded";
  const target = join(skills, existingId);
  const alias = join(root, "official-skills-alias");
  const original = "---\nname: round19-guarded\ndescription: existing installed skill\n---\nROUND19_ORIGINAL_BODY\n";
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "SKILL.md"), original);
  try {
    symlinkSync(target, alias, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    if (!["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) throw error;
    t.skip("directory symlinks or junctions are unavailable on this host");
    return;
  }
  try {
    await assert.rejects(
      importFromPath(home, alias),
      /Cannot import from \$DSH_HOME\/skills itself/,
    );
    assert.equal(readFileSync(join(target, "SKILL.md"), "utf8"), original);
    assert.equal(existsSync(join(skills, "official-skills-alias")), false);

    const external = join(root, "separate-source");
    mkdirSync(external);
    writeFileSync(join(external, "SKILL.md"), "---\nname: round19-import-control\ndescription: ordinary external directory\n---\nROUND19_CONTROL_BODY\n");
    const installed = await importFromPath(home, external);
    assert.equal(installed.imported.length, 1);
    assert.match(readFileSync(join(skills, "round19-import-control", "SKILL.md"), "utf8"), /ROUND19_CONTROL_BODY/);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
