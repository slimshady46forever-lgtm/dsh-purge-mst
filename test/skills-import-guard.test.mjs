import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importFileTree, importFromPath } from "../lib/skills.js";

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

test("folder-tree import accepts portable dotted, Unicode and base64 names and canonicalizes a leading dot segment", async () => {
  const root = mkdtempSync(join(tmpdir(), "dshp-round20-tree-"));
  const home = join(root, "dsh-home");
  try {
    const body = "---\nname: round20-tree\ndescription: folder import with ordinary portable file names\n---\nROUND20_TREE_BODY\n";
    const packed = await importFileTree(home, [
      { path: "./SKILL.md", content: body },
      { path: "notes..v2.md", content: "double dots inside a file name" },
      { path: "./refs/guide.md", content: "canonical nested guide" },
      { path: "assets\\café 菜单.txt", content: "portable space and Unicode name" },
      { path: ".env.example", content: "leading dot without traversal" },
      { path: "assets/empty.bin", content: "" },
      { path: "assets/sample.bin", encoding: "base64", content: "AAEC/w==" },
    ], "ignored-fallback");
    assert.equal(packed.imported.length, 1);
    assert.equal(packed.imported[0].id, "round20-tree");
    const target = join(home, "skills", "round20-tree");
    assert.equal(readFileSync(join(target, "notes..v2.md"), "utf8"), "double dots inside a file name");
    assert.equal(readFileSync(join(target, "refs", "guide.md"), "utf8"), "canonical nested guide");
    assert.equal(readFileSync(join(target, "assets", "café 菜单.txt"), "utf8"), "portable space and Unicode name");
    assert.equal(readFileSync(join(target, ".env.example"), "utf8"), "leading dot without traversal");
    assert.equal(readFileSync(join(target, "assets", "empty.bin"), "utf8"), "");
    assert.deepEqual(readFileSync(join(target, "assets", "sample.bin")), Buffer.from([0, 1, 2, 255]));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("folder-tree import rejects non-portable and traversing names with one controlled error", async () => {
  const root = mkdtempSync(join(tmpdir(), "dshp-round20-invalid-"));
  const home = join(root, "dsh-home");
  const badNames = [
    "../escape.md", "refs/../../escape.md", "/rooted.md", "C:\\drive.md",
    "ads:stream.md", "refs/alternate:stream", "CON.md", "refs/aux.txt", "nul", "folder/LPT1.log",
    "a*b.md", "a<b.md", "a>b.md", 'a"b.md', "a|b.md", "a?b.md", "refs/a*b.md",
    "trailing.", "trailing ", "refs/trailing./name.md", "control\x01name.md", "refs//empty.md", "refs/./guide.md",
    ".", "././", "",
  ];
  try {
    for (const bad of badNames) {
      await assert.rejects(
        importFileTree(home, [{ path: bad, content: "not allowed" }]),
        (error) => error instanceof Error && error.message === "Invalid folder path" && !error.message.includes(root),
        `expected controlled rejection for ${JSON.stringify(bad)}`,
      );
    }
    const firstValid = "---\nname: round20-atomic-tree\ndescription: stays untouched when a later entry is invalid\n---\nROUND20_ORIGINAL_TREE\n";
    await assert.rejects(
      importFileTree(home, [
        { path: "SKILL.md", content: firstValid },
        { path: "a*b.md", content: "must fail before staging or installing" },
      ]),
      { message: "Invalid folder path" },
    );
    assert.equal(existsSync(join(home, "skills", "round20-atomic-tree")), false);
    assert.equal(existsSync(join(home, "skills")), false);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("folder-tree import rejects duplicate spellings and file-directory conflicts before staging", async () => {
  const root = mkdtempSync(join(tmpdir(), "dshp-round20-collisions-"));
  const home = join(root, "dsh-home");
  const valid = "---\nname: round20-tree\ndescription: collision fixture\n---\nROUND20_MUST_NOT_INSTALL\n";
  try {
    const installedFirst = await importFileTree(home, [
      { path: "SKILL.md", content: "---\nname: round20-collision-guard\ndescription: pre-installed sentinel\n---\nROUND20_KEEP_INSTALLED\n" },
    ]);
    assert.equal(installedFirst.imported[0].id, "round20-collision-guard");
    const installedSkill = join(home, "skills", "round20-collision-guard", "SKILL.md");
    const originalInstalled = readFileSync(installedSkill, "utf8");
    for (const entries of [
      [{ path: "SKILL.md", content: valid }, { path: "./SKILL.md", content: "second spelling" }],
      [{ path: "refs/guide.md", content: "one" }, { path: "refs\\guide.md", content: "two" }],
      [{ path: "./refs/guide.md", content: "one" }, { path: "refs/guide.md", content: "two" }],
      [{ path: "SKILL.md", content: valid }, { path: "SKILL.md/child.md", content: "file as parent" }],
      [{ path: "refs/child.md", content: "child first" }, { path: "refs", content: "parent later" }],
    ]) {
      await assert.rejects(importFileTree(home, entries), { message: "Invalid folder path" });
    }
    assert.equal(readFileSync(installedSkill, "utf8"), originalInstalled);
    assert.equal(existsSync(join(home, "skills", "round20-tree")), false);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("folder-tree import maps case-insensitive filesystem aliases to the fixed error without replacing an installed skill", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "dshp-round20-fs-alias-"));
  const home = join(root, "dsh-home");
  const existingId = "round20-existing";
  const installedSkill = join(home, "skills", existingId, "SKILL.md");
  const original = "---\nname: round20-existing\ndescription: existing installation sentinel\n---\nROUND20_EXISTING_BODY\n";
  try {
    const first = await importFileTree(home, [{ path: "SKILL.md", content: original }], existingId);
    assert.equal(first.imported[0].id, existingId);
    // The in-memory set is case-sensitive. These spellings reach the exclusive
    // writes only on a case-insensitive filesystem, where they must not overwrite.
    const probe = join(root, ".case-probe");
    writeFileSync(probe, "probe");
    if (!existsSync(join(root, ".CASE-PROBE"))) {
      t.skip("filesystem aliases differing only by letter case are distinct on this host");
      return;
    }
    for (const entries of [
      [{ path: "SKILL.md", content: "replacement by lower-case file alias" }, { path: "skill.md", content: "second file" }],
      [{ path: "refs", content: "a file" }, { path: "REFS/child.md", content: "child beneath alias" }],
    ]) {
      await assert.rejects(importFileTree(home, entries, existingId), (error) => (
        error instanceof Error && error.message === "Invalid folder path" && !error.message.includes(root)
      ));
    }
    assert.equal(readFileSync(installedSkill, "utf8"), original);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
