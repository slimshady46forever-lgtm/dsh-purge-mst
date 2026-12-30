import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RedteamStore } from "../lib/redteam/store-core.js";
import { isPublicRedteamError } from "../lib/redteam/public-errors.js";

function freshStore(t) {
  const root = mkdtempSync(join(tmpdir(), "dsh-purge-poc-"));
  const store = new RedteamStore(root);
  t.after(() => store.close());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, store };
}

function forceReindexFailure(store) {
  const db = store.kb();
  // Simulate a damaged existing optional index without needing OS permissions.
  // Its name still exists, so the real DELETE reports a SQLite schema error.
  db.exec("DROP TABLE poc_fts; CREATE TABLE poc_fts (dummy TEXT);");
}

function hiddenLeftovers(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((name) => name.startsWith(".dsh-poc-"));
}

test("POC filenames reject paths, device names and stream-like suffixes before creating a body", (t) => {
  const { store } = freshStore(t);
  const bad = [
    "..", ".", "../escape.txt", "nested/file.txt", "nested\\file.txt", "bad:stream.txt",
    "bad*name.txt", "bad?name.txt", "bad<name.txt", "bad>name.txt", "bad|name.txt", "bad\"name.txt",
    "trailing-dot.", "embedded trailing . ", "control\nname.txt", "del\u007f.txt", "c1\u0085.txt",
    "CON", "con.txt", "PrN.log", "AUX", "nul.txt", "COM0", "COM1.txt", "lpt9.log",
    "COM\u00b9.txt", "LPT\u00b2.txt", "clock$.txt", "CONIN$.txt", "CONOUT$.txt", "x".repeat(256),
  ];
  for (const [index, filename] of bad.entries()) {
    const code = `round23-bad-${index}`;
    assert.throws(
      () => store.savePoc({ code, title: "Bad filename sentinel", filename, content: "private-body-marker" }),
      (error) => isPublicRedteamError(error) && error.message === "poc.filename invalid (use a single portable file name without reserved characters or device names)",
      filename,
    );
    assert.equal(store.getPoc(code), undefined, filename);
    assert.equal(existsSync(join(store.pocsDirOf(), code)), false, filename);
  }
  for (const [index, filename] of ["notes..v2.md", "CONSOLE.txt", "COM10.txt", "lpt10.log", "\u653b\u51fb-\u6d4b\u8bd5.txt"].entries()) {
    const code = `round23-good-${index}`;
    const result = store.savePoc({ code, title: "Valid filename sentinel", filename, content: "safe body" });
    assert.equal(result.path, join(store.pocsDirOf(), code, filename));
    assert.equal(readFileSync(result.path, "utf8"), "safe body");
    assert.equal(store.getPoc(code).content, "safe body");
  }
});

test("POC search still finds a live row when its optional full-text index is missing or partial", (t) => {
  const { store } = freshStore(t);
  store.savePoc({ code: "round23-search-a", title: "Indexed Alpha", content: "ordinary body" });
  store.savePoc({ code: "round23-search-b", title: "Partial Index Beta", content: "substring-only-sentinel" });
  store.savePoc({ code: "round23-search-c", title: "Other Gamma", component: "substring-only-sentinel" });
  const db = store.kb();
  db.prepare("DELETE FROM poc_fts WHERE poc_id = ?").run(String(store.getPoc("round23-search-b").id));
  assert.deepEqual(store.searchPocs({ q: "substring-only-sentinel" }).map((row) => row.code).sort(), ["round23-search-b", "round23-search-c"]);
  // Both sources can return the same row; the merged candidate list must dedupe it.
  assert.deepEqual(store.searchPocs({ q: "Indexed Alpha" }).map((row) => row.code), ["round23-search-a"]);
  db.exec("DROP TABLE poc_fts");
  assert.deepEqual(store.searchPocs({ q: "substring-only-sentinel" }).map((row) => row.code).sort(), ["round23-search-b", "round23-search-c"]);
  assert.deepEqual(store.searchPocs({ q: "Indexed" }).map((row) => row.code), ["round23-search-a"]);
});

