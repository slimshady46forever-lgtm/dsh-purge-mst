import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { root, read } from "./helpers.mjs";

const pkg = JSON.parse(read("package.json"));

test("manifest keeps private-publication and compatibility identity", () => {
  assert.equal(pkg.name, "dsh-purge-community");
  assert.equal(pkg.version, "1.7.33-dsh021-en.5");
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.repository.url, "git+https://github.com/slimshady46forever-lgtm/dsh-purge-mst.git");
  assert.equal(pkg.homepage, "https://github.com/slimshady46forever-lgtm/dsh-purge-mst#readme");
  assert.equal(pkg.author.name, "kingcharleslzy-ai");
  assert.ok(pkg.contributors.length >= 7);
  assert.equal(pkg.engines.node, ">=18");
});

test("every declared runtime export resolves to a regular file", () => {
  const targets = [];
  function walk(value) {
    if (typeof value === "string") targets.push(value);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  }
  Object.values(pkg.exports).forEach(walk);
  assert.ok(targets.length >= 11);
  for (const target of targets) {
    const absolute = path.resolve(root, target);
    assert.ok(absolute.startsWith(root + path.sep), `Export escapes root: ${target}`);
    assert.equal(statSync(absolute).isFile(), true, `Missing export target: ${target}`);
  }
});

test("the packaged upstream rules and attribution are archived, not discarded", () => {
  for (const relative of [
    "docs/reference/upstream-packaged-AGENTS.md",
    "docs/reference/upstream-packaged-README.en.md",
    "docs/reference/upstream-packaged-README.zh-CN.md",
    "docs/reference/upstream-packaged-NOTICE.md",
    "docs/reference/upstream-package.json",
  ]) assert.equal(existsSync(path.join(root, relative)), true, relative);
  assert.match(read("LICENSE"), /MIT License/);
  assert.match(read("NOTICE.md"), /kingcharleslzy-ai/);
  assert.match(read("NOTICE.md"), /not affiliated/i);
});

test("curated entry points state preview status and do not advertise a public release", () => {
  const readme = read("README.md");
  assert.match(readme, /Private preview/);
  assert.match(readme, /not affiliated with or endorsed/i);
  assert.match(readme, /npm run check/);
  assert.match(readme, /docs\/SECURITY_MODEL\.md/);
  assert.match(read("SECURITY.md"), /Report a vulnerability privately/);
  assert.match(read("docs/RELEASE.md"), /private/i);
});

test("package file allowlist carries runtime and attribution but not environment files", () => {
  for (const entry of ["lib", "bin", "scripts", "client.js", "cordis.patch.yml", "README.md", "LICENSE", "NOTICE.md"]) {
    assert.ok(pkg.files.includes(entry), entry);
  }
  for (const forbidden of [".env", ".npmrc", "node_modules", ".git"]) assert.ok(!pkg.files.includes(forbidden), forbidden);
});
