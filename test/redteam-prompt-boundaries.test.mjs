import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PROMPTS, RedteamStore, dispatch } from "../lib/redteam/store-core.js";
import { isPublicRedteamError } from "../lib/redteam/public-errors.js";

const REFUSAL = "Prompt files must be regular files without linked path components.";
const LINK_UNAVAILABLE = new Set(["EPERM", "EACCES", "ENOTSUP", "EINVAL"]);

function freshEngagement(t) {
  const root = mkdtempSync(join(tmpdir(), "dsh-purge-prompt-boundary-"));
  const outside = mkdtempSync(join(tmpdir(), "dsh-purge-prompt-outside-"));
  const store = new RedteamStore(root);
  t.after(() => store.close());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const { id } = store.openEngagement("Prompt boundary probe");
  return { store, id, dir: store.promptsDirOf(id), outside };
}

function tryFileLink(t, target, link) {
  try {
    symlinkSync(target, link, "file");
    return true;
  } catch (error) {
    if (!LINK_UNAVAILABLE.has(error?.code)) throw error;
    t.diagnostic(`file symlinks unavailable (${error.code}); link-specific assertions skipped`);
    return false;
  }
}

function refused(action) {
  let error;
  try {
    action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, "operation must reject instead of returning or succeeding");
  assert.equal(isPublicRedteamError(error), true, String(error));
  assert.equal(error.message, REFUSAL);
  return error;
}

function regularSnapshot(dir, omitted = []) {
  return readdirSync(dir).filter((name) => !omitted.includes(name)).sort().map((name) => {
    const path = join(dir, name);
    const info = lstatSync(path);
    return [name, info.isFile() ? readFileSync(path, "utf8") : info.isDirectory() ? "directory" : "other"];
  });
}

test("a linked role prompt refuses read, overwrite, reset and refresh without touching its external target", (t) => {
  const { store, id, dir, outside } = freshEngagement(t);
  const customPlan = "KEEP_CUSTOM_PLAN_DURING_REFUSAL";
  store.savePrompt(id, "plan", customPlan);
  const external = join(outside, "recon-target.txt");
  const original = "OUTSIDE_PROMPT_MARKER_MUST_NOT_BE_READ_OR_REPLACED";
  writeFileSync(external, original, "utf8");
  const reconPath = join(dir, "recon.md");
  rmSync(reconPath);
  if (!tryFileLink(t, external, reconPath)) return;
  assert.equal(lstatSync(reconPath).isSymbolicLink(), true);
  const snapshot = regularSnapshot(dir, ["recon.md"]);
  const refusedError = refused(() => store.listPrompts(id));
  assert.equal(refusedError.stack.includes(outside), false);
  assert.equal(refusedError.message.includes("OUTSIDE_PROMPT_MARKER"), false);
  assert.deepEqual(dispatch(store, { op: "prompts", engagement: id }), { ok: false, error: REFUSAL });
  refused(() => store.refreshDefaultPrompts(id));
  refused(() => store.refreshDefaultPrompts(id, { force: true }));
  refused(() => store.savePrompt(id, "recon", "OVERWRITE_THROUGH_LINK"));
  assert.deepEqual(
    dispatch(store, { op: "savePrompt", engagement: id, role: "recon", content: "OVERWRITE_THROUGH_LINK" }),
    { ok: false, error: REFUSAL },
  );
  refused(() => store.resetPrompts(id, "recon"));
  assert.deepEqual(dispatch(store, { op: "resetPrompts", engagement: id, role: "recon" }), { ok: false, error: REFUSAL });
  refused(() => store.resetPrompts(id, null));
  assert.deepEqual(dispatch(store, { op: "resetPrompts", engagement: id }), { ok: false, error: REFUSAL });
  assert.equal(readFileSync(external, "utf8"), original);
  assert.deepEqual(regularSnapshot(dir, ["recon.md"]), snapshot);
  assert.equal(readFileSync(join(dir, "plan.md"), "utf8"), customPlan);
  assert.equal(readdirSync(dir).some((name) => name.includes(".bak-")), false);
});

test("a dangling role prompt link cannot create an external file through reads, refresh or saves", (t) => {
  const { store, id, dir, outside } = freshEngagement(t);
  const absentTarget = join(outside, "must-not-be-created.md");
  const planPath = join(dir, "plan.md");
  rmSync(planPath);
  if (!tryFileLink(t, absentTarget, planPath)) return;
  assert.equal(existsSync(absentTarget), false);
  const snapshot = regularSnapshot(dir, ["plan.md"]);
  refused(() => store.listPrompts(id));
  assert.deepEqual(dispatch(store, { op: "prompts", engagement: id }), { ok: false, error: REFUSAL });
  refused(() => store.refreshDefaultPrompts(id));
  refused(() => store.refreshDefaultPrompts(id, { force: true }));
  refused(() => store.savePrompt(id, "plan", "CREATE_THROUGH_DANGLING_LINK"));
  assert.deepEqual(
    dispatch(store, { op: "savePrompt", engagement: id, role: "plan", content: "CREATE_THROUGH_DANGLING_LINK" }),
    { ok: false, error: REFUSAL },
  );
  refused(() => store.resetPrompts(id, "plan"));
  refused(() => store.resetPrompts(id, null));
  assert.equal(existsSync(absentTarget), false);
  assert.deepEqual(regularSnapshot(dir, ["plan.md"]), snapshot);
  assert.equal(readdirSync(dir).some((name) => name.includes(".bak-")), false);
});

