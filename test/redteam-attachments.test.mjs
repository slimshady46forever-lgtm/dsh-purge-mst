import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
  mkdirSync, unlinkSync, symlinkSync, linkSync, truncateSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RedteamStore } from "../lib/redteam/store-core.js";
import { isPublicRedteamError } from "../lib/redteam/public-errors.js";

const b64 = (value) => Buffer.from(value).toString("base64");
const sha = (value) => createHash("sha256").update(value).digest("hex");

function freshAttachmentStore(t) {
  const root = mkdtempSync(join(tmpdir(), "dsh-purge-attachments-"));
  const store = new RedteamStore(root);
  t.after(() => store.close());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { id } = store.openEngagement("round26-attachments", [], { bindCurrent: false });
  return { root, store, id, engagementDir: store.dirOf(id) };
}

function isPublic(error, message) {
  return isPublicRedteamError(error) && error.message === message;
}

function trigger(db, name, table, timing, event, message) {
  db.exec(`CREATE TRIGGER ${name} ${timing} ${event} ON ${table} BEGIN SELECT RAISE(ABORT, '${message}'); END;`);
}

test("screenshots create exclusively, support real bytes/metadata and delete only after their row commits", (t) => {
  const { store, id, engagementDir } = freshAttachmentStore(t);
  const firstBytes = Buffer.from([137, 80, 78, 71, 0, 1, 2, 255]);
  const first = store.addShot(id, {
    data_base64: firstBytes.toString("base64"), captured_at: "2026-12-30T10:00:00.000Z",
    point_code: "p1", label: "Original bytes", target: "10.0.0.5",
  });
  assert.deepEqual(
    { ok: first.ok, file: first.file, kind: first.kind, bytes: first.bytes, sha256: first.sha256 },
    { ok: true, file: "20261230100000-p1-01.png", kind: "screenshot", bytes: firstBytes.length, sha256: sha(firstBytes) },
  );
  const firstPath = join(store.shotsDirOf(id), first.file);
  assert.deepEqual(readFileSync(firstPath), firstBytes);
  assert.equal(store.listShots(id).items.length, 1);
  const read = store.readShot(id, first.id);
  assert.equal(read.mime, "image/png");
  assert.deepEqual(Buffer.from(read.base64, "base64"), firstBytes);

  const second = store.addShot(id, {
    data_base64: b64("second evidence"), captured_at: "2026-12-30T10:00:00.000Z",
    point_code: "p1", kind: "card",
  });
  assert.equal(second.file, "20261230100000-p1-02.png");
  assert.equal(second.kind, "card");
  const secondPath = join(store.shotsDirOf(id), second.file);
  assert.deepEqual(readFileSync(secondPath), Buffer.from("second evidence"));

  mkdirSync(join(engagementDir, "sources"), { recursive: true });
  writeFileSync(join(engagementDir, "sources", "capture.jpg"), Buffer.from([255, 216, 255, 1, 2, 3]));
  const fromPath = store.addShot(id, { path: "sources/capture.jpg", captured_at: "../../outside:T", point_code: "source" });
  assert.equal(fromPath.file, "outside-source-01.jpg");
  assert.deepEqual(readFileSync(join(store.shotsDirOf(id), fromPath.file)), Buffer.from([255, 216, 255, 1, 2, 3]));

  const removed = store.deleteShot(id, first.id);
  assert.deepEqual(removed, { ok: true, id: first.id, files_removed: true, shared_file: false, cleanup_failed: false });
  assert.equal(existsSync(firstPath), false);
  assert.throws(() => store.readShot(id, first.id), (error) => isPublic(error, "shot not found: " + first.id));
  assert.deepEqual(readFileSync(secondPath), Buffer.from("second evidence"));
});

