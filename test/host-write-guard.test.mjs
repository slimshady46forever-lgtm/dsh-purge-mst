import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installWebServer } from "../lib/index.js";
import {
  HOST_WRITE_PUBLIC_ERRORS,
  hostErrorLogCode,
  hostWriteFailurePayload,
  hostWriteRefusal,
  runGuardedHostWrite,
} from "../lib/host-write-guard.js";
import { REAPPLY_BUSY_TEXT, REAPPLY_LOCK_FAILED_TEXT } from "../lib/reapply-lock.js";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const lockModule = pathToFileURL(path.join(root, "lib", "maintenance-lock.js")).href;
const hostMutation = Symbol.for("dsh-purge.manual-host-mutation");
const HOST_ROUTES = ["/dsh-purge/apply", "/dsh-purge/revert", "/dsh-purge/uninstall"];

function temporaryBase(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-host-guard-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

async function withServer(t, handler) {
  const server = http.createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  return (pathname, payload) => new Promise((resolve, reject) => {
    const body = Buffer.from(payload);
    const outgoing = http.request({
      host: "127.0.0.1",
      port: address.port,
      path: pathname,
      method: "POST",
      headers: {
        authorization: "Bearer owner",
        "content-type": "application/json",
        "content-length": String(body.length),
      },
    }, (incoming) => {
      const chunks = [];
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve({ status: incoming.statusCode, headers: incoming.headers, raw, json: JSON.parse(raw) });
      });
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

function mountPluginRoutes(t, reapplyLockOptions = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-host-http-"));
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
      const authorization = request.headers.authorization;
      if (authorization === "Bearer owner") return { peer: { principal: { kind: "owner" } } };
      return { rejection: 401 };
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
    reapplyLockOptions,
  });
  t.after(() => cleanup?.());
  return routes;
}

async function startGuardHolder(t, base) {
  const script = [
    "import { acquireMaintenanceLock } from " + JSON.stringify(lockModule) + ";",
    "const guard = acquireMaintenanceLock(process.env.DSH_HOST_GUARD_TEST_BASE);",
    "process.stdout.write('READY\\n');",
    "process.stdin.once('data', () => { const warning = guard.release(); process.stdout.write(warning ? 'WARN\\n' : 'RELEASED\\n'); process.exit(warning ? 2 : 0); });",
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, DSH_HOST_GUARD_TEST_BASE: base },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = "";
  let stderr = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("second process did not acquire its guard")), 10000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.includes("READY\n")) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => {
      if (!stdout.includes("READY\n")) { clearTimeout(timer); reject(new Error(`child exited ${code}: ${stderr}`)); }
    });
  });
  return {
    async release() {
      child.stdin.write("release\n");
      const exitCode = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
      });
      assert.equal(exitCode, 0, stderr);
      assert.match(stdout, /RELEASED/);
    },
  };
}

test("host-write failures expose fixed text and sanitized diagnostic codes", () => {
  for (const [code, message] of Object.entries(HOST_WRITE_PUBLIC_ERRORS)) {
    const payload = hostWriteFailurePayload(code, { category: "test" });
    assert.deepEqual(payload, { category: "test", ok: false, code, error: message });
    assert.equal(Object.hasOwn(payload, "cause"), false);
  }
  assert.equal(Object.isFrozen(HOST_WRITE_PUBLIC_ERRORS), true);
  assert.throws(() => hostWriteFailurePayload("raw_private_error"), /unknown host-write error code/);
  assert.throws(() => hostWriteFailurePayload("toString"), /unknown host-write error code/);
  assert.equal(hostErrorLogCode({ code: "EACCES", message: "C:\\private\\secret" }), "EACCES");
  assert.equal(hostErrorLogCode({ code: "path /private/secret" }), "INTERNAL_ERROR");
  assert.equal(hostErrorLogCode("raw C:\\private\\secret"), "INTERNAL_ERROR");
  assert.equal(hostErrorLogCode(null), "INTERNAL_ERROR");
  assert.deepEqual(hostWriteRefusal({ busy: true }), {
    status: 409,
    headers: {},
    payload: { ok: false, code: "host_busy", error: REAPPLY_BUSY_TEXT },
  });
  assert.deepEqual(hostWriteRefusal({ code: "reapply_lock_failed", error: "untrusted detail" }), {
    status: 503,
    headers: { "retry-after": "1" },
    payload: { ok: false, code: "reapply_lock_failed", error: REAPPLY_LOCK_FAILED_TEXT },
  });
});

