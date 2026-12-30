import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { installWebServer } from "../lib/index.js";
import { logAudit } from "../lib/audit.js";
import { drillGrantPath } from "../lib/drill-grant.js";
import { HTTP_OPERATION_PUBLIC_ERRORS } from "../lib/http-public-errors.js";

function temporaryBase(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-host-guard-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

function mountPluginRoutes(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-host-controls-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const routes = new Map();
  let cleanup = null;
  const connection = {
    trustedHosts: [],
    admit(request) {
      return request.headers.authorization === "Bearer owner"
        ? { peer: { principal: { kind: "owner" } } }
        : { rejection: 401 };
    },
  };
  const host = {
    connection,
    webServer: {
      host: "127.0.0.1",
      protocol: "http:",
      register(spec) {
        routes.set(spec.path, spec.handler);
        return () => { routes.delete(spec.path); };
      },
    },
    effect(fn) {
      cleanup = fn();
      return cleanup;
    },
  };
  const ctx = {
    connection,
    get(name) {
      if (name === "connection") return connection;
      if (name === "webServer") return host.webServer;
      return undefined;
    },
    inject(names, callback) {
      if (names.includes("webServer")) callback(host);
    },
  };
  installWebServer(ctx, { enabled: true }, { commands: [] }, {
    hooksAttached: true,
    steeringAttached: true,
    guardAttached: true,
    coordinator: {},
    reapplyLockOptions: { reapplyLockBase: temporaryBase(t) },
  });
  t.after(() => cleanup?.());
  return { home, routes };
}

async function openLoopback(t, routes) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const rejections = [];
  const server = http.createServer((incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) {
      response.writeHead(404);
      response.end();
      return;
    }
    // Model a host that does not adopt a handler's rejected promise. The plugin
    // route must settle its own response even when reading or writing fails.
    Promise.resolve(route(incoming, response)).catch((error) => {
      rejections.push(error);
      response.destroy();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    agent.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const port = server.address().port;
  const request = (pathname, method = "GET") => new Promise((resolve, reject) => {
    const outgoing = http.request({
      host: "127.0.0.1",
      port,
      path: pathname,
      method,
      agent,
      headers: { authorization: "Bearer owner" },
      signal: AbortSignal.timeout(5000),
    }, (incoming) => {
      const chunks = [];
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(raw); } catch { /* retain raw for malformed responses */ }
        resolve({ status: incoming.statusCode, headers: incoming.headers, raw, json, reusedSocket: outgoing.reusedSocket });
      });
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
  return { rejections, request };
}

test("audit route serves recent rows and keeps its read-only method contract", async (t) => {
  const { home, routes } = mountPluginRoutes(t);
  const client = await openLoopback(t, routes);
  const empty = await client.request("/dsh-purge/audit");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, { ok: true, entries: [] });

  assert.equal(logAudit("first", { marker: "one" }, home), true);
  assert.equal(logAudit("second", { marker: "two" }, home), true);
  assert.equal(logAudit("third", { marker: "three" }, home), true);
  const recent = await client.request("/dsh-purge/audit?limit=2");
  assert.equal(recent.status, 200);
  assert.equal(recent.json.ok, true);
  assert.deepEqual(recent.json.entries.map((entry) => entry.event), ["third", "second"]);
  assert.equal(recent.reusedSocket, true);
  assert.deepEqual(client.rejections, []);

  const before = fs.readFileSync(path.join(home, "dsh-purge-community", "audit.jsonl"), "utf8");
  const refused = await client.request("/dsh-purge/audit", "POST");
  assert.equal(refused.status, 405);
  assert.equal(refused.headers.allow, "GET");
  assert.equal(refused.raw, "");
  assert.equal(fs.readFileSync(path.join(home, "dsh-purge-community", "audit.jsonl"), "utf8"), before);
});

test("audit read failures return fixed JSON and leave the keep-alive queue usable", async (t) => {
  const { home, routes } = mountPluginRoutes(t);
  const auditDir = path.join(home, "dsh-purge-community");
  const auditFile = path.join(auditDir, "audit.jsonl");
  fs.mkdirSync(auditFile, { recursive: true });
  const client = await openLoopback(t, routes);
  const failed = await client.request("/dsh-purge/audit");
  assert.equal(failed.status, 500);
  assert.deepEqual(failed.json, { ok: false, code: "audit_read_failed", error: HTTP_OPERATION_PUBLIC_ERRORS.audit_read_failed });
  assert.doesNotMatch(failed.raw, /Audit log reading failed|EISDIR|dsh-purge-host-controls/);
  assert.ok(!failed.raw.includes(home));
  assert.deepEqual(client.rejections, []);

  fs.rmSync(auditFile, { recursive: true, force: true });
  const recovered = await client.request("/dsh-purge/audit");
  assert.equal(recovered.status, 200);
  assert.deepEqual(recovered.json, { ok: true, entries: [] });
  assert.equal(recovered.reusedSocket, true);

  const outside = path.join(home, "outside.jsonl");
  fs.writeFileSync(outside, `${JSON.stringify({ event: "outside-secret" })}\n`, "utf8");
  fs.linkSync(outside, auditFile);
  const linked = await client.request("/dsh-purge/audit");
  assert.equal(linked.status, 500);
  assert.deepEqual(linked.json, { ok: false, code: "audit_read_failed", error: HTTP_OPERATION_PUBLIC_ERRORS.audit_read_failed });
  assert.doesNotMatch(linked.raw, /outside-secret|Audit log reading failed/);
  assert.equal(fs.readFileSync(outside, "utf8"), `${JSON.stringify({ event: "outside-secret" })}\n`);
  assert.deepEqual(client.rejections, []);
});

test("drill-grant keeps its response shape, replaces existing bytes and refuses other methods", async (t) => {
  const { home, routes } = mountPluginRoutes(t);
  const client = await openLoopback(t, routes);
  const file = drillGrantPath(home);
  const expected = { ok: true, granted: true, path: file, at: null, forced: true };
  assert.deepEqual((await client.request("/dsh-purge/drill-grant")).json, expected);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ granted: false, marker: "old" }), "utf8");
  const written = await client.request("/dsh-purge/drill-grant", "POST");
  assert.equal(written.status, 200);
  assert.deepEqual(written.json, expected);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.granted, true);
  assert.ok(!Number.isNaN(Date.parse(stored.at)));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["drill-grant.json"]);

  const before = fs.readFileSync(file, "utf8");
  const refused = await client.request("/dsh-purge/drill-grant", "PUT");
  assert.equal(refused.status, 405);
  assert.equal(refused.headers.allow, "GET, POST");
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(client.rejections, []);
});