test("a second screenshot cannot overwrite an existing file, an orphan or a case alias", (t) => {
  const { store, id } = freshAttachmentStore(t);
  const original = Buffer.from("original screenshot bytes");
  const first = store.addShot(id, { file: "dup.png", data_base64: original.toString("base64"), sha_note: "one" });
  const path = join(store.shotsDirOf(id), first.file);
  const before = store.listShots(id).items;
  assert.throws(() => store.addShot(id, { file: "dup.png", data_base64: b64("CLOBBER_ATTEMPT") }),
    (error) => isPublic(error, "shot file already exists: dup.png"));
  assert.deepEqual(readFileSync(path), original);
  assert.deepEqual(store.listShots(id).items, before);
  assert.equal(before[0].sha256, sha(original));

  const probe = join(store.dirOf(id), ".round26-case-probe");
  writeFileSync(probe, "probe");
  const caseInsensitive = existsSync(join(store.dirOf(id), ".ROUND26-CASE-PROBE"));
  unlinkSync(probe);
  if (caseInsensitive) {
    assert.throws(() => store.addShot(id, { file: "DUP.PNG", data_base64: b64("CASE_ALIAS_CLOBBER") }),
      (error) => isPublic(error, "shot file already exists: DUP.PNG"));
    assert.deepEqual(readFileSync(path), original);
    assert.equal(store.listShots(id).items.length, 1);
  }

  const orphanPath = join(store.shotsDirOf(id), "orphan-existing.png");
  const orphanBytes = Buffer.from("ORPHAN_EVIDENCE_MUST_SURVIVE");
  writeFileSync(orphanPath, orphanBytes);
  assert.throws(() => store.addShot(id, { file: "orphan-existing.png", data_base64: b64("new") }),
    (error) => isPublic(error, "shot file already exists: orphan-existing.png"));
  assert.deepEqual(readFileSync(orphanPath), orphanBytes);
  assert.equal(store.listShots(id).items.length, 1);

  for (const file of [{ bad: 1 }, 42, true]) {
    assert.throws(() => store.addShot(id, { file, data_base64: b64("bad filename type") }),
      (error) => isPublic(error, "shot file name must be a string"));
  }
  assert.equal(readdirSync(store.shotsDirOf(id)).some((name) => name.includes("object")), false);
  assert.deepEqual(store.listShots(id).items, before);
});

test("aborted screenshot INSERTs remove only the file that call created", (t) => {
  const { store, id } = freshAttachmentStore(t);
  const keep = store.addShot(id, { file: "keep.png", data_base64: b64("KEEP_ORIGINAL") });
  const keepPath = join(store.shotsDirOf(id), keep.file);
  const db = store.db(id);
  trigger(db, "round26_shot_insert_abort", "shot", "BEFORE", "INSERT", "round26_shot_insert_abort");
  for (const shot of [
    { captured_at: "2026-12-30T11:22:33.000Z", point_code: "abort", data_base64: b64("transient generated") },
    { file: "explicit-abort.png", data_base64: b64("transient explicit") },
  ]) {
    assert.throws(() => store.addShot(id, shot), /round26_shot_insert_abort/);
  }
  assert.deepEqual(readdirSync(store.shotsDirOf(id)), ["keep.png"]);
  assert.deepEqual(readFileSync(keepPath), Buffer.from("KEEP_ORIGINAL"));
  const rows = store.listShots(id).items;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, keep.id);
  assert.equal(rows[0].sha256, sha("KEEP_ORIGINAL"));

  db.exec("DROP TRIGGER round26_shot_insert_abort");
  const retry = store.addShot(id, {
    captured_at: "2026-12-30T11:22:33.000Z", point_code: "abort", data_base64: b64("now committed"),
  });
  assert.equal(retry.file, "20261230112233-abort-01.png");
  assert.deepEqual(readFileSync(join(store.shotsDirOf(id), retry.file)), Buffer.from("now committed"));
});