test("a linked prompt manifest is neither parsed nor replaced, including when its target is missing", (t) => {
  const { store, id, dir, outside } = freshEngagement(t);
  const manifestPath = join(dir, ".defaults.json");
  const external = join(outside, "external-manifest.json");
  const original = "OUTSIDE_MANIFEST_BYTES_NOT_JSON";
  writeFileSync(external, original, "utf8");
  rmSync(manifestPath);
  if (!tryFileLink(t, external, manifestPath)) return;
  const snapshot = regularSnapshot(dir, [".defaults.json"]);
  const reconBefore = readFileSync(join(dir, "recon.md"), "utf8");
  refused(() => store.readPromptManifest(id));
  refused(() => store.listPrompts(id));
  assert.deepEqual(dispatch(store, { op: "prompts", engagement: id }), { ok: false, error: REFUSAL });
  refused(() => store.refreshDefaultPrompts(id));
  refused(() => store.refreshDefaultPrompts(id, { force: true }));
  refused(() => store.savePrompt(id, "recon", "CHANGED_THROUGH_LINKED_MANIFEST"));
  assert.deepEqual(
    dispatch(store, { op: "savePrompt", engagement: id, role: "recon", content: "CHANGED_THROUGH_LINKED_MANIFEST" }),
    { ok: false, error: REFUSAL },
  );
  refused(() => store.resetPrompts(id, "recon"));
  refused(() => store.resetPrompts(id, null));
  refused(() => store.writePromptManifest(id, {}));
  assert.equal(readFileSync(external, "utf8"), original);
  assert.deepEqual(regularSnapshot(dir, [".defaults.json"]), snapshot);
  assert.equal(readFileSync(join(dir, "recon.md"), "utf8"), reconBefore);

  const absentTarget = join(outside, "must-not-be-created.json");
  rmSync(manifestPath);
  symlinkSync(absentTarget, manifestPath, "file");
  refused(() => store.writePromptManifest(id, {}));
  refused(() => store.savePrompt(id, "recon", "NO_CREATE_THROUGH_DANGLING_MANIFEST"));
  refused(() => store.refreshDefaultPrompts(id));
  refused(() => store.listPrompts(id));
  assert.equal(existsSync(absentTarget), false);
  assert.equal(readFileSync(join(dir, "recon.md"), "utf8"), reconBefore);
  assert.deepEqual(regularSnapshot(dir, [".defaults.json"]), snapshot);
});

test("directories at prompt children fail closed without partially resetting healthy roles", (t) => {
  const first = freshEngagement(t);
  const { store, id, dir } = first;
  const customPlan = "KEEP_CUSTOM_PLAN_ON_DIRECTORY_FAILURE";
  store.savePrompt(id, "plan", customPlan);
  const reconPath = join(dir, "recon.md");
  rmSync(reconPath);
  mkdirSync(reconPath);
  const roleSnapshot = regularSnapshot(dir, ["recon.md"]);
  refused(() => store.listPrompts(id));
  assert.deepEqual(dispatch(store, { op: "prompts", engagement: id }), { ok: false, error: REFUSAL });
  refused(() => store.refreshDefaultPrompts(id, { force: true }));
  refused(() => store.savePrompt(id, "recon", "MUST_NOT_WRITE_DIRECTORY"));
  refused(() => store.resetPrompts(id, "recon"));
  refused(() => store.resetPrompts(id, null));
  assert.deepEqual(dispatch(store, { op: "resetPrompts", engagement: id }), { ok: false, error: REFUSAL });
  assert.equal(lstatSync(reconPath).isDirectory(), true);
  assert.deepEqual(regularSnapshot(dir, ["recon.md"]), roleSnapshot);
  assert.equal(readFileSync(join(dir, "plan.md"), "utf8"), customPlan);
  assert.equal(readdirSync(dir).some((name) => name.includes(".bak-")), false);

  const second = freshEngagement(t);
  const manifestPath = join(second.dir, ".defaults.json");
  rmSync(manifestPath);
  mkdirSync(manifestPath);
  const manifestSnapshot = regularSnapshot(second.dir, [".defaults.json"]);
  refused(() => second.store.readPromptManifest(second.id));
  refused(() => second.store.listPrompts(second.id));
  assert.deepEqual(dispatch(second.store, { op: "prompts", engagement: second.id }), { ok: false, error: REFUSAL });
  refused(() => second.store.refreshDefaultPrompts(second.id));
  refused(() => second.store.writePromptManifest(second.id, {}));
  refused(() => second.store.savePrompt(second.id, "recon", "MUST_NOT_WRITE_WITH_BAD_MANIFEST"));
  refused(() => second.store.resetPrompts(second.id, "recon"));
  refused(() => second.store.resetPrompts(second.id, null));
  assert.equal(lstatSync(manifestPath).isDirectory(), true);
  assert.deepEqual(regularSnapshot(second.dir, [".defaults.json"]), manifestSnapshot);
});

test("regular forced refresh still keeps one recoverable backup of a customized prompt", (t) => {
  const { store, id, dir } = freshEngagement(t);
  const baseline = store.readPromptManifest(id);
  const custom = "CUSTOM_PROMPT_FOR_EXPLICIT_FORCE_REFRESH";
  store.savePrompt(id, "recon", custom);
  assert.deepEqual(store.refreshDefaultPrompts(id, { force: true }), { changed: 1, kept: [], created: 0 });
  assert.equal(readFileSync(join(dir, "recon.md"), "utf8"), DEFAULT_PROMPTS.recon);
  assert.deepEqual(store.readPromptManifest(id), baseline);
  const backups = readdirSync(dir).filter((name) => name.startsWith("recon.md.bak-"));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(dir, backups[0]), "utf8"), custom);
  assert.deepEqual(store.refreshDefaultPrompts(id, { force: true }), { changed: 0, kept: [], created: 0 });
  assert.equal(readdirSync(dir).filter((name) => name.startsWith("recon.md.bak-")).length, 1);
});
