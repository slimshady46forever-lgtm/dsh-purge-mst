import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RedteamStore, dispatch } from "../lib/redteam/store-core.js";
import { REDTEAM_OPERATION_FAILED, isPublicRedteamError } from "../lib/redteam/public-errors.js";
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

test("a fresh knowledge base supports the complete POC lifecycle through the real HTTP API", async (t) => {
  await withTempRoot("dsh-purge-r18-kb-", async (root) => {
    const store = new RedteamStore(root);
    const warnings = [];
    const originalWarn = console.warn;
    try {
      console.warn = (...args) => warnings.push(args.join(" "));
      const engagement = store.openEngagement("Round18 Knowledge", ["lab.example"], { bindCurrent: false });
      await withStoreServer(t, store, async ({ port }) => {
        const call = async (payload) => {
          const reply = await postJson(port, payload);
          assert.equal(reply.status, 200, reply.raw);
          return reply.json;
        };

        const saved = await call({
          op: "pocSave",
          poc: {
            title: "Weblogic T3 deserialization hoverturbine",
            code: "round18-weblogic-t3",
            kind: "poc",
            category: "deserialization",
            cve: "CVE-2020-2551",
            component: "Weblogic",
            versions: "10.3.6",
            severity: "critical",
            language: "python",
            source: "self",
            source_url: "https://example.invalid/advisory",
            description: "hoverturbine probe with a unique full-text term",
            usage: "python exploit.py --target HOST",
            content: "print('round18 original body')\n",
            filename: "exploit.py",
            verified: true,
            verified_note: "verified against the local fixture",
            engagement_id: engagement.id,
            engagement_name: engagement.name,
            asset_target: "lab.example:7001",
            found_by_agent: "exploit",
            tags: "java,deserialization,rce",
            created_by: "round18-test",
          },
        });
        assert.equal(saved.ok, true, JSON.stringify(saved));
        assert.equal(saved.created, true);
        const id = saved.poc.id;
        assert.equal(typeof id, "number");
        assert.equal(saved.poc.kind, "poc");
        assert.equal(saved.poc.verified, 1);
        assert.equal(saved.poc.hit_count, 0);
        assert.equal(saved.path, join(root, "pocs", "round18-weblogic-t3", "exploit.py"));
        assert.equal(readFileSync(saved.path, "utf8"), "print('round18 original body')\n");

        const fetched = await call({ op: "pocGet", id });
        assert.equal(fetched.ok, true);
        assert.equal(fetched.code, "round18-weblogic-t3");
        assert.equal(fetched.content, "print('round18 original body')\n");
        assert.equal(fetched.component, "Weblogic");
        assert.equal(fetched.engagement_name, engagement.name);
        assert.equal((await call({ op: "pocGet", code: "round18-weblogic-t3" })).id, id);

        const searched = await call({ op: "pocSearch", q: "hoverturbine", category: "deserialization", engagement: engagement.id, verified: true });
        assert.equal(searched.ok, true);
        assert.deepEqual(searched.items.map((row) => row.id), [id]);
        assert.equal(searched.stats.total, 1);
        assert.equal(searched.stats.verified, 1);
        assert.equal(searched.items[0].has_content, 1);

        const listed = await call({ op: "pocList", component: "Weblogic", verified: true });
        assert.deepEqual(listed.items.map((row) => row.id), [id]);
        assert.equal(listed.items[0].content, undefined);

        const updated = await call({
          op: "pocUpdate",
          id,
          patch: {
            verified: false,
            verified_note: "needs a second check",
            tags: "java,deserialization,round18",
            content: "print('round18 updated body')\n",
          },
        });
        assert.equal(updated.ok, true);
        assert.equal(updated.poc.verified, 0);
        assert.equal(updated.poc.verified_note, "needs a second check");
        assert.equal(updated.poc.tags, "java,deserialization,round18");
        assert.equal(updated.poc.content, "print('round18 updated body')\n");
        assert.equal(readFileSync(saved.path, "utf8"), "print('round18 updated body')\n");
        assert.deepEqual((await call({ op: "pocSearch", q: "hoverturbine", verified: true })).items, []);

        const used = await call({ op: "pocUse", id, used_on: "round18 reuse fixture" });
        assert.deepEqual(used, { ok: true, id, code: "round18-weblogic-t3", hit_count: 1 });
        const afterUse = await call({ op: "pocGet", id });
        assert.equal(afterUse.hit_count, 1);
        assert.equal(afterUse.used_on, "round18 reuse fixture");

        const stats = await call({ op: "pocStats" });
        assert.equal(stats.ok, true);
        assert.equal(stats.stats.total, 1);
        assert.equal(stats.stats.verified, 0);
        assert.equal(stats.stats.reused, 1);
        assert.equal(stats.stats.byCategory.find((entry) => entry.code === "deserialization").n, 1);
        assert.deepEqual(stats.stats.byEngagement.map((entry) => [entry.engagement, entry.n]), [[engagement.name, 1]]);

        const deleted = await call({ op: "pocDelete", id });
        assert.equal(deleted.ok, true);
        assert.equal(deleted.deleted, true);
        assert.ok(deleted.removed_files >= 1);
        assert.equal(existsSync(join(root, "pocs", "round18-weblogic-t3")), false);
        assert.deepEqual(await call({ op: "pocGet", id }), { ok: false, error: `poc not found: ${id}` });
        assert.deepEqual((await call({ op: "pocSearch", q: "hoverturbine" })).items, []);
        assert.equal((await call({ op: "pocStats" })).stats.total, 0);
      });
      assert.deepEqual(warnings, []);
    } finally {
      console.warn = originalWarn;
      store.close();
    }
  });
});