test("a rejected screenshot DELETE keeps its row and bytes; post-commit cleanup reports shared, missing and failed cases", (t) => {
  const { store, id } = freshAttachmentStore(t);
  const keep = store.addShot(id, { file: "delete-keep.png", data_base64: b64("DELETE_MUST_NOT_LOSE_ME") });
  const keepPath = join(store.shotsDirOf(id), keep.file);
  const db = store.db(id);
  trigger(db, "round26_shot_delete_abort", "shot", "BEFORE", "DELETE", "round26_shot_delete_abort");
  assert.throws(() => store.deleteShot(id, keep.id), /round26_shot_delete_abort/);
  assert.equal(store.listShots(id).items.length, 1);
  assert.equal(store.listShots(id).items[0].sha256, sha("DELETE_MUST_NOT_LOSE_ME"));
  assert.deepEqual(readFileSync(keepPath), Buffer.from("DELETE_MUST_NOT_LOSE_ME"));
  db.exec("DROP TRIGGER round26_shot_delete_abort");
  assert.equal(store.deleteShot(id, keep.id).files_removed, true);
  assert.equal(existsSync(keepPath), false);
  assert.equal(store.listShots(id).items.length, 0);

  const dir = store.shotsDirOf(id);
  const probe = join(store.dirOf(id), ".round26-delete-case-probe");
  writeFileSync(probe, "probe");
  const caseInsensitive = existsSync(join(store.dirOf(id), ".ROUND26-DELETE-CASE-PROBE"));
  unlinkSync(probe);
  const legacyNames = caseInsensitive ? ["legacy-shared.png", "LEGACY-SHARED.PNG"] : null;
  if (legacyNames) {
    writeFileSync(join(dir, legacyNames[0]), "LEGACY_SHARED_BYTES");
    const insert = db.prepare("INSERT INTO shot(file, sha256) VALUES(?, ?)");
    const first = Number(insert.run(legacyNames[0], sha("LEGACY_SHARED_BYTES")).lastInsertRowid);
    const second = Number(insert.run(legacyNames[1], sha("LEGACY_SHARED_BYTES")).lastInsertRowid);
    assert.deepEqual(store.deleteShot(id, first),
      { ok: true, id: first, files_removed: false, shared_file: true, cleanup_failed: false });
    assert.equal(readFileSync(join(dir, legacyNames[0]), "utf8"), "LEGACY_SHARED_BYTES");
    assert.deepEqual(store.deleteShot(id, second),
      { ok: true, id: second, files_removed: true, shared_file: false, cleanup_failed: false });
    assert.equal(existsSync(join(dir, legacyNames[0])), false);
  }
  const missingId = Number(db.prepare("INSERT INTO shot(file) VALUES(?)").run("already-missing.png").lastInsertRowid);
  assert.deepEqual(store.deleteShot(id, missingId),
    { ok: true, id: missingId, files_removed: false, shared_file: false, cleanup_failed: false });
  mkdirSync(join(dir, "directory-not-a-shot.png"));
  const failedId = Number(db.prepare("INSERT INTO shot(file) VALUES(?)").run("directory-not-a-shot.png").lastInsertRowid);
  assert.deepEqual(store.deleteShot(id, failedId),
    { ok: true, id: failedId, files_removed: false, shared_file: false, cleanup_failed: true });
  assert.equal(db.prepare("SELECT 1 FROM shot WHERE id = ?").get(failedId), undefined);
  assert.equal(existsSync(join(dir, "directory-not-a-shot.png")), true);
  const innocent = store.addShot(id, { file: "innocent.png", data_base64: b64("INNOCENT_OWN_BYTES") });
  db.prepare("INSERT INTO shot(file) VALUES(?)").run("../unrelated-tampered-row.png");
  assert.deepEqual(store.deleteShot(id, innocent.id),
    { ok: true, id: innocent.id, files_removed: true, shared_file: false, cleanup_failed: false });
  assert.equal(existsSync(join(dir, innocent.file)), false);
});