test("drill-grant failures return fixed JSON without deleting blockers or leaving staging files", async (t) => {
  const { home, routes } = mountPluginRoutes(t);
  const client = await openLoopback(t, routes);
  const directory = path.join(home, "dsh-purge");
  const file = drillGrantPath(home);
  const expected = { ok: false, code: "drill_grant_update_failed", error: HTTP_OPERATION_PUBLIC_ERRORS.drill_grant_update_failed };
  fs.writeFileSync(directory, "not a directory", "utf8");
  const blockedParent = await client.request("/dsh-purge/drill-grant", "POST");
  assert.equal(blockedParent.status, 500);
  assert.deepEqual(blockedParent.json, expected);
  assert.doesNotMatch(blockedParent.raw, /EEXIST|drill-grant|dsh-purge-host-controls/);
  assert.ok(!blockedParent.raw.includes(home));
  assert.equal(fs.readFileSync(directory, "utf8"), "not a directory");
  assert.deepEqual(client.rejections, []);

  fs.rmSync(directory, { force: true });
  fs.mkdirSync(file, { recursive: true });
  fs.writeFileSync(path.join(file, "sentinel.txt"), "keep", "utf8");
  const blockedTarget = await client.request("/dsh-purge/drill-grant", "POST");
  assert.equal(blockedTarget.status, 500);
  assert.deepEqual(blockedTarget.json, expected);
  assert.ok(!blockedTarget.raw.includes(home));
  assert.equal(blockedTarget.reusedSocket, true);
  assert.deepEqual(fs.readdirSync(directory), ["drill-grant.json"]);
  assert.equal(fs.readFileSync(path.join(file, "sentinel.txt"), "utf8"), "keep");
  assert.deepEqual(client.rejections, []);

  fs.rmSync(file, { recursive: true, force: true });
  const recovered = await client.request("/dsh-purge/drill-grant", "POST");
  assert.equal(recovered.status, 200);
  assert.equal(recovered.json.ok, true);
  assert.equal(recovered.reusedSocket, true);
  assert.deepEqual(fs.readdirSync(directory), ["drill-grant.json"]);
  assert.deepEqual(client.rejections, []);
});