test("the guarded-write runner separates entry refusal from a settled task and release warning", async (t) => {
  const base = temporaryBase(t);
  let ran = 0;
  const refused = await runGuardedHostWrite({
    reapplyLockBase: base,
    acquireReapplyLock: () => { throw new Error("C:\\private\\lock secret"); },
  }, async () => { ran += 1; return { ok: true }; });
  assert.equal(refused.started, false);
  assert.equal(refused.rejection.code, "reapply_lock_failed");
  assert.equal(ran, 0);

  const logs = [];
  const settled = await runGuardedHostWrite({
    reapplyLockBase: base,
    acquireReapplyLock: () => ({ release: () => ({ code: "LOCK_RELEASE_FAILED", cause: "C:\\private\\secret" }) }),
    onReapplyLockWarning: (line) => logs.push(line),
  }, async () => { ran += 1; return { ok: true, result: 42 }; });
  assert.deepEqual(settled, {
    started: true,
    result: { ok: true, result: 42, lockWarning: { stage: "release", code: "LOCK_RELEASE_FAILED" } },
  });
  assert.equal(ran, 1);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /private|secret|cause/);
});

test("all three mounted host-write routes refuse a real second-process lock holder", async (t) => {
  const base = temporaryBase(t);
  const routes = mountPluginRoutes(t, { reapplyLockBase: base });
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  const holder = await startGuardHolder(t, base);
  for (const route of HOST_ROUTES) {
    const denied = await request(route, JSON.stringify({ op: "must-not-run", cleanup: [] }));
    assert.equal(denied.status, 409, route);
    assert.equal(denied.headers["cache-control"], "no-store");
    assert.equal(denied.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(denied.headers["retry-after"], undefined);
    assert.deepEqual(denied.json, { ok: false, code: "host_busy", error: REAPPLY_BUSY_TEXT });
    assert.doesNotMatch(denied.raw, /private|must-not-run|secret|[A-Za-z]:\\\\/);
    assert.equal(globalThis[hostMutation], undefined, `${route} leaves no in-process marker`);
  }
  await holder.release();

  let entered = 0;
  const following = await runGuardedHostWrite({ reapplyLockBase: base }, async () => {
    entered += 1;
    return { ok: true, result: "following request can enter" };
  });
  assert.deepEqual(following, { started: true, result: { ok: true, result: "following request can enter" } });
  assert.equal(entered, 1);
});

test("a failed acquisition returns a fixed 503 with Retry-After and no task work", async (t) => {
  let ran = 0;
  const secret = "C:\\private\\profile\\secret-token";
  const routes = mountPluginRoutes(t, {
    acquireReapplyLock: () => { ran += 1; throw new Error(secret); },
  });
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  for (const route of HOST_ROUTES) {
    const denied = await request(route, "{");
    assert.equal(denied.status, 503, route);
    assert.equal(denied.headers["cache-control"], "no-store");
    assert.equal(denied.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(denied.headers["retry-after"], "1");
    assert.deepEqual(denied.json, { ok: false, code: "reapply_lock_failed", error: REAPPLY_LOCK_FAILED_TEXT });
    assert.doesNotMatch(denied.raw, /private|profile|secret|INTERNAL_ERROR/);
    assert.equal(globalThis[hostMutation], undefined, `${route} leaves no in-process marker`);
  }
  // Each route reaches the injected acquire hook exactly once, and no handler reads its body.
  assert.equal(ran, HOST_ROUTES.length);
});

test("the existing in-process guard is preserved and never cleared by a refused second request", async (t) => {
  const routes = mountPluginRoutes(t);
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  globalThis[hostMutation] = true;
  t.after(() => { delete globalThis[hostMutation]; });
  for (const route of HOST_ROUTES) {
    const denied = await request(route, "{}");
    assert.equal(denied.status, 409, route);
    assert.deepEqual(denied.json, { ok: false, code: "host_busy", error: REAPPLY_BUSY_TEXT });
    assert.equal(globalThis[hostMutation], true, `${route} does not release work owned by the first request`);
  }
});

test("unexpected host-write errors are mapped to public codes, not raw exception text", () => {
  const source = fs.readFileSync(path.join(root, "lib", "index.js"), "utf8");
  const start = source.indexOf('path: "/dsh-purge/apply"');
  const end = source.indexOf('path: "/dsh-purge/drill-grant"', start);
  assert.ok(start > 0 && end > start);
  const hostRoutes = source.slice(start, end);
  for (const code of ["host_locate_failed", "host_not_found", "prompt_update_failed", "cli_repair_failed", "apply_failed", "revert_failed", "uninstall_failed"]) {
    assert.match(hostRoutes, new RegExp(`hostWriteFailurePayload\\(["']${code}["']`));
  }
  for (const forbidden of [/String\s*\(\s*e\b/, /e\.message/, /result\.reason\s*\|\|/, /sendJson\([^;]*\{[^}]*error:\s*e\b/]) {
    assert.doesNotMatch(hostRoutes, forbidden);
  }
});