test("attack files replace bytes transactionally and SQL aborts restore the old row and body", (t) => {
  const { store, id } = freshAttachmentStore(t);
  const target = "10.0.0.8";
  const original = "print('ORIGINAL_PAYLOAD')\n";
  const added = store.addAttackFile(id, {
    target, name: "existing.py", kind: "poc", content: original,
    description: "original description", evidence: "original verified result", created_by: "lead",
  });
  const path = join(store.attackFilesDirOf(id), target, "existing.py");
  assert.equal(added.path, path);
  assert.equal(readFileSync(path, "utf8"), original);
  const first = store.readAttackFile(id, store.listAttackFiles(id)[0].id);
  assert.equal(first.content, original);
  assert.equal(first.description, "original description");
  assert.equal(store.listAttackFiles(id).length, 1);

  const updated = store.addAttackFile(id, {
    target, name: "existing.py", kind: "poc", content: "print('UPDATED_PAYLOAD')\n",
    description: "updated description", evidence: "updated verified result", created_by: "lead",
  });
  assert.equal(updated.path, path);
  assert.equal(readFileSync(path, "utf8"), "print('UPDATED_PAYLOAD')\n");
  assert.equal(store.listAttackFiles(id).length, 1);
  assert.equal(store.readAttackFile(id, first.id).content, "print('UPDATED_PAYLOAD')\n");
  assert.equal(store.readAttackFile(id, first.id).description, "updated description");

  const db = store.db(id);
  const directory = join(store.attackFilesDirOf(id), target);
  const orphanPath = join(directory, "aborted-new.py");
  trigger(db, "round26_attack_insert_abort", "attack_file", "BEFORE", "INSERT", "round26_attack_insert_abort");
  assert.throws(() => store.addAttackFile(id, {
    target, name: "aborted-new.py", content: "TRANSIENT_NEW_BODY", evidence: "must not persist",
  }), /round26_attack_insert_abort/);
  assert.equal(existsSync(orphanPath), false);
  assert.equal(store.listAttackFiles(id).some((row) => row.name === "aborted-new.py"), false);
  assert.deepEqual(readdirSync(directory).filter((name) => name.startsWith(".dsh-attack-")), []);
  db.exec("DROP TRIGGER round26_attack_insert_abort");

  const before = store.listAttackFiles(id)[0];
  trigger(db, "round26_attack_update_abort", "attack_file", "BEFORE", "UPDATE", "round26_attack_update_abort");
  assert.throws(() => store.addAttackFile(id, {
    target, name: "existing.py", kind: "exp", content: "OVERWRITE_THAT_MUST_ROLL_BACK",
    description: "new description must roll back", evidence: "new evidence must roll back", created_by: "other",
  }), /round26_attack_update_abort/);
  assert.equal(readFileSync(path, "utf8"), "print('UPDATED_PAYLOAD')\n");
  const after = store.listAttackFiles(id);
  assert.deepEqual(after, [before]);
  assert.equal(store.readAttackFile(id, before.id).content, "print('UPDATED_PAYLOAD')\n");
  assert.deepEqual(readdirSync(directory).filter((name) => name.startsWith(".dsh-attack-")), []);
  db.exec("DROP TRIGGER round26_attack_update_abort");
  assert.equal(store.addAttackFile(id, { target, name: "existing.py", content: "after drop", evidence: "worked" }).path, path);
  assert.equal(readFileSync(path, "utf8"), "after drop");
});