test("a SQLite reindex abort rolls back a new POC and removes its staged body", (t) => {
  const { store } = freshStore(t);
  forceReindexFailure(store);
  assert.throws(() => store.savePoc({
    code: "round23-save-abort", title: "Aborted save", filename: "payload.txt", content: "unsaved-body-marker",
  }), (error) => !isPublicRedteamError(error) && /poc_fts|dummy|poc_id/i.test(error.message));
  assert.equal(store.getPoc("round23-save-abort"), undefined);
  const directory = join(store.pocsDirOf(), "round23-save-abort");
  assert.deepEqual(hiddenLeftovers(directory), []);
  assert.equal(existsSync(join(directory, "payload.txt")), false);
});

test("a SQLite reindex abort restores the previous POC metadata and body without replacing either", (t) => {
  const { store } = freshStore(t);
  const { path: bodyPath } = store.savePoc({
    code: "round23-update-abort", title: "Original title", filename: "payload.txt", content: "original-body-marker",
  });
  const before = store.getPoc("round23-update-abort");
  forceReindexFailure(store);
  assert.throws(() => store.updatePoc("round23-update-abort", {
    title: "Must roll back", content: "replacement-body-marker",
  }), (error) => !isPublicRedteamError(error) && /poc_fts|dummy|poc_id/i.test(error.message));
  const after = store.getPoc("round23-update-abort");
  assert.equal(after.title, before.title);
  assert.equal(after.content, before.content);
  assert.equal(after.updated_at, before.updated_at);
  assert.equal(readFileSync(bodyPath, "utf8"), "original-body-marker");
  assert.deepEqual(hiddenLeftovers(join(store.pocsDirOf(), "round23-update-abort")), []);
});

test("a damaged real index aborts POC deletion, while an absent optional index allows it", (t) => {
  const { store } = freshStore(t);
  const first = store.savePoc({ code: "round23-delete-abort", title: "Keep on failed delete", content: "keep-body-marker" });
  forceReindexFailure(store);
  assert.throws(() => store.deletePoc("round23-delete-abort"), (error) => !isPublicRedteamError(error) && /poc_fts|dummy|poc_id/i.test(error.message));
  assert.equal(store.getPoc("round23-delete-abort").content, "keep-body-marker");
  assert.equal(readFileSync(first.path, "utf8"), "keep-body-marker");
  assert.equal(existsSync(first.path), true);

  const { store: optional } = freshStore(t);
  optional.savePoc({ code: "round23-delete-no-fts", title: "Delete without optional index", content: "delete-body-marker" });
  const db = optional.kb();
  db.exec("DROP TABLE poc_fts");
  assert.equal(optional.deletePoc("round23-delete-no-fts").ok, true);
  assert.equal(optional.getPoc("round23-delete-no-fts"), undefined);
  assert.equal(existsSync(join(optional.pocsDirOf(), "round23-delete-no-fts")), false);
});

test("missing optional index still permits body writes, and legacy unsafe paths do not authorize new writes", (t) => {
  const { store } = freshStore(t);
  const { path: bodyPath } = store.savePoc({ code: "round23-optional", title: "Optional index", content: "first body" });
  store.kb().exec("DROP TABLE poc_fts");
  const updated = store.updatePoc("round23-optional", { content: "second body" });
  assert.equal(updated.content, "second body");
  assert.equal(readFileSync(bodyPath, "utf8"), "second body");

  store.kb().prepare("UPDATE poc SET path = ? WHERE code = ?").run(join(store.pocsDirOf(), "round23-optional", "legacy:stream.txt"), "round23-optional");
  const metadata = store.updatePoc("round23-optional", { title: "Metadata remains recoverable" });
  assert.equal(metadata.title, "Metadata remains recoverable");
  assert.match(metadata.path, /legacy:stream\.txt$/);
  assert.equal(readFileSync(bodyPath, "utf8"), "second body");
  assert.throws(() => store.updatePoc("round23-optional", { content: "must not be written" }),
    (error) => isPublicRedteamError(error) && error.message.startsWith("poc.filename invalid"));
  assert.equal(readFileSync(bodyPath, "utf8"), "second body");
  assert.equal(store.getPoc("round23-optional").content, "second body");
});
