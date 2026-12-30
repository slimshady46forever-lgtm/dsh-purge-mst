import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundledSkillSummaries,
  checkSkill,
  officialSkillSummaries,
  readSkillFromRoot,
} from "../lib/redteam/skill-availability.js";

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

function withDshHome(t, home, run) {
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
}

test("same-name skill lookup rejects traversal and non-string names without reading a sibling file", (t) => {
  const base = tempDir(t, "dshp-round30-lookup-");
  const root = join(base, "root");
  const other = join(base, "other");
  mkdirSync(root);
  mkdirSync(other);
  const marker = `ROUND30_LOOKUP_SECRET_${process.pid}_${Date.now()}`;
  const secret = join(base, "secret.md");
  writeFileSync(secret, `# Sibling body\n\n${marker}\n`);
  const localFile = join(root, "local.md");
  const localContent = "# Local skill\n\n<YOUR_VPS_IP>\n";
  writeFileSync(localFile, localContent);

  const forbidden = [
    "../secret", "..\\secret", "../secret.md", "..\\secret.md", ".", "..", "", "\u0000",
    "sub/secret", "sub\\secret", "C:secret", "secret:stream", secret.slice(0, -3),
    null, undefined, 7, true, {}, ["secret"], Symbol("secret"),
  ];
  for (const name of forbidden) {
    assert.equal(readSkillFromRoot(other, name), null, `unexpected lookup for ${String(name)}`);
  }

  const verdict = checkSkill(
    { name: "../secret", content: localContent, path: localFile, root },
    { sameNameIn: [other] },
  );
  assert.equal(verdict.status, "available");
  assert.equal(verdict.shadowed_by, undefined);
  assert.equal(verdict.shadowed_path, undefined);
  assert.equal(verdict.issues.some((issue) => issue.kind === "shadowed"), false);
  assert.equal(JSON.stringify(verdict).includes(marker), false);
  assert.equal(JSON.stringify(verdict).includes(other), false);
});

test("regular skill candidates retain their filename and root-level lookup precedence", (t) => {
  const base = tempDir(t, "dshp-round30-valid-");
  const root = join(base, "root");
  mkdirSync(join(root, "folder"), { recursive: true });
  writeFileSync(join(root, "alpha.md"), "# Alpha\n\nOrdinary file body.\n");
  writeFileSync(join(root, "folder", "SKILL.md"), "# Folder\n\nNested skill body.\n");
  assert.deepEqual(readSkillFromRoot(root, "alpha"), {
    path: join(root, "alpha.md"),
    content: "# Alpha\n\nOrdinary file body.\n",
  });
  assert.deepEqual(readSkillFromRoot(root, "folder"), {
    path: join(root, "folder", "SKILL.md"),
    content: "# Folder\n\nNested skill body.\n",
  });

  const selfRoot = join(base, "self");
  mkdirSync(selfRoot);
  writeFileSync(join(selfRoot, "SKILL.md"), "# Root skill\n\nRoot-level fallback.\n");
  assert.equal(readSkillFromRoot(selfRoot, "alias").content, "# Root skill\n\nRoot-level fallback.\n");
  assert.equal(readSkillFromRoot(root, "missing"), null);
});

test("bundled and official summaries skip linked bodies but keep regular skills", (t) => {
  const home = tempDir(t, "dshp-round30-home-");
  const outside = tempDir(t, "dshp-round30-outside-");
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const marker = `ROUND30_SUMMARY_SECRET_${tag}`;
  const privateFile = join(outside, "private.md");
  writeFileSync(privateFile, `# Private\n\n${marker}\n`);
  const redteamDir = join(home, "redteam", "skills");
  const bundledRegular = `regular-round30-${tag}`;
  const bundledLinked = `linked-round30-${tag}`;
  mkdirSync(redteamDir, { recursive: true });
  writeFileSync(join(redteamDir, `${bundledRegular}.md`), `# Regular bundled ${tag}\n\nOrdinary body.\n`);
  const officialRegular = `regular-official-round30-${tag}`;
  const officialLinked = `linked-official-round30-${tag}`;
  mkdirSync(join(home, "skills", officialRegular), { recursive: true });
  writeFileSync(join(home, "skills", officialRegular, "SKILL.md"), `# Regular official ${tag}\n\nOrdinary body.\n`);
  mkdirSync(join(home, "skills", officialLinked));

  const linked = [];
  for (const link of [join(redteamDir, `${bundledLinked}.md`), join(home, "skills", officialLinked, "SKILL.md")]) {
    try {
      symlinkSync(privateFile, link, "file");
      linked.push(link);
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) throw error;
    }
  }
  if (linked.length !== 2) t.diagnostic("file symlinks are unavailable on this host; linked summary exclusion was not exercised");

  withDshHome(t, home, () => {
    const bundled = bundledSkillSummaries();
    const regularBundled = bundled.find((skill) => skill.name === bundledRegular);
    assert.ok(regularBundled);
    assert.equal(regularBundled.content, `# Regular bundled ${tag}\n\nOrdinary body.\n`);
    assert.equal(regularBundled.library, "redteam");
    assert.equal(regularBundled.resourceBase.path, redteamDir);
    if (linked.length === 2) assert.equal(bundled.some((skill) => skill.name === bundledLinked), false);
    assert.equal(bundled.some((skill) => skill.content.includes(marker)), false);
    assert.equal(bundled.some((skill) => skill.path === privateFile), false);

    const official = officialSkillSummaries();
    const regularOfficial = official.find((skill) => skill.name === officialRegular);
    assert.ok(regularOfficial);
    assert.equal(regularOfficial.content, `# Regular official ${tag}\n\nOrdinary body.\n`);
    assert.equal(regularOfficial.library, "official");
    assert.match(regularOfficial.description, new RegExp("Regular official"));
    if (linked.length === 2) assert.equal(official.some((skill) => skill.name === officialLinked), false);
    assert.equal(official.some((skill) => skill.content.includes(marker)), false);
    assert.equal(official.some((skill) => skill.path === privateFile), false);
  });
});

test("a configured directory alias works for regular skills but its linked descendants are refused", (t) => {
  const base = tempDir(t, "dshp-round30-alias-");
  const realRoot = join(base, "real");
  const aliasRoot = join(base, "alias");
  const outside = join(base, "outside");
  const marker = `ROUND30_ALIAS_SECRET_${process.pid}_${Date.now()}`;
  mkdirSync(join(realRoot, "nested"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(realRoot, "alpha.md"), "# Alpha through the configured alias\n");
  writeFileSync(join(realRoot, "nested", "SKILL.md"), "# Nested through the configured alias\n");
  writeFileSync(join(outside, "SKILL.md"), `# Outside\n\n${marker}\n`);

  const kind = process.platform === "win32" ? "junction" : "dir";
  try {
    symlinkSync(realRoot, aliasRoot, kind);
    symlinkSync(outside, join(realRoot, "escape"), kind);
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) throw error;
    t.diagnostic("directory aliases are unavailable on this host; configured-root alias coverage was not exercised");
    return;
  }

  assert.deepEqual(readSkillFromRoot(aliasRoot, "alpha"), {
    path: join(aliasRoot, "alpha.md"),
    content: "# Alpha through the configured alias\n",
  });
  assert.deepEqual(readSkillFromRoot(aliasRoot, "nested"), {
    path: join(aliasRoot, "nested", "SKILL.md"),
    content: "# Nested through the configured alias\n",
  });
  assert.equal(readSkillFromRoot(aliasRoot, "escape"), null);
  assert.equal(readSkillFromRoot(aliasRoot, "../outside/secret"), null);
});
