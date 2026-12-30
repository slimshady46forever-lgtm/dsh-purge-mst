import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PROMPTS, RedteamStore, dispatch } from "../lib/redteam/store-core.js";
import { isPublicRedteamError } from "../lib/redteam/public-errors.js";

function freshEngagement(t) {
  const root = mkdtempSync(join(tmpdir(), "dsh-purge-prompts-"));
  const store = new RedteamStore(root);
  t.after(() => store.close());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { id } = store.openEngagement("Prompt state probe");
  return { store, id, dir: store.promptsDirOf(id) };
}

function promptFiles(dir) {
  return readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name), "utf8")]);
}

test("prompt writes reject inherited, collection and unknown roles without touching the profile", (t) => {
  const { store, id, dir } = freshEngagement(t);
  const before = promptFiles(dir);
  const invalidRoles = [
    "toString", "constructor", "__proto__", "hasOwnProperty", "valueOf", "__defineGetter__",
    ["toString"], ["plan"], "", "not-a-role", 7, {}, Symbol("plan"),
  ];
  for (const role of invalidRoles) {
    assert.throws(() => store.savePrompt(id, role, "must-not-write"),
      (error) => isPublicRedteamError(error) && error.message === "unknown role", String(role));
    assert.deepEqual(dispatch(store, { op: "savePrompt", engagement: id, role, content: "must-not-write" }),
      { ok: false, error: "unknown role" });
  }
  for (const role of invalidRoles) {
    assert.throws(() => store.resetPrompts(id, role),
      (error) => isPublicRedteamError(error) && error.message === "unknown role", String(role));
    assert.deepEqual(dispatch(store, { op: "resetPrompts", engagement: id, role }),
      { ok: false, error: "unknown role" });
  }
  assert.deepEqual(promptFiles(dir), before);
  for (const content of [{ text: "object" }, ["array"], 7, true]) {
    assert.throws(() => store.savePrompt(id, "recon", content),
      (error) => isPublicRedteamError(error) && error.message === "prompt content must be a string");
    assert.deepEqual(dispatch(store, { op: "savePrompt", engagement: id, role: "recon", content }),
      { ok: false, error: "prompt content must be a string" });
  }
  assert.deepEqual(promptFiles(dir), before);
});

test("all built-in prompt roles still save and reset with own manifest entries only", (t) => {
  const { store, id, dir } = freshEngagement(t);
  const baseline = store.readPromptManifest(id);
  assert.deepEqual(Object.keys(baseline).sort(), ["assess", "exploit", "internal", "plan", "recon", "vuln-scan"]);
  assert.deepEqual(Object.keys(DEFAULT_PROMPTS).sort(), Object.keys(baseline).sort());
  const custom = "Custom recon guidance with Unicode \u653b\u51fb.";
  const saved = dispatch(store, { op: "savePrompt", engagement: id, role: "recon", content: custom });
  assert.deepEqual(saved, { ok: true, role: "recon", bytes: Buffer.byteLength(custom) });
  assert.equal(readFileSync(join(dir, "recon.md"), "utf8"), custom);
  assert.equal(Object.hasOwn(store.readPromptManifest(id), "recon"), false);
  assert.equal(store.listPrompts(id).find((entry) => entry.role === "recon").content, custom);

  assert.deepEqual(dispatch(store, { op: "savePrompt", engagement: id, role: "recon", content: DEFAULT_PROMPTS.recon }),
    { ok: true, role: "recon", bytes: Buffer.byteLength(DEFAULT_PROMPTS.recon) });
  assert.deepEqual(store.readPromptManifest(id), baseline);
  assert.deepEqual(dispatch(store, { op: "resetPrompts", engagement: id, role: "plan" }), { ok: true, reset: ["plan"] });
  assert.equal(readFileSync(join(dir, "plan.md"), "utf8"), DEFAULT_PROMPTS.plan);
  assert.deepEqual(store.readPromptManifest(id), baseline);

  store.savePrompt(id, "internal", "Custom internal");
  assert.deepEqual(store.resetPrompts(id, null).reset, ["plan", "recon", "assess", "vuln-scan", "exploit", "internal"]);
  assert.deepEqual(store.readPromptManifest(id), baseline);
  store.savePrompt(id, "internal", "Custom internal");
  const all = dispatch(store, { op: "resetPrompts", engagement: id });
  assert.equal(all.ok, true);
  assert.deepEqual(all.reset, ["plan", "recon", "assess", "vuln-scan", "exploit", "internal"]);
  assert.equal(readFileSync(join(dir, "internal.md"), "utf8"), DEFAULT_PROMPTS.internal);
  assert.deepEqual(store.readPromptManifest(id), baseline);
  for (const empty of [undefined, null]) {
    assert.deepEqual(dispatch(store, { op: "savePrompt", engagement: id, role: "recon", content: empty }),
      { ok: true, role: "recon", bytes: 0 });
    assert.equal(readFileSync(join(dir, "recon.md"), "utf8"), "");
    assert.equal(Object.hasOwn(store.readPromptManifest(id), "recon"), false);
  }
  store.resetPrompts(id, "recon");
  assert.deepEqual(promptFiles(dir).map(([name]) => name), [
    ".defaults.json", "assess.md", "exploit.md", "internal.md", "plan.md", "recon.md", "vuln-scan.md",
  ]);
});