test("attack-file slug collisions are refused while distinct names keep their own bytes", (t) => {
  const { store, id } = freshAttachmentStore(t);
  const first = store.addAttackFile(id, { target: "10.0.0.5", name: "self.py", content: "ORIGINAL_PAYLOAD_12345", evidence: "first worked" });
  const original = readFileSync(first.path);
  assert.throws(() => store.addAttackFile(id, {
    target: "10.0.0.5:8080", name: "self.py", content: "CLOBBERED_BY_IP_PORT", evidence: "second worked",
  }), (error) => isPublic(error, "attack file path is already used by another archived file; choose another name"));
  assert.deepEqual(readFileSync(first.path), original);
  assert.equal(store.readAttackFile(id, store.listAttackFiles(id)[0].id).content, "ORIGINAL_PAYLOAD_12345");
  assert.equal(store.listAttackFiles(id).length, 1);

  const other = store.addAttackFile(id, { target: "10.0.0.5:8080", name: "other.py", content: "SECOND_TARGET_OWN_BYTES", evidence: "second worked" });
  assert.notEqual(other.path, first.path);
  assert.equal(readFileSync(first.path, "utf8"), "ORIGINAL_PAYLOAD_12345");
  assert.equal(readFileSync(other.path, "utf8"), "SECOND_TARGET_OWN_BYTES");
  assert.equal(store.listAttackFiles(id).length, 2);
  store.addAttackFile(id, { target: "https://a.test/one", name: "shell.sh", content: "https-one", evidence: "worked" });
  assert.throws(() => store.addAttackFile(id, {
    target: "http://a.test/two", name: "shell.sh", content: "http-two", evidence: "worked",
  }), (error) => isPublic(error, "attack file path is already used by another archived file; choose another name"));
  assert.equal(readFileSync(join(store.attackFilesDirOf(id), "a.test", "shell.sh"), "utf8"), "https-one");

  const probe = join(store.dirOf(id), ".round26-attack-case-probe");
  writeFileSync(probe, "probe");
  const caseInsensitive = existsSync(join(store.dirOf(id), ".ROUND26-ATTACK-CASE-PROBE"));
  unlinkSync(probe);
  if (caseInsensitive) {
    const named = store.addAttackFile(id, { target: "case.test", name: "Self.py", content: "CASE_ORIGINAL", evidence: "worked" });
    assert.throws(() => store.addAttackFile(id, { target: "case.test", name: "self.py", content: "CASE_CLOBBER", evidence: "worked" }),
      (error) => isPublic(error, "attack file path is already used by another archived file; choose another name"));
    assert.equal(readFileSync(named.path, "utf8"), "CASE_ORIGINAL");
    assert.equal(store.listAttackFiles(id).filter((row) => row.target === "case.test").length, 1);
  }
});