test("an empty SQLite file initializes with the knowledge schema", async () => {
  await withTempRoot("dsh-purge-r18-empty-", async (root) => {
    const file = join(root, "knowledge.db");
    const empty = new DatabaseSync(file);
    empty.close();
    const store = new RedteamStore(root);
    try {
      const stats = store.pocStats();
      assert.equal(stats.total, 0);
      assert.equal(stats.verified, 0);
      assert.deepEqual(store.searchPocs(), []);
      const columns = store.kb().prepare("PRAGMA table_info(poc)").all().map((row) => row.name);
      assert.equal(columns.length, 28);
      assert.ok(columns.includes("engagement_name"));
      assert.ok(columns.includes("updated_at"));
    } finally {
      store.close();
    }
  });
});

test("a legacy POC table migrates in place, keeps its rows and infers their category", async () => {
  await withTempRoot("dsh-purge-r18-legacy-", async (root) => {
    const file = join(root, "knowledge.db");
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE poc (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        kind TEXT DEFAULT 'poc',
        cve TEXT, component TEXT, versions TEXT, severity TEXT, language TEXT,
        source TEXT DEFAULT 'self', source_url TEXT, description TEXT, usage TEXT,
        content TEXT, path TEXT, verified INTEGER DEFAULT 0, verified_note TEXT,
        hit_count INTEGER DEFAULT 0, used_on TEXT, tags TEXT, created_by TEXT,
        created_at TEXT, updated_at TEXT
      );
      INSERT INTO poc(code, title, component, language, content, created_at, updated_at)
      VALUES('legacy-shiro', 'Apache Shiro deserialization fixture', 'Shiro', 'java', 'legacy inline body', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:01.000Z');
    `);
    old.close();

    const store = new RedteamStore(root);
    try {
      const db = store.kb();
      const columns = db.prepare("PRAGMA table_info(poc)").all().map((row) => row.name);
      for (const added of ["category", "engagement_id", "engagement_name", "asset_target", "found_by_agent"]) {
        assert.ok(columns.includes(added), `migration adds ${added}`);
      }
      const indexes = db.prepare("PRAGMA index_list(poc)").all().map((row) => row.name);
      assert.ok(indexes.includes("ix_poc_category"));
      assert.ok(indexes.includes("ix_poc_engagement"));
      const legacy = store.searchPocs({ q: "Shiro" });
      assert.equal(legacy.length, 1);
      assert.equal(legacy[0].code, "legacy-shiro");
      assert.equal(legacy[0].category, "deserialization");
      assert.equal(legacy[0].content_bytes, "legacy inline body".length);
      assert.equal(store.getPoc("legacy-shiro").content, "legacy inline body");

      const saved = store.savePoc({ title: "New knowledge after migration", code: "round18-after-legacy", content: "new inline body" });
      assert.equal(saved.created, true);
      assert.equal(store.pocStats().total, 2);
    } finally {
      store.close();
    }

    const reopened = new RedteamStore(root);
    try {
      assert.equal(reopened.pocStats().total, 2, "migration is idempotent across reopen");
      assert.equal(reopened.getPoc("legacy-shiro").category, "deserialization");
    } finally {
      reopened.close();
    }
  });
});

test("incompatible existing knowledge tables fail closed without becoming public errors", async () => {
  await withTempRoot("dsh-purge-r18-incompatible-", async (root) => {
    const file = join(root, "knowledge.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE poc (id INTEGER PRIMARY KEY, code TEXT, title TEXT, kind TEXT, cve TEXT, component TEXT, verified INTEGER); INSERT INTO poc VALUES(1, 'keep-me', 'Operator data', 'poc', '', '', 0);");
    old.close();

    const store = new RedteamStore(root);
    const failures = [];
    try {
      const result = dispatch(store, { op: "pocStats" }, { onFailure: (error) => failures.push(error) });
      assert.deepEqual(result, { ok: false, error: REDTEAM_OPERATION_FAILED });
      assert.equal(failures.length, 1);
      assert.equal(isPublicRedteamError(failures[0]), false);
      assert.match(failures[0].message, /knowledge base schema is incompatible; missing columns:/);
      assert.match(failures[0].message, /updated_at/);
      assert.equal(existsSync(file), true);
      assert.deepEqual(dispatch(store, { op: "pocStats" }), { ok: false, error: REDTEAM_OPERATION_FAILED });
    } finally {
      store.close();
    }

    const inspect = new DatabaseSync(file, { readOnly: true });
    try {
      assert.deepEqual(inspect.prepare("SELECT id, code, title FROM poc").all().map((row) => ({ ...row })), [{ id: 1, code: "keep-me", title: "Operator data" }]);
      assert.deepEqual(inspect.prepare("PRAGMA table_info(poc)").all().map((row) => row.name), ["id", "code", "title", "kind", "cve", "component", "verified"]);
      assert.deepEqual(inspect.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((row) => ({ ...row })), [{ type: "table", name: "poc" }]);
    } finally {
      inspect.close();
    }
  });
});

test("POC statistics merge equivalent categories and group provenance without dropping names", async () => {
  await withTempRoot("dsh-purge-r18-stats-", async (root) => {
    const store = new RedteamStore(root);
    try {
      const db = store.kb();
      const insert = db.prepare(`INSERT INTO poc(code, title, category, verified, engagement_name, engagement_id, created_at, hit_count)
        VALUES(?,?,?,?,?,?,?,?)`);
      insert.run("stats-null", "Null category", null, 1, "Alpha", "eng-a", "2026-01-01T00:00:00.000Z", 1);
      insert.run("stats-empty", "Empty category", "", 1, "", "eng-b", "2026-01-03T00:00:00.000Z", 2);
      insert.run("stats-other", "Explicit other", "other", 0, null, null, "2026-01-02T00:00:00.000Z", 0);
      const stats = store.pocStats();
      assert.equal(stats.total, 3);
      assert.equal(stats.verified, 2);
      assert.equal(stats.reused, 3);
      assert.equal(stats.uncategorized, 3);
      const other = stats.byCategory.find((entry) => entry.code === "other");
      assert.equal(other.n, 3, "NULL, empty and explicit other are one bucket");
      assert.equal(other.verified, 2);
      assert.equal(stats.byCategory.filter((entry) => entry.code === "other").length, 1);
      assert.deepEqual(stats.byEngagement.map((entry) => ({ ...entry })), [
        { engagement: "eng-b", n: 1, last: "2026-01-03T00:00:00.000Z" },
        { engagement: "(unmarked source target)", n: 1, last: "2026-01-02T00:00:00.000Z" },
        { engagement: "Alpha", n: 1, last: "2026-01-01T00:00:00.000Z" },
      ]);
      assert.equal(store.searchPocs({ limit: -5 }).length, 1, "negative limits are clamped to one row");
      assert.equal(store.searchPocs({ limit: 1.9 }).length, 1, "fractional limits are floored");
      assert.equal(store.searchPocs({ limit: 0.5 }).length, 1, "positive fractions below one clamp to one row");
      assert.equal(store.searchPocs({ limit: 5001 }).length, 3);
    } finally {
      store.close();
    }
  });
});

test("POC CRUD works with the FTS5 fallback enabled in a fresh child process", async () => {
  await withTempRoot("dsh-purge-r18-nofts-", async (root) => {
    const script = `
      import assert from "node:assert/strict";
      const { RedteamStore } = await import(${JSON.stringify(new URL("../lib/redteam/store-core.js", import.meta.url).href)});
      const store = new RedteamStore(process.argv[1]);
      try {
        const saved = store.savePoc({ title: "Hoverturbine fallback fixture", code: "round18-fallback", content: "fallback body" });
        assert.equal(saved.created, true);
        assert.deepEqual(store.searchPocs({ q: "hoverturbine" }).map((row) => row.code), ["round18-fallback"]);
        const updated = store.updatePoc(saved.poc.id, { verified: true, verified_note: "fallback verified" });
        assert.equal(updated.verified, 1);
        assert.equal(store.markPocUsed(saved.poc.id, "local fixture").hit_count, 1);
        assert.equal(store.pocStats().verified, 1);
        const deleted = store.deletePoc(saved.poc.id);
        assert.equal(deleted.ok, true);
        assert.ok(deleted.removed_files >= 1);
        assert.deepEqual(store.searchPocs({ q: "hoverturbine" }), []);
        assert.equal(store.pocStats().total, 0);
      } finally {
        store.close();
      }
      process.stdout.write("fallback-ok");
    `;
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script, root], {
      cwd: process.cwd(),
      env: { ...process.env, REDTEAM_NO_FTS5: "1" },
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(output, "fallback-ok");
  });
});