test("malformed or foreign-key prompt manifests recover to canonical built-in fingerprints", (t) => {
  const { store, id } = freshEngagement(t);
  const baseline = store.readPromptManifest(id);
  const manifestPath = store.promptManifestPathOf(id);
  writeFileSync(manifestPath, JSON.stringify({ recon: baseline.recon, assess: "AAAAAAAAAAAA" }), "utf8");
  assert.deepEqual(store.readPromptManifest(id), { recon: baseline.recon });
  const fixtures = [
    "[]", "null", "123", "{bad",
    '{"__proto__":{"polluted":true},"constructor":"aaaaaaaaaaaa","plan":123,"recon":"not-a-hash"}',
    '{"assess":"aaaaaaaaaaaa","toString":"bbbbbbbbbbbb","unknown":"cccccccccccc"}',
  ];
  for (const fixture of fixtures) {
    writeFileSync(manifestPath, fixture, "utf8");
    const normalized = store.readPromptManifest(id);
    assert.equal(Array.isArray(normalized), false, fixture);
    assert.equal(Object.getPrototypeOf(normalized), Object.prototype, fixture);
    assert.equal(store.refreshDefaultPrompts(id).changed, 0, fixture);
    const stored = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.equal(Array.isArray(stored), false, fixture);
    assert.deepEqual(Object.keys(stored).sort(), ["assess", "exploit", "internal", "plan", "recon", "vuln-scan"], fixture);
    assert.deepEqual(stored, baseline, fixture);
    assert.equal(Object.hasOwn(stored, "__proto__"), false, fixture);
    assert.equal(Object.hasOwn(stored, "constructor"), false, fixture);
    assert.equal(({}).polluted, undefined, fixture);
  }
  // The writer applies the same allow-list to a malformed in-memory object.
  const foreign = JSON.parse('{"recon":"aaaaaaaaaaaa","__proto__":{"polluted":true},"exploit":false}');
  store.writePromptManifest(id, foreign);
  assert.deepEqual(JSON.parse(readFileSync(manifestPath, "utf8")), { recon: "aaaaaaaaaaaa" });
  assert.equal(({}).polluted, undefined);
  assert.deepEqual(store.refreshDefaultPrompts(id), { changed: 0, kept: [], created: 0 });
  assert.deepEqual(store.readPromptManifest(id), baseline);
});

test("a malformed manifest entry never overwrites a customized prompt during refresh", (t) => {
  const { store, id } = freshEngagement(t);
  const baseline = store.readPromptManifest(id);
  const manifestPath = store.promptManifestPathOf(id);
  const promptPath = join(store.promptsDirOf(id), "recon.md");
  const custom = "Keep this user-authored recon prompt.\n";
  writeFileSync(promptPath, custom, "utf8");
  writeFileSync(manifestPath, JSON.stringify({ recon: "not-a-hash", constructor: baseline.recon }), "utf8");
  assert.deepEqual(store.readPromptManifest(id), {});
  assert.deepEqual(store.refreshDefaultPrompts(id), { changed: 0, kept: ["recon"], created: 0 });
  assert.equal(readFileSync(promptPath, "utf8"), custom);
  assert.equal(store.listPrompts(id).find((entry) => entry.role === "recon").content, custom);
  const stored = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(Object.hasOwn(stored, "recon"), false);
  assert.equal(Object.hasOwn(stored, "constructor"), false);
  assert.equal(stored.plan, baseline.plan);
});