test("a writer waiting on BEGIN IMMEDIATE rechecks slug ownership before replacing bytes", async (t) => {
  const { root, store, id } = freshAttachmentStore(t);
  const db = store.db(id);
  const target = "10.0.0.5";
  const finalPath = join(store.attackFilesDirOf(id), target, "race.py");
  mkdirSync(join(store.attackFilesDirOf(id), target), { recursive: true });
  const moduleUrl = new URL("../lib/redteam/store-core.js", import.meta.url).href;
  const childCode = [
    `import { RedteamStore } from ${JSON.stringify(moduleUrl)};`,
    `const store = new RedteamStore(${JSON.stringify(root)});`,
    "try {",
    `  store.db(${JSON.stringify(id)}).exec("PRAGMA busy_timeout = 8000");`,
    "  const go = new Promise((resolve) => process.on('message', (message) => { if (message?.event === 'go') resolve(); }));",
    "  process.send({ event: 'ready' });",
    "  await go;",
    `  const result = store.addAttackFile(${JSON.stringify(id)}, ${JSON.stringify({
      target: "10.0.0.5:8080", name: "race.py", content: "CHILD_MUST_NOT_REPLACE_PARENT", evidence: "child worked",
    })});`,
    "  process.send({ event: 'result', result });",
    "} catch (error) { process.send({ event: 'error', name: error?.name, message: error?.message }); }",
    "finally { try { store.close(); } catch {} if (process.connected) process.disconnect(); }",
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const messages = [];
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  child.on("message", (message) => messages.push(message));
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const started = Date.now();
  while (!messages.some((message) => message.event === "ready" || message.event === "error")) {
    if (Date.now() - started > 5000) throw new Error("child did not initialize its own store connection: " + JSON.stringify(messages) + " " + stderr);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (messages.some((message) => message.event === "error")) throw new Error("child failed before lock: " + JSON.stringify(messages) + " " + stderr);
  db.exec("BEGIN IMMEDIATE");
  try {
    writeFileSync(finalPath, "PARENT_ORIGINAL_BYTES");
    child.send({ event: "go" });
    while (!readdirSync(join(store.attackFilesDirOf(id), target)).some((name) => name.startsWith(".dsh-attack-") && name.endsWith(".tmp"))) {
      if (messages.some((message) => message.event === "error")) throw new Error("child exited before staging: " + JSON.stringify(messages) + " " + stderr);
      if (Date.now() - started > 5000) throw new Error("child did not stage behind the held write lock: " + stderr);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    db.prepare("INSERT INTO attack_file(target,name,path,evidence) VALUES(?,?,?,?)")
      .run(target, "race.py", finalPath, "parent committed while child waited");
  } finally {
    db.exec("COMMIT");
  }
  const deadline = Date.now() + 8000;
  while (!messages.some((message) => message.event === "error" || message.event === "result") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (messages.some((message) => message.event === "result")) await exited;
  assert.deepEqual(messages.filter((message) => message.event === "error"), [{
    event: "error", name: "RedteamPublicError", message: "attack file path is already used by another archived file; choose another name",
  }], "child stderr: " + stderr);
  await exited;
  assert.equal(readFileSync(finalPath, "utf8"), "PARENT_ORIGINAL_BYTES");
  const rows = store.listAttackFiles(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target, target);
  assert.equal(rows[0].evidence, "parent committed while child waited");
  assert.deepEqual(readdirSync(join(store.attackFilesDirOf(id), target)), ["race.py"]);
});

test("attack-file staging does not write through a hard link and refuses non-regular sources and destinations", (t) => {
  const { store, id, engagementDir } = freshAttachmentStore(t);
  mkdirSync(join(engagementDir, "sources", "subdir"), { recursive: true });
  const set = Buffer.from([0, 1, 2, 127, 128, 255]);
  writeFileSync(join(engagementDir, "sources", "sample.bin"), set);
  const copied = store.addAttackFile(id, {
    target: "binary.test", name: "sample.bin", path: "sources/sample.bin", content: "", evidence: "binary worked",
  });
  assert.deepEqual(readFileSync(copied.path), set);

  const outside = join(engagementDir, "sources", "outside-original.txt");
  writeFileSync(outside, "OUTSIDE_MEMBER_UNCHANGED");
  const dir = join(store.attackFilesDirOf(id), "hardlink.test");
  mkdirSync(dir, { recursive: true });
  const linkedPath = join(dir, "alias.txt");
  linkSync(outside, linkedPath);
  const replaced = store.addAttackFile(id, { target: "hardlink.test", name: "alias.txt", content: "NEW_ARCHIVE_BODY", evidence: "worked" });
  assert.equal(replaced.path, linkedPath);
  assert.equal(readFileSync(outside, "utf8"), "OUTSIDE_MEMBER_UNCHANGED");
  assert.equal(readFileSync(linkedPath, "utf8"), "NEW_ARCHIVE_BODY");

  assert.throws(() => store.addShot(id, { path: "sources/subdir", data_base64: "" }),
    (error) => isPublic(error, "shot source must be a regular file without linked path components"));
  assert.throws(() => store.addAttackFile(id, { target: "dirs.test", name: "bad.bin", path: "sources/subdir", evidence: "not a file" }),
    (error) => isPublic(error, "attack file source must be a regular file without linked path components"));
  assert.equal(store.listAttackFiles(id).some((row) => row.target === "dirs.test"), false);

  const excess = Buffer.alloc(8 * 1024 * 1024 + 1, 65);
  writeFileSync(join(engagementDir, "sources", "too-large.bin"), excess);
  const sparse = join(engagementDir, "sources", "sparse-too-large.bin");
  writeFileSync(sparse, "");
  truncateSync(sparse, 64 * 1024 * 1024);
  const rowCount = store.listAttackFiles(id).length;
  assert.throws(() => store.addShot(id, { data_base64: excess.toString("base64") }),
    (error) => isPublic(error, "attachment exceeds the 8 MiB limit"));
  assert.throws(() => store.addShot(id, { path: "sources/too-large.bin" }),
    (error) => isPublic(error, "attachment exceeds the 8 MiB limit"));
  assert.throws(() => store.addShot(id, { path: "sources/sparse-too-large.bin" }),
    (error) => isPublic(error, "attachment exceeds the 8 MiB limit"));
  assert.throws(() => store.addAttackFile(id, { target: "big.test", name: "content.bin", content: excess.toString(), evidence: "worked" }),
    (error) => isPublic(error, "attachment exceeds the 8 MiB limit"));
  assert.throws(() => store.addAttackFile(id, { target: "big.test", name: "path.bin", path: "sources/too-large.bin", evidence: "worked" }),
    (error) => isPublic(error, "attachment exceeds the 8 MiB limit"));
  assert.throws(() => store.addAttackFile(id, { target: "big.test", name: "sparse.bin", path: "sources/sparse-too-large.bin", evidence: "worked" }),
    (error) => isPublic(error, "attachment exceeds the 8 MiB limit"));
  assert.equal(store.listAttackFiles(id).length, rowCount);
  assert.equal(existsSync(join(store.attackFilesDirOf(id), "big.test")), false);
  assert.equal(existsSync(join(store.shotsDirOf(id), "too-large.bin")), false);

  /* Junctions are available without the Windows file-symlink privilege. If the host refuses them, the read/write
     confinement assertions are simply not exercised; ordinary link-free tests above still run. */
  const junction = join(engagementDir, "sources", "linked-dir");
  try { symlinkSync(join(engagementDir, "sources"), junction, process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { if (!["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) throw error; return; }
  assert.throws(() => store.addAttackFile(id, {
    target: "junction-source.test", name: "read-through.txt", path: "sources/linked-dir/outside-original.txt", evidence: "worked",
  }), (error) => isPublic(error, "attack file source must be a regular file without linked path components"));
  assert.equal(existsSync(join(store.attackFilesDirOf(id), "junction-source.test")), false);

  const db = store.db(id);
  const shots = store.shotsDirOf(id);
  mkdirSync(shots, { recursive: true });
  symlinkSync(join(engagementDir, "sources"), join(shots, "linked-read.png"), process.platform === "win32" ? "junction" : "dir");
  const linkedShotId = Number(db.prepare("INSERT INTO shot(file) VALUES(?)").run("linked-read.png").lastInsertRowid);
  assert.throws(() => store.readShot(id, linkedShotId),
    (error) => isPublic(error, "shot file is unavailable or is not a regular file"));
  assert.throws(() => store.addShot(id, { file: "linked-read.png", data_base64: b64("through destination") }),
    (error) => isPublic(error, "shot file already exists: linked-read.png"));
  assert.equal(readFileSync(join(engagementDir, "sources", "outside-original.txt"), "utf8"), "OUTSIDE_MEMBER_UNCHANGED");

  const attackDir = join(store.attackFilesDirOf(id), "junction-dest.test");
  mkdirSync(attackDir, { recursive: true });
  const destLink = join(attackDir, "out.txt");
  symlinkSync(join(engagementDir, "sources"), destLink, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => store.addAttackFile(id, {
    target: "junction-dest.test", name: "out.txt", content: "MUST_NOT_FOLLOW_LINK", evidence: "worked",
  }), (error) => isPublic(error, "attack file destination is not a regular file"));
  assert.equal(readFileSync(join(engagementDir, "sources", "outside-original.txt"), "utf8"), "OUTSIDE_MEMBER_UNCHANGED");
  const linkedRowId = Number(db.prepare(`INSERT INTO attack_file(target,name,path,evidence) VALUES(?,?,?,?)`)
    .run("junction-read.test", "out.txt", join(destLink, "outside-original.txt"), "fixture").lastInsertRowid);
  const denied = store.readAttackFile(id, linkedRowId);
  assert.equal(denied.content, "(denied or read failed)");
});
