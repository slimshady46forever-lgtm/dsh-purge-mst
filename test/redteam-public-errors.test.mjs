import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RedteamStore, dispatch, dispatchAsync } from "../lib/redteam/store-core.js";
import {
  RedteamPublicError,
  REDTEAM_OPERATION_FAILED,
  isPublicRedteamError,
  redteamPublicMessage,
} from "../lib/redteam/public-errors.js";
import { loadPlatformConfig } from "../lib/redteam/platform-config.js";
import { POC_FTS_DDL } from "../lib/redteam/schema.js";
import { apply } from "../lib/redteam/ui.js";

async function withTempRoot(prefix, run) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function mountStore(store) {
  let route;
  const connection = {
    admit() { return { peer: { principal: { kind: "owner" } } }; },
  };
  const ctx = {
    __dshpEnvAdaptPreStep: true,
    redteam: store,
    webServer: {
      host: "127.0.0.1",
      register(spec) {
        route = spec;
        return () => {};
      },
    },
    effect(fn) { return fn(); },
    get(name) {
      if (name === "connection") return connection;
      return undefined;
    },
  };
  apply(ctx);
  assert.ok(route, "red-team API route registered");
  return route.handler;
}

async function withStoreServer(t, store, run) {
  const handler = mountStore(store);
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(599, { "content-type": "text/plain" });
      if (!res.writableEnded) res.end("unhandled test handler failure");
      else res.destroy();
    });
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  try {
    return await run({ port: server.address().port });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

function postJson(port, payload) {
  return new Promise((resolveRequest, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: "/redteam/api",
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolveRequest({ status: res.statusCode, raw, json: JSON.parse(raw) });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("dispatch preserves intentional errors and redacts unexpected failures", async () => {
  const failures = [];
  let result = dispatch({}, { op: "round17-private-op", engagement: "audit" }, { onFailure: (error) => failures.push(error) });
  assert.deepEqual(result, { ok: false, error: "unknown op: round17-private-op" });
  assert.equal(failures.length, 0, "business errors are not logged as unexpected failures");

  const native = new Error("ENOENT /private/round17/secret.db");
  result = dispatch(
    { savePoc() { throw native; } },
    { op: "pocSave" },
    { onFailure(error) { failures.push(error); throw new Error("a broken logger cannot replace the response"); } },
  );
  assert.deepEqual(result, { ok: false, error: REDTEAM_OPERATION_FAILED });
  assert.equal(failures[0], native);

  result = dispatch(
    { savePoc() { throw new RedteamPublicError("poc.title required (state the finding)"); } },
    { op: "pocSave" },
    { onFailure: (error) => failures.push(error) },
  );
  assert.deepEqual(result, { ok: false, error: "poc.title required (state the finding)" });
  assert.equal(failures.length, 1, "intentional validation errors are not logged as failures");

  const asyncFailures = [];
  const probeNative = new Error("ROUND17_PROBE_SECRET");
  result = await dispatchAsync(
    { probeSessions: async () => { throw probeNative; } },
    { op: "probeSessions", engagement: "audit" },
    { onFailure: (error) => asyncFailures.push(error) },
  );
  assert.deepEqual(result, { ok: false, error: REDTEAM_OPERATION_FAILED });
  assert.equal(asyncFailures[0], probeNative);

  result = await dispatchAsync(
    { probeSessions: async () => { throw new RedteamPublicError("probe target unavailable"); } },
    { op: "probeSessions", engagement: "audit" },
    { onFailure: (error) => asyncFailures.push(error) },
  );
  assert.deepEqual(result, { ok: false, error: "probe target unavailable" });
  assert.equal(asyncFailures.length, 1);

  const ordinary = new Error("ROUND17_NATIVE_SECRET");
  assert.equal(isPublicRedteamError(ordinary), false);
  assert.equal(redteamPublicMessage(ordinary), REDTEAM_OPERATION_FAILED);
  assert.equal(redteamPublicMessage(ordinary, "safe fallback"), "safe fallback");
  assert.equal(redteamPublicMessage(new RedteamPublicError("visible business error")), "visible business error");

  const lookalike = new Error("ROUND17_LOOKALIKE_SECRET");
  lookalike.name = "RedteamPublicError";
  lookalike[Symbol.for("dsh-purge.redteam.public-error")] = true;
  assert.equal(isPublicRedteamError(lookalike), false, "only this module's explicit class is public");
  assert.equal(redteamPublicMessage(lookalike), REDTEAM_OPERATION_FAILED);
});

test("mounted red-team HTTP keeps business errors and hides native storage failures", async (t) => {
  await withTempRoot("dsh-purge-r17-http-", async (root) => {
    const store = new RedteamStore(root);
    const warnings = [];
    const originalWarn = console.warn;
    try {
      const opened = store.openEngagement("Round17 Audit", [], { bindCurrent: false });
      const engagement = opened.id;
      await withStoreServer(t, store, async ({ port }) => {
        console.warn = (...args) => warnings.push(args.join(" "));

        const intentional = await postJson(port, { op: "round17-unknown-private-op", engagement });
        assert.equal(intentional.status, 200);
        assert.deepEqual(intentional.json, { ok: false, error: "unknown op: round17-unknown-private-op" });
        assert.deepEqual(warnings, []);

        // The existing knowledge schema is malformed upstream. Exercise the real
        // store through the HTTP boundary: its native SQLite diagnostic must not
        // become a response or a log message.
        const native = await postJson(port, { op: "pocSearch", engagement, q: "round17" });
        assert.equal(native.status, 200);
        assert.deepEqual(native.json, { ok: false, error: REDTEAM_OPERATION_FAILED });
        assert.equal(native.raw.includes("ROUND17"), false);
        assert.equal(/syntax|sqlite|constraint|knowledge\.db/i.test(native.raw), false);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /^\[dsh-purge\] red-team dispatch failed\/[A-Z][A-Z0-9_]{1,63}$/);

        const again = await postJson(port, { op: "still-not-an-operation", engagement });
        assert.deepEqual(again.json, { ok: false, error: "unknown op: still-not-an-operation" });
        assert.equal(warnings.length, 1, "intentional errors do not emit native-failure logs");
      });
    } finally {
      console.warn = originalWarn;
      store.close();
    }
  });
});

test("platform config and engagement listing return fixed read diagnostics", async () => {
  await withTempRoot("dsh-purge-r17-config-", async (root) => {
    const missing = loadPlatformConfig(root);
    assert.equal(missing.exists, false);
    mkdirSync(dirname(missing.path), { recursive: true });
    writeFileSync(missing.path, '{"token":"ROUND17_CONFIG_SECRET"', "utf8");
    const broken = loadPlatformConfig(root);
    assert.equal(broken.exists, true);
    assert.equal(broken.error, "Platform configuration could not be read.");
    assert.equal(JSON.stringify(broken).includes("ROUND17_CONFIG_SECRET"), false);

    const store = new RedteamStore(root);
    let id;
    try {
      id = store.openEngagement("Broken Stats", [], { bindCurrent: false }).id;
    } finally {
      store.close();
    }
    writeFileSync(store.dbPathOf(id), "ROUND17_DB_SECRET not a sqlite database", "utf8");
    const reader = new RedteamStore(root);
    try {
      const row = reader.listEngagements().find((entry) => entry.id === id);
      assert.ok(row);
      assert.equal(row.stats, null);
      assert.equal(row.stats_error, "Engagement statistics could not be read.");
      assert.equal(JSON.stringify(row).includes("ROUND17_DB_SECRET"), false);
    } finally {
      reader.close();
    }
  });
});

test("session probes map connection failures to short notes without native text", async (t) => {
  const closed = net.createServer();
  await new Promise((resolveListen, reject) => {
    closed.once("error", reject);
    closed.listen(0, "127.0.0.1", resolveListen);
  });
  const closedPort = closed.address().port;
  await new Promise((resolveClose) => closed.close(resolveClose));

  const shellUpdates = [];
  const tunnelUpdates = [];
  const fake = Object.create(RedteamStore.prototype);
  fake.listWebshells = () => [
    { id: 1, url: "http://timeout.invalid/" },
    { id: 2, url: "http://refused.invalid/" },
    { id: 3, url: "http://private.invalid/" },
    { id: 4, url: "http://reachable.invalid/" },
  ];
  fake.listTunnels = () => [{ id: 7, kind: "socks", listen: `127.0.0.1:${closedPort}` }];
  fake.updateWebshell = (...args) => { shellUpdates.push(args); };
  fake.updateTunnel = (...args) => { tunnelUpdates.push(args); };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("timeout.invalid")) {
      const error = new Error("ROUND17_TIMEOUT_SECRET /private/resolver");
      error.name = "AbortError";
      throw error;
    }
    if (url.includes("refused.invalid")) {
      const cause = Object.assign(new Error("ROUND17_DNS_SECRET"), { code: "ECONNREFUSED" });
      const error = new TypeError("fetch failed");
      error.cause = cause;
      throw error;
    }
    if (url.includes("private.invalid")) {
      const error = new Error("ROUND17_RAW_SECRET /private/socket");
      error.code = "ROUND17_PRIVATE_CODE";
      throw error;
    }
    return { status: 204 };
  };
  let result;
  try {
    result = await fake.probeSessions("audit", { timeoutMs: 1000 });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(
    result.webshells.map((entry) => [entry.id, entry.status, entry.note]),
    [
      [1, "offline", "timeout >1000ms"],
      [2, "offline", "connection refused"],
      [3, "offline", "probe failed"],
      [4, "online", "HTTP 204"],
    ],
  );
  assert.equal(result.tunnels[0].status, "down");
  assert.equal(result.tunnels[0].note, "connection refused");
  assert.deepEqual(shellUpdates.map((entry) => entry[2].check_note), [
    "timeout >1000ms", "connection refused", "probe failed", "HTTP 204",
  ]);
  assert.equal(tunnelUpdates[0][2].check_note, "connection refused");
  for (const serialized of [JSON.stringify(result), JSON.stringify(shellUpdates), JSON.stringify(tunnelUpdates)]) {
    assert.equal(serialized.includes("ROUND17_"), false);
    assert.equal(serialized.includes("/private/"), false);
  }
});

test("chain scoring hints keep only validated business reasons", async () => {
  await withTempRoot("dsh-purge-r17-chain-", async (root) => {
    const store = new RedteamStore(root);
    try {
      const id = store.openEngagement("Chain Audit", [], { bindCurrent: false }).id;
      const original = store.addScoreHit;
      try {
        store.addScoreHit = () => {
          const error = new Error("ROUND17_NATIVE_SCORE_SECRET /private/score.db");
          error.code = "ROUND17_NATIVE_CODE";
          throw error;
        };
        const hidden = store.addChainStep(id, {
          title: "Validated step",
          point_id: 1,
          evidence: "verified command output",
        });
        assert.match(hidden.score_hint, /^the step is stored, but scoring failed: /);
        assert.ok(hidden.score_hint.endsWith("the score could not be recorded; check the score point and evidence."));
        assert.equal(hidden.score_hint.includes("ROUND17"), false);

        store.addScoreHit = () => { throw new RedteamPublicError("points must be positive"); };
        const visible = store.addChainStep(id, {
          title: "Invalid score, stored step",
          point_id: 1,
          evidence: "verified command output",
        });
        assert.equal(visible.score_hint, "the step is stored, but scoring failed: points must be positive");
      } finally {
        store.addScoreHit = original;
      }
      assert.equal(store.listChain(id).length, 2, "both steps are recorded even when scoring fails");
    } finally {
      store.close();
    }
  });
});

test("attack-file read failures return a fixed content marker", async () => {
  await withTempRoot("dsh-purge-r17-files-", async (root) => {
    const secretPath = join(root, "outside-round17-secret.txt");
    writeFileSync(secretPath, "ROUND17_ATTACK_FILE_SECRET", "utf8");
    const store = new RedteamStore(root);
    try {
      const id = store.openEngagement("File Audit", [], { bindCurrent: false }).id;
      const inserted = store.db(id).prepare(
        "INSERT INTO attack_file(target, target_kind, name, kind, path, description, evidence, created_at) VALUES(?,?,?,?,?,?,?,?)",
      ).run("10.0.0.1", "ip", "outside.txt", "script", secretPath, "", "test", "2026-12-29T00:00:00.000Z");
      const result = store.readAttackFile(id, Number(inserted.lastInsertRowid));
      assert.equal(result.content, "(denied or read failed)");
      assert.equal(JSON.stringify(result).includes("ROUND17_ATTACK_FILE_SECRET"), false);
    } finally {
      store.close();
    }
  });
});

class PocStore extends RedteamStore {
  constructor(root, db) {
    super(root);
    this.testDb = db;
  }
  kb() { return this.testDb; }
}

const VALID_POC_SCHEMA = `
CREATE TABLE poc (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  kind TEXT, category TEXT, cve TEXT, component TEXT, versions TEXT,
  severity TEXT, language TEXT, source TEXT, source_url TEXT,
  description TEXT, usage TEXT, content TEXT, path TEXT,
  verified INTEGER DEFAULT 0, verified_note TEXT,
  hit_count INTEGER DEFAULT 0, used_on TEXT, tags TEXT,
  engagement_id TEXT, engagement_name TEXT, asset_target TEXT,
  found_by_agent TEXT, created_by TEXT, created_at TEXT, updated_at TEXT
);`

test("POC file operations reject external reads, traversal rows and sibling-prefix deletion", async () => {
  await withTempRoot("dsh-purge-r17-poc-", async (root) => {
    const db = new DatabaseSync(":memory:");
    const store = new PocStore(root, db);
    const failures = [];
    try {
      db.exec(VALID_POC_SCHEMA);
      try { db.exec(POC_FTS_DDL); } catch { /* the private index is optional on builds without FTS5 */ }
      const pocs = store.pocsDirOf();
      mkdirSync(pocs, { recursive: true });
      const secret = "ROUND17_OUTSIDE_SECRET_DO_NOT_IMPORT";
      const outside = join(root, "outside-round17.txt");
      writeFileSync(outside, secret, "utf8");
      const count = (code) => db.prepare("SELECT COUNT(*) AS n FROM poc WHERE code = ?").get(code).n;

      for (const [label, inputPath, code] of [
        ["absolute", outside, "round17-absolute"],
        ["traversal", "../outside-round17.txt", "round17-traversal"],
      ]) {
        const result = dispatch(
          store,
          { op: "pocSave", poc: { title: `Blocked ${label}`, code, path: inputPath } },
          { onFailure: (error) => failures.push(error) },
        );
        assert.deepEqual(result, { ok: false, error: REDTEAM_OPERATION_FAILED }, label);
        assert.equal(count(code), 0, label);
        assert.equal(existsSync(join(pocs, code)), false, `${label} rejection must not create a POC directory`);
      }
      assert.equal(failures.length, 2);
      assert.ok(failures.every((error) => error.message.includes(outside) || error.message.includes("outside")));

      const inside = join(pocs, "round17-import-source.txt");
      const body = "ROUND17_ALLOWED_POC_BODY";
      writeFileSync(inside, body, "utf8");
      const saved = dispatch(store, { op: "pocSave", poc: { title: "Allowed relative import", code: "round17-inside", path: "round17-import-source.txt" } });
      assert.equal(saved.ok, true);
      assert.equal(saved.poc.content, body);
      assert.equal(saved.path.startsWith(pocs), true);
      assert.equal(readFileSync(saved.path, "utf8"), body);

      const absoluteSaved = dispatch(store, { op: "pocSave", poc: { title: "Allowed absolute import", code: "round17-inside-absolute", path: inside } });
      assert.equal(absoluteSaved.ok, true);
      assert.equal(absoluteSaved.poc.content, body);
      assert.equal(readFileSync(absoluteSaved.path, "utf8"), body);

      const updated = dispatch(store, { op: "pocUpdate", id: saved.poc.id, patch: { content: "ROUND17_UPDATED_ALLOWED_BODY" } });
      assert.equal(updated.ok, true);
      assert.equal(updated.poc.content, "ROUND17_UPDATED_ALLOWED_BODY");
      assert.equal(readFileSync(saved.path, "utf8"), "ROUND17_UPDATED_ALLOWED_BODY");

      let linked = true;
      try {
        symlinkSync(outside, join(pocs, "round17-outside-link.txt"));
      } catch (error) {
        if (!["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) throw error;
        linked = false;
      }
      if (linked) {
        const linkedResult = dispatch(
          store,
          { op: "pocSave", poc: { title: "Blocked linked import", code: "round17-linked", path: "round17-outside-link.txt" } },
          { onFailure: (error) => failures.push(error) },
        );
        assert.deepEqual(linkedResult, { ok: false, error: REDTEAM_OPERATION_FAILED });
        assert.equal(count("round17-linked"), 0);
        assert.equal(existsSync(join(pocs, "round17-linked")), false);
      }

      // Simulate a legacy or corrupted row whose code escapes pocs/. The
      // update must not overwrite an existing external file or alter the row.
      db.prepare("INSERT INTO poc(code, title, content) VALUES(?,?,?)")
        .run("../round17-write-target", "Seeded traversal row", "old persisted body");
      const writeRow = db.prepare("SELECT id FROM poc WHERE code = ?").get("../round17-write-target");
      const externalDir = resolve(pocs, "../round17-write-target");
      mkdirSync(externalDir, { recursive: true });
      const externalFile = join(externalDir, "poc.txt");
      writeFileSync(externalFile, "ROUND17_EXTERNAL_ORIGINAL", "utf8");
      const beforeUpdate = failures.length;
      const overwrite = dispatch(
        store,
        { op: "pocUpdate", id: writeRow.id, patch: { content: "ROUND17_TRAVERSAL_WRITE" } },
        { onFailure: (error) => failures.push(error) },
      );
      assert.deepEqual(overwrite, { ok: false, error: REDTEAM_OPERATION_FAILED });
      assert.equal(failures.length, beforeUpdate + 1);
      assert.equal(readFileSync(externalFile, "utf8"), "ROUND17_EXTERNAL_ORIGINAL");
      assert.equal(db.prepare("SELECT content FROM poc WHERE id = ?").get(writeRow.id).content, "old persisted body");

      // A sibling whose name starts with "pocs" passed the old string-prefix
      // deletion check. The row is still removed, but its outside files are not.
      db.prepare("INSERT INTO poc(code, title, content) VALUES(?,?,?)")
        .run("../pocs-evil/round17-victim", "Seeded sibling-prefix row", "old");
      const deleteRow = db.prepare("SELECT id FROM poc WHERE code = ?").get("../pocs-evil/round17-victim");
      const victimDir = join(root, "pocs-evil", "round17-victim");
      mkdirSync(victimDir, { recursive: true });
      const victim = join(victimDir, "round17-victim.txt");
      writeFileSync(victim, "ROUND17_VICTIM_ORIGINAL", "utf8");
      const removed = dispatch(store, { op: "pocDelete", id: deleteRow.id });
      assert.deepEqual(removed, { ok: true, id: deleteRow.id, code: "../pocs-evil/round17-victim", deleted: true, removed_files: 0 });
      assert.equal(readFileSync(victim, "utf8"), "ROUND17_VICTIM_ORIGINAL");
      assert.equal(count("../pocs-evil/round17-victim"), 0);

      // Tampered "." and empty codes resolve to the pocs root itself. Deleting
      // those rows must not remove sibling POC files at that root.
      for (const code of [".", ""]) {
        db.prepare("INSERT INTO poc(code, title, content) VALUES(?,?,?)")
          .run(code, "Seeded root-aliasing row", "old");
        const row = db.prepare("SELECT id, code FROM poc WHERE code = ?").get(code);
        const rootAlias = dispatch(store, { op: "pocDelete", id: row.id });
        assert.deepEqual(rootAlias, { ok: true, id: row.id, code, deleted: true, removed_files: 0 });
        assert.equal(existsSync(join(pocs, "round17-inside")), true);
      }

      const deleted = dispatch(store, { op: "pocDelete", id: saved.poc.id });
      assert.equal(deleted.ok, true);
      assert.ok(deleted.removed_files >= 1);
      assert.equal(existsSync(join(pocs, "round17-inside")), false);
    } finally {
      store.close();
      db.close();
    }
  });
});
