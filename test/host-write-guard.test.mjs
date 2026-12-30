import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { apply, installWebServer } from "../lib/index.js";
import { apply as applyRedteamUi } from "../lib/redteam/ui.js";
import {
  HOST_WRITE_PUBLIC_ERRORS,
  hostErrorLogCode,
  hostWriteFailurePayload,
  hostWriteRefusal,
  publicUninstallResult,
  runGuardedHostWrite,
  sendUninstallJsonResponse,
} from "../lib/host-write-guard.js";
import {
  HTTP_OPERATION_PUBLIC_ERRORS,
  HttpInputError,
  publicHttpInputFailure,
  publicOperationFailurePayload,
  publicRestartResult,
} from "../lib/http-public-errors.js";
import { markConnectionClosing } from "../lib/http-response.js";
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
  return (pathname, payload, options = {}) => new Promise((resolve, reject) => {
    const body = Buffer.from(payload);
    const outgoing = http.request({
      host: "127.0.0.1",
      port: address.port,
      path: pathname,
      method: "POST",
      ...(options.agent ? { agent: options.agent } : {}),
      headers: {
        authorization: "Bearer owner",
        "content-type": "application/json",
        "content-length": String(body.length),
      },
    }, (incoming) => {
      const chunks = [];
      const remotePort = incoming.socket?.remotePort ?? null;
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(raw); } catch { /* non-JSON and empty responses remain inspectable */ }
        resolve({
          status: incoming.statusCode,
          headers: incoming.headers,
          raw,
          json,
          reusedSocket: Boolean(outgoing.reusedSocket),
          remotePort,
        });
      });
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

function mountPluginRoutes(t, reapplyLockOptions, { withRedteam = false, redteam = {} } = {}) {
  const guardOptions = reapplyLockOptions ?? { reapplyLockBase: temporaryBase(t) };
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
  let admitCalls = 0;
  const connection = {
    trustedHosts: [],
    admit(request) {
      admitCalls += 1;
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
    reapplyLockOptions: guardOptions,
  });
  if (withRedteam) {
    applyRedteamUi({
      __dshpEnvAdaptPreStep: true,
      redteam,
      webServer: host.webServer,
      effect(fn) { return fn(); },
      get(name) {
        if (name === "connection") return connection;
        if (name === "webServer") return host.webServer;
        return undefined;
      },
    });
  }
  t.after(() => cleanup?.());
  routes.admitCalls = () => admitCalls;
  return routes;
}

async function rawRoutesExchange(t, routes, payload, timeoutMs = 10000) {
  const server = http.createServer((incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return Promise.resolve(route(incoming, response)).catch(() => response.destroy());
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  }));
  const port = server.address().port;
  return new Promise((resolve, reject) => {
    let raw = "";
    let socketError = null;
    const socket = net.connect({ host: "127.0.0.1", port });
    t.after(() => socket.destroy());
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`raw exchange timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    socket.once("connect", () => socket.write(payload(port)));
    socket.on("data", (chunk) => { raw += chunk.toString("latin1"); });
    socket.on("error", (error) => { socketError = error; });
    socket.once("close", () => {
      clearTimeout(timer);
      resolve({ raw, socketError, port });
    });
  });
}

function mountCommunityRoute(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-community-http-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const routes = new Map();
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
    effect(fn) { return fn(); },
  };
  const ctx = {
    connection,
    get(name) {
      if (name === "connection") return connection;
      if (name === "webServer") return host.webServer;
      return undefined;
    },
    inject(names, callback) {
      if (names.includes("webServer")) return callback(host);
      return undefined;
    },
    effect(fn) { return fn(); },
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  try { apply(ctx, { enabled: false }); } finally { console.warn = originalWarn; }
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
    reapplyLockBase: temporaryBase(t),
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

test("uninstall responses project a fixed summary and never serialize detailed report errors", () => {
  const privateText = "C:\\private\\profile\\cleanup: EACCES token=secret";
  const raw = {
    ok: false,
    applied: true,
    reverted: true,
    needRestart: true,
    cleanup: ["C:\\private\\profile\\purge"],
    patches: { errors: [["C:\\private\\host.js", "EACCES secret"]] },
    errors: [privateText, `remove override: ${privateText}`],
  };
  const failed = publicUninstallResult(raw, { surface: "desktop", fullApp: true, note: "must not appear" });
  assert.deepEqual(failed, {
    ok: false,
    code: "uninstall_failed",
    error: HOST_WRITE_PUBLIC_ERRORS.uninstall_failed,
    applied: true,
    reverted: true,
    needRestart: false,
    error_count: 2,
    errors: [
      "An uninstall step reported a problem. Check local diagnostics before retrying.",
      "An uninstall step reported a problem. Check local diagnostics before retrying.",
    ],
    surface: "desktop",
    fullApp: true,
  });
  assert.doesNotMatch(JSON.stringify(failed), /private|profile|EACCES|secret|must not|cleanup|patches/);

  // A report can still say ok before its deferred cleanup records an issue.
  const partial = publicUninstallResult({ ok: true, applied: true, needRestart: true, errors: [privateText] }, {
    surface: "web",
    fullApp: false,
    note: "Restart the host when ready.",
  });
  assert.deepEqual(partial, {
    ok: true,
    applied: true,
    reverted: false,
    needRestart: true,
    error_count: 1,
    errors: ["An uninstall step reported a problem. Check local diagnostics before retrying."],
    surface: "web",
    fullApp: false,
    note: "Restart the host when ready.",
  });
  assert.doesNotMatch(JSON.stringify(partial), /private|profile|EACCES|secret/);

  const clean = publicUninstallResult({ ok: true, applied: false, reverted: false, needRestart: true, errors: [] }, { surface: "web", note: "Done." });
  assert.deepEqual(clean.errors, []);
  assert.equal(clean.error_count, 0);
  assert.equal(clean.note, "Done.");
});

test("operation failures use a frozen public mapping and input errors ignore mutable exception text", () => {
  assert.equal(Object.isFrozen(HTTP_OPERATION_PUBLIC_ERRORS), true);
  for (const [code, message] of Object.entries(HTTP_OPERATION_PUBLIC_ERRORS)) {
    assert.deepEqual(publicOperationFailurePayload(code, { category: "test" }), { category: "test", ok: false, code, error: message });
    assert.match(message, /^[A-Z].*[.]$/);
  }
  assert.throws(() => publicOperationFailurePayload("raw_private_error"), /unknown operation error code/);
  assert.throws(() => publicOperationFailurePayload("toString"), /unknown operation error code/);
  const invalid = new HttpInputError("invalid_json");
  invalid.message = "C:\\private\\secret";
  invalid.status = 200;
  assert.deepEqual(publicHttpInputFailure(invalid), {
    status: 400,
    payload: { ok: false, code: "invalid_json", error: "Request body must be valid JSON." },
  });
  const oversized = publicHttpInputFailure(new HttpInputError("request_too_large"));
  assert.equal(oversized.status, 413);
  assert.deepEqual(oversized.payload, { ok: false, code: "request_too_large", error: "Request body is too large." });
  const nonObject = publicHttpInputFailure(new HttpInputError("json_object_required"));
  assert.equal(nonObject.status, 400);
  assert.deepEqual(nonObject.payload, { ok: false, code: "json_object_required", error: "Request body must be a JSON object." });
  invalid.code = "made_up";
  assert.equal(publicHttpInputFailure(invalid), null);
  assert.equal(publicHttpInputFailure(new Error("C:\\private\\secret")), null);
  assert.throws(() => new HttpInputError("raw_input"), /unknown HTTP input error code/);
});

test("restart protocol flags survive while planner error and note text stay private", () => {
  const privateText = "C:\\private\\profile\\secret EACCES spawn helper.exe";
  const failed = publicRestartResult({ restarting: false, error: privateText, note: privateText });
  assert.deepEqual(failed, {
    ok: false,
    restarting: false,
    already: false,
    manualQuit: false,
    handoff: null,
    needsFullQuit: false,
    error: HTTP_OPERATION_PUBLIC_ERRORS.restart_failed,
    note: HTTP_OPERATION_PUBLIC_ERRORS.restart_failed,
  });
  assert.doesNotMatch(JSON.stringify(failed), /private|profile|secret|EACCES|helper\.exe/);
  const restarting = publicRestartResult({ restarting: true, asarSwap: true });
  assert.deepEqual(restarting, {
    ok: true, restarting: true, already: false, manualQuit: false, handoff: null,
    needsFullQuit: true, error: undefined, note: "Restarting.",
  });
  const handoff = { token: "protocol-status", phase: "moving" };
  const manual = publicRestartResult({ restarting: false, asarSwap: true, manualQuit: true, handoff });
  assert.equal(manual.ok, true);
  assert.equal(manual.restarting, false);
  assert.equal(manual.manualQuit, true);
  assert.equal(manual.needsFullQuit, true);
  assert.equal(manual.handoff, handoff);
  assert.match(manual.note, /^Please exit the DSH/);
  assert.deepEqual(publicRestartResult(null), {
    ok: true, restarting: false, already: false, manualQuit: false, handoff: null,
    needsFullQuit: false, error: undefined, note: undefined,
  });
});

test("all other authenticated route failures are wired to the public operation mapping", () => {
  const source = fs.readFileSync(path.join(root, "lib", "index.js"), "utf8");
  for (const code of Object.keys(HTTP_OPERATION_PUBLIC_ERRORS)) {
    assert.ok(source.includes(`"${code}"`), `${code} is not wired into a route`);
  }
  assert.doesNotMatch(source, /sendJson\(response,\s*(?:400|500),\s*\{\s*ok:\s*false,\s*error:\s*(?:e\b|error\b|String\()/);
  assert.doesNotMatch(source, /error:\s*String\(e(?:\.message)?\s*(?:\|\||&&)/);
  assert.match(source, /new HttpInputError\("request_too_large"\)/);
  assert.match(source, /new HttpInputError\("invalid_json"\)/);
  assert.match(source, /sendUninstallJsonResponse\(\{\s*response,\s*result,/);
  assert.match(source, /const restart = publicRestartResult\(planned\)/);
  assert.doesNotMatch(source, /restartError|error: ready\.error/);
});

test("malformed JSON stays a fixed 400 across body-reading routes and invalid maintenance ops are explicit", async (t) => {
  const routes = mountPluginRoutes(t);
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  const routesReadingJson = [
    "/dsh-purge/inject-config", "/dsh-purge/hooks-deny", "/dsh-purge/override",
    "/dsh-purge/own-servers", "/dsh-purge/rewind", "/dsh-purge/update",
    "/dsh-purge/apply", "/dsh-purge/rules", "/dsh-purge/skills",
  ];
  const privateBody = '{"token":"C:\\\\private\\\\secret",';
  for (const pathname of routesReadingJson) {
    assert.ok(routes.has(pathname), `${pathname} is mounted`);
    const response = await request(pathname, privateBody);
    assert.equal(response.status, 400, `${pathname}: ${response.status} ${response.raw}`);
    assert.deepEqual(response.json, { ok: false, code: "invalid_json", error: "Request body must be valid JSON." }, pathname);
    assert.doesNotMatch(response.raw, /private|secret|token|Unexpected|position/i, pathname);
  }
  const source = fs.readFileSync(path.join(root, "lib", "index.js"), "utf8");
  assert.match(source, /else throw new HttpInputError\("maintenance_operation_invalid"\)/);
  assert.doesNotMatch(source, /Maintenance operation invalid|error:e\.message/);
  assert.match(source, /sendRouteFailure\(response, "rules", "rules_request_failed", e\)/);
  assert.match(source, /sendRouteFailure\(response, "skills", "skills_request_failed", e\)/);
});

test("mounted skills import returns a fixed server failure for an invalid folder name and accepts a portable tree", async (t) => {
  const routes = mountPluginRoutes(t);
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  const valid = "---\nname: round20-http-tree\ndescription: mounted folder import sentinel\n---\nROUND20_HTTP_BODY\n";
  const rejected = await request("/dsh-purge/skills", JSON.stringify({
    op: "import",
    files: [{ path: "./SKILL.md", content: valid }, { path: "a*b.md", content: "ROUND20_PRIVATE_BODY" }],
  }));
  assert.equal(rejected.status, 500, rejected.raw);
  assert.deepEqual(rejected.json, {
    ok: false,
    code: "skills_request_failed",
    error: "The skills request did not finish. Check local diagnostics before retrying.",
  });
  assert.doesNotMatch(rejected.raw, /ROUND20_PRIVATE_BODY|dshp-skill|ENOENT|a\*b\.md|Invalid folder path|\/skills(?:\/|\\)/i);

  const before = await request("/dsh-purge/skills", JSON.stringify({ op: "status" }));
  assert.equal(before.status, 200, before.raw);
  assert.deepEqual(before.json.skills.filter((item) => item.id === "round20-http-tree"), []);

  const accepted = await request("/dsh-purge/skills", JSON.stringify({
    op: "import",
    files: [{ path: "./SKILL.md", content: valid }, { path: "notes..v2.md", content: "ROUND20_PORTABLE_NOTE" }],
  }));
  assert.equal(accepted.status, 200, accepted.raw);
  assert.equal(accepted.json.ok, true);
  assert.equal(accepted.json.imported.length, 1);
  assert.equal(accepted.json.imported[0].id, "round20-http-tree");
});

test("the outer community handler returns fixed input failures without a ReferenceError", async (t) => {
  const routes = mountCommunityRoute(t);
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url));
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  const malformed = await request("/dsh-purge/community", '{"token":"C:\\\\private\\\\secret",');
  assert.equal(malformed.status, 400, malformed.raw);
  assert.deepEqual(malformed.json, { ok: false, code: "invalid_json", error: "Request body must be valid JSON." });
  const unsupported = await request("/dsh-purge/community", JSON.stringify({ op: "C:\\private\\secret" }));
  assert.equal(unsupported.status, 400, unsupported.raw);
  assert.deepEqual(unsupported.json, {
    ok: false,
    code: "maintenance_operation_invalid",
    error: "The maintenance operation is not supported.",
  });
  assert.doesNotMatch(malformed.raw + unsupported.raw, /private|secret|token|ReferenceError|sendRouteFailure/i);
});

test("valid non-object JSON stays a fixed 400 on authenticated body-reading routes", async (t) => {
  const routes = mountPluginRoutes(t);
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  const bodyRoutes = [
    "/dsh-purge/inject-config", "/dsh-purge/hooks-deny", "/dsh-purge/override",
    "/dsh-purge/own-servers", "/dsh-purge/rewind", "/dsh-purge/update",
    "/dsh-purge/apply", "/dsh-purge/rules", "/dsh-purge/skills",
  ];
  const invalidShapes = ["null", "[]", "42", "true", '"private-sentinel"'];
  for (const pathname of bodyRoutes) {
    assert.ok(routes.has(pathname), `${pathname} is mounted`);
    for (const body of invalidShapes) {
      const response = await request(pathname, body);
      assert.equal(response.status, 400, `${pathname} ${body}: ${response.status} ${response.raw}`);
      assert.deepEqual(response.json, {
        ok: false,
        code: "json_object_required",
        error: "Request body must be a JSON object.",
      }, `${pathname} ${body}`);
      assert.doesNotMatch(response.raw, /private-sentinel|TypeError|Cannot read properties/i);
    }
  }

  const communityRoutes = mountCommunityRoute(t);
  const requestCommunity = await withServer(t, (incoming, response) => {
    const route = communityRoutes.get(String(incoming.url));
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  for (const body of invalidShapes) {
    const response = await requestCommunity("/dsh-purge/community", body);
    assert.equal(response.status, 400, `${body}: ${response.status} ${response.raw}`);
    assert.deepEqual(response.json, {
      ok: false,
      code: "json_object_required",
      error: "Request body must be a JSON object.",
    }, body);
    assert.doesNotMatch(response.raw, /private-sentinel|TypeError|Cannot read properties/i);
  }
});

test("oversized apply input is drained, returns fixed 413, and keeps the connection and guard usable", async (t) => {
  const routes = mountPluginRoutes(t);
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  const logs = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { logs.push(args.map(String).join(" ")); };
  t.after(() => { console.warn = originalWarn; });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());

  const oversizedBody = JSON.stringify({ content: "private-sentinel".repeat(40 * 1024) });
  assert.ok(Buffer.byteLength(oversizedBody) > 512 * 1024);
  const oversized = await request("/dsh-purge/apply", oversizedBody, { agent });
  assert.equal(oversized.status, 413, oversized.raw);
  assert.deepEqual(oversized.json, { ok: false, code: "request_too_large", error: "Request body is too large." });
  assert.equal(oversized.headers["cache-control"], "no-store");
  assert.equal(oversized.headers["content-type"], "application/json; charset=utf-8");
  assert.doesNotMatch(oversized.raw, /private-sentinel|invalid_json|apply_failed|INTERNAL_ERROR/i);
  assert.equal(logs.length, 0, logs.join("\n"));
  assert.ok(oversized.remotePort, "the first response came from a live connection");

  const malformed = await request("/dsh-purge/apply", '{"token":"private-sentinel",', { agent });
  assert.equal(malformed.status, 400, malformed.raw);
  assert.deepEqual(malformed.json, { ok: false, code: "invalid_json", error: "Request body must be valid JSON." });
  assert.equal(malformed.reusedSocket, true, "the request used the keep-alive connection after the oversized body was drained");
  assert.equal(malformed.remotePort, oversized.remotePort);
  assert.doesNotMatch(malformed.raw, /private-sentinel|request_too_large|host_busy/i);
  assert.equal(logs.length, 0, logs.join("\n"));
});

function sendUnfinishedHostRequest(port, pathname, payload) {
  return new Promise((resolve, reject) => {
    let receivedResponse = false;
    let timer;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const outgoing = http.request({
      host: "127.0.0.1",
      port,
      path: pathname,
      method: "POST",
      agent,
      headers: {
        authorization: "Bearer owner",
        "content-type": "application/json",
        "content-length": String(payload.length + 1024 * 1024),
      },
    }, (incoming) => {
      receivedResponse = true;
      const chunks = [];
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("end", async () => {
        clearTimeout(timer);
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(raw); } catch { /* the assertions below reject a non-JSON response */ }
        let socketClosed = Boolean(incoming.socket?.destroyed || outgoing.socket?.destroyed || outgoing.destroyed);
        if (!socketClosed) {
          let observedClose = false;
          await new Promise((resolve) => {
            let waitTimer;
            const remove = () => {
              outgoing.removeListener("close", closed);
              incoming.removeListener("close", closed);
            };
            const closed = () => {
              observedClose = true;
              clearTimeout(waitTimer);
              remove();
              resolve();
            };
            outgoing.once("close", closed);
            incoming.once("close", closed);
            waitTimer = setTimeout(() => {
              remove();
              resolve();
            }, 1500);
          });
          socketClosed = observedClose || Boolean(incoming.socket?.destroyed || outgoing.socket?.destroyed || outgoing.destroyed);
        }
        outgoing.destroy();
        agent.destroy();
        resolve({ status: incoming.statusCode, headers: incoming.headers, raw, json, socketClosed });
      });
    });
    timer = setTimeout(() => {
      outgoing.destroy();
      agent.destroy();
      reject(new Error("unfinished host-write request did not receive a bounded response"));
    }, 10000);
    outgoing.on("error", (error) => {
      if (!receivedResponse) {
        clearTimeout(timer);
        agent.destroy();
        reject(error);
      }
    });
    outgoing.write(payload);
  });
}

test("abandoned shared-route overflow drains return fixed 413 and release the host-write guard", async (t) => {
  const routes = mountPluginRoutes(t);
  const server = http.createServer((incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return Promise.resolve(route(incoming, response)).catch(() => response.destroy());
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  }));
  const port = server.address().port;

  // Cross both the 512 KiB body limit and the default 2 MiB overflow allowance,
  // while deliberately never ending the request. No response can wait for EOF.
  const flooded = await sendUnfinishedHostRequest(port, "/dsh-purge/apply",
    Buffer.alloc(512 * 1024 + 2 * 1024 * 1024 + 4096, 0x20));
  assert.equal(flooded.status, 413, flooded.raw);
  assert.equal(flooded.headers.connection, "close");
  assert.equal(flooded.headers["cache-control"], "no-store");
  assert.equal(flooded.headers["content-type"], "application/json; charset=utf-8");
  assert.deepEqual(flooded.json, { ok: false, code: "request_too_large", error: "Request body is too large." });
  assert.equal(flooded.socketClosed, true);
  assert.equal(globalThis[hostMutation], undefined);

  const request = await withServer(t, (incoming, response) => routes.get(incoming.url)(incoming, response));
  const afterFlood = await request("/dsh-purge/apply", '{"private":"must-not-reach-handler"');
  assert.equal(afterFlood.status, 400, afterFlood.raw);
  assert.deepEqual(afterFlood.json, { ok: false, code: "invalid_json", error: "Request body must be valid JSON." });
  assert.doesNotMatch(afterFlood.raw, /host_busy|private|must-not-reach/);

  // A few bytes over the body limit consume almost none of the allowance. Once
  // the peer stalls, the default two-second timeout must end the drain and
  // release the guard just like the byte-budget path above.
  const stalled = await sendUnfinishedHostRequest(port, "/dsh-purge/apply", Buffer.alloc(512 * 1024 + 1, 0x20));
  assert.equal(stalled.status, 413, stalled.raw);
  assert.equal(stalled.headers.connection, "close");
  assert.deepEqual(stalled.json, { ok: false, code: "request_too_large", error: "Request body is too large." });
  assert.equal(stalled.socketClosed, true);
  assert.equal(globalThis[hostMutation], undefined);

  const afterStall = await request("/dsh-purge/apply", '{"private":"must-not-reach-handler"');
  assert.equal(afterStall.status, 400, afterStall.raw);
  assert.deepEqual(afterStall.json, { ok: false, code: "invalid_json", error: "Request body must be valid JSON." });
});

test("an unexpected mounted route failure logs only a machine code and returns fixed JSON", async (t) => {
  const routes = mountPluginRoutes(t);
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });
  const base = temporaryBase(t);
  const sentinel = "C:\\private\\profile\\secret-token";
  const notADirectory = path.join(base, "not-a-directory");
  fs.writeFileSync(notADirectory, "sentinel", "utf8");
  const earlierHome = process.env.DSH_HOME;
  process.env.DSH_HOME = notADirectory;
  t.after(() => { process.env.DSH_HOME = earlierHome; });
  const logs = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { logs.push(args.map(String).join(" ")); };
  t.after(() => { console.warn = originalWarn; });

  const response = await request("/dsh-purge/hooks-deny", JSON.stringify({ hooksDenyBypass: true }));
  assert.equal(response.status, 500, `${response.status} ${response.raw}`);
  assert.deepEqual(response.json, {
    ok: false,
    code: "hooks_deny_update_failed",
    error: HTTP_OPERATION_PUBLIC_ERRORS.hooks_deny_update_failed,
  });
  assert.doesNotMatch(response.raw, /private|profile|secret|sentinel|ENOTDIR|EEXIST|hooks_deny_update_failed\/|[A-Za-z]:\\\\/i);
  assert.equal(logs.length >= 1, true, "unexpected failures remain visible in local diagnostics");
  assert.ok(logs.some((line) => /^\[dsh-purge\] route failed: hooks-deny-save\/[A-Z][A-Z0-9_]{1,63}$/.test(line)), logs.join("\n"));
  assert.doesNotMatch(logs.join("\n"), /private|profile|secret|sentinel|[A-Za-z]:\\\\/i);
});

test("uninstall commits its result before scheduling, and scheduling failures cannot rewrite the response", async () => {
  const capture = (overrides = {}) => {
    const writes = { headers: 0, ends: 0 };
    return {
      writes,
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      socket: { destroyed: false },
      status: 0,
      headers: null,
      body: "",
      writeHead(status, headers) {
        writes.headers += 1;
        this.status = status;
        this.headers = headers;
        this.headersSent = true;
      },
      end(body) {
        writes.ends += 1;
        this.body = body;
        this.writableEnded = true;
      },
      ...overrides,
    };
  };

  const response = capture();
  const scheduled = [];
  const failures = [];
  const note = "Restart the desktop app to finish.";
  const result = {
    ok: true,
    applied: true,
    reverted: true,
    needRestart: true,
    errors: ["C:\\private\\profile\\secret"],
    cleanup: ["C:\\private\\profile\\purge"],
    drillGrantCleared: true,
  };
  assert.equal(sendUninstallJsonResponse({
    response,
    result,
    surface: "desktop",
    note,
    schedule: () => scheduled.push(result.cleanup),
    onFailure: (...args) => failures.push(args),
  }), true);
  assert.equal(response.writes.headers, 1);
  assert.equal(response.writes.ends, 1);
  assert.equal(response.status, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
  assert.deepEqual(JSON.parse(response.body), {
    ok: true,
    applied: true,
    reverted: true,
    needRestart: true,
    error_count: 1,
    errors: ["An uninstall step reported a problem. Check local diagnostics before retrying."],
    surface: "desktop",
    fullApp: true,
    note,
  });
  assert.doesNotMatch(response.body, /private|profile|cleanup|drillGrantCleared/i);
  assert.equal(scheduled.length, 1);
  assert.deepEqual(failures, []);

  // This is the route failure boundary missing before the helper existed: a
  // synchronous copy/spawn error escapes into an outer catch that tries to
  // send a second 500 after the 200 is already committed.
  const syncFailureResponse = capture();
  const syncError = Object.assign(new Error("C:\\private\\profile\\EISDIR"), { code: "EISDIR" });
  const syncFailures = [];
  let syncScheduleCalls = 0;
  assert.equal(sendUninstallJsonResponse({
    response: syncFailureResponse,
    result,
    surface: "web",
    note,
    schedule: () => {
      syncScheduleCalls += 1;
      throw syncError;
    },
    onFailure: (...args) => syncFailures.push(args),
  }), true);
  assert.equal(syncScheduleCalls, 1);
  assert.equal(syncFailureResponse.writes.headers, 1);
  assert.equal(syncFailureResponse.writes.ends, 1);
  assert.equal(syncFailureResponse.status, 200);
  assert.equal(syncFailures.length, 1);
  assert.equal(syncFailures[0][0], "uninstall/restart");
  assert.equal(syncFailures[0][1], syncError);

  const asyncResponse = capture();
  const asyncError = Object.assign(new Error("private asynchronous launch failure"), { code: "EACCES" });
  const asyncFailures = [];
  assert.equal(sendUninstallJsonResponse({
    response: asyncResponse,
    result,
    surface: "desktop",
    note,
    schedule: () => Promise.reject(asyncError),
    onFailure: (...args) => asyncFailures.push(args),
  }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asyncResponse.writes.headers, 1);
  assert.equal(asyncResponse.writes.ends, 1);
  assert.equal(asyncResponse.status, 200);
  assert.equal(asyncFailures.length, 1);
  assert.equal(asyncFailures[0][0], "uninstall/restart");
  assert.equal(asyncFailures[0][1], asyncError);

  // A failing diagnostic sink must not escape the committed-result boundary
  // or turn an async scheduling failure into an unhandled rejection.
  const diagnosticFailureResponse = capture();
  let diagnosticFailureCalls = 0;
  assert.equal(sendUninstallJsonResponse({
    response: diagnosticFailureResponse,
    result,
    surface: "web",
    note,
    schedule: () => { throw syncError; },
    onFailure: () => {
      diagnosticFailureCalls += 1;
      throw new Error("private diagnostic sink failure");
    },
  }), true);
  assert.equal(diagnosticFailureCalls, 1);
  assert.equal(diagnosticFailureResponse.writes.headers, 1);
  assert.equal(diagnosticFailureResponse.writes.ends, 1);
  assert.equal(diagnosticFailureResponse.status, 200);
  const asyncDiagnosticResponse = capture();
  let asyncDiagnosticCalls = 0;
  assert.equal(sendUninstallJsonResponse({
    response: asyncDiagnosticResponse,
    result,
    surface: "web",
    note,
    schedule: () => Promise.reject(asyncError),
    onFailure: () => {
      asyncDiagnosticCalls += 1;
      return Promise.reject(new Error("private async diagnostic sink failure"));
    },
  }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asyncDiagnosticCalls, 1);
  assert.equal(asyncDiagnosticResponse.writes.headers, 1);
  assert.equal(asyncDiagnosticResponse.writes.ends, 1);
  assert.equal(asyncDiagnosticResponse.status, 200);

  // A disconnected client suppresses the write, but completed uninstall work
  // still needs cleanup/restart; an unsuccessful result never schedules it.
  const gone = capture({ headersSent: true, writableEnded: true, destroyed: true });
  let cleanupCalls = 0;
  assert.equal(sendUninstallJsonResponse({
    response: gone,
    result,
    surface: "web",
    note,
    schedule: () => { cleanupCalls += 1; },
    onFailure: () => assert.fail("no scheduling failure"),
  }), false);
  assert.equal(cleanupCalls, 1);
  assert.equal(gone.writes.headers, 0);
  assert.equal(gone.writes.ends, 0);

  const failedResponse = capture();
  let failedScheduleCalls = 0;
  assert.equal(sendUninstallJsonResponse({
    response: failedResponse,
    result: { ok: false, errors: ["C:\\private\\profile\\secret"] },
    surface: "web",
    schedule: () => { failedScheduleCalls += 1; },
    onFailure: () => assert.fail("a failed uninstall must not schedule cleanup"),
  }), true);
  assert.equal(failedResponse.writes.headers, 1);
  assert.equal(failedResponse.writes.ends, 1);
  assert.equal(failedResponse.status, 500);
  assert.equal(JSON.parse(failedResponse.body).code, "uninstall_failed");
  assert.equal(failedResponse.body.includes("private"), false);
  assert.equal(failedScheduleCalls, 0);
});

test("a complete large apply upload gets 413 while the guard is already free during the linger", async (t) => {
  const routes = mountPluginRoutes(t);
  const server = http.createServer((incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return Promise.resolve(route(incoming, response)).catch(() => response.destroy());
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  }));
  const port = server.address().port;
  const body = Buffer.alloc(4 * 1024 * 1024, 0x20);
  // More than the 512 KiB body allowance plus the default 2 MiB drain budget,
  // but deliberately not the complete announced four-MiB upload yet. A raw
  // socket keeps its writable side open when an early response arrives; the
  // higher-level ClientRequest may tear down an unfinished upload itself.
  const initial = 3 * 1024 * 1024;
  const socket = net.connect({ host: "127.0.0.1", port });
  t.after(() => socket.destroy());
  let responseClosed = false;
  let seeResponse;
  let failResponse;
  const headers = new Promise((resolve, reject) => { seeResponse = resolve; failResponse = reject; });
  let seeClosed;
  let failClosed;
  const completed = new Promise((resolve, reject) => { seeClosed = resolve; failClosed = reject; });
  let raw = "";
  socket.on("data", (chunk) => {
    raw += chunk.toString("latin1");
    if (raw.includes("\r\n\r\n") && !raw.startsWith("\r\n")) {
      const separator = raw.indexOf("\r\n\r\n");
      const head = raw.slice(0, separator).split("\r\n");
      const headersBlock = `${head.slice(1).join("\r\n")}\r\n`;
      const start = /^HTTP\/1\.1 (\d{3}) /.exec(head[0]);
      const length = /^content-length: (\d+)\r\n/im.exec(headersBlock);
      if (start && length && raw.length >= separator + 4 + Number(length[1])) {
        seeResponse({
          status: Number(start[1]),
          headers: Object.fromEntries(head.slice(1).map((line) => {
            const index = line.indexOf(":");
            return [line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim()];
          })),
          raw: raw.slice(separator + 4, separator + 4 + Number(length[1])),
        });
      }
    }
  });
  socket.on("end", () => {
    responseClosed = true;
  });
  socket.on("close", () => {
    responseClosed = true;
    seeClosed();
  });
  socket.on("error", (error) => {
    failResponse(error);
    failClosed(error);
  });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.write([
    "POST /dsh-purge/apply HTTP/1.1",
    `Host: 127.0.0.1:${port}`,
    "Authorization: Bearer owner",
    "Content-Type: application/json",
    `Content-Length: ${body.length}`,
    "Connection: keep-alive",
    "",
    "",
  ].join("\r\n"));
  socket.write(body.subarray(0, initial));
  const started = await headers;
  assert.equal(started.status, 413);
  assert.equal(started.headers.connection, "close");
  assert.equal(responseClosed, false, "the terminal reply is still lingering for the upload");
  assert.equal(globalThis[hostMutation], undefined, "the handler returned the guard before response EOF");

  // A second write is admitted during the bounded linger and reaches input
  // validation; it is not refused as busy by the first upload's abandoned body.
  const request = await withServer(t, (incoming, response) => routes.get(incoming.url)(incoming, response));
  const duringLinger = await request("/dsh-purge/apply", '{"private":"must-not-reach-handler"');
  assert.equal(duringLinger.status, 400, duringLinger.raw);
  assert.deepEqual(duringLinger.json, { ok: false, code: "invalid_json", error: "Request body must be valid JSON." });
  assert.equal(responseClosed, false, "the concurrent request completed inside the linger window");

  socket.end(body.subarray(initial));
  await completed;
  const result = started;
  assert.equal(result.status, 413, result.raw);
  assert.equal(result.headers.connection, "close");
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.headers["content-type"], "application/json; charset=utf-8");
  assert.deepEqual(JSON.parse(result.raw), {
    ok: false,
    code: "request_too_large",
    error: "Request body is too large.",
  });
  assert.equal(globalThis[hostMutation], undefined);
});

test("a pipelined request after a 413 is not admitted by another plugin route", async (t) => {
  const routes = mountPluginRoutes(t);
  const server = http.createServer((incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return Promise.resolve(route(incoming, response)).catch(() => response.destroy());
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  }));
  const port = server.address().port;
  const marker = "pipelined-private-sentinel.example";
  const upload = Buffer.alloc(4 * 1024 * 1024, 0x20);
  const secondBody = Buffer.from(JSON.stringify({ content: marker }));
  const first = Buffer.from([
    "POST /dsh-purge/own-servers HTTP/1.1",
    `Host: 127.0.0.1:${port}`,
    "Authorization: Bearer owner",
    "Content-Type: application/json",
    `Content-Length: ${upload.length}`,
    "Connection: keep-alive",
    "",
    "",
  ].join("\r\n"));
  const second = Buffer.from([
    "POST /dsh-purge/own-servers HTTP/1.1",
    `Host: 127.0.0.1:${port}`,
    "Authorization: Bearer owner",
    "Content-Type: application/json",
    `Content-Length: ${secondBody.length}`,
    "Connection: keep-alive",
    "",
    "",
  ].join("\r\n"));
  const socket = net.connect({ host: "127.0.0.1", port });
  t.after(() => socket.destroy());
  let raw = "";
  let socketError = null;
  socket.on("data", (chunk) => { raw += chunk.toString("latin1"); });
  socket.on("error", (error) => { socketError = error; });
  const closed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("terminal reply and socket close did not finish")), 5000);
    socket.once("close", () => { clearTimeout(timer); resolve(); });
  });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  // Put the complete declared upload and a valid next request on the same
  // connection in one write. Node's parser can surface that second request
  // while the first request's unread body is being discarded.
  socket.write(Buffer.concat([first, upload, second, secondBody]));
  await closed;
  assert.equal(socketError, null);
  const separator = raw.indexOf("\r\n\r\n");
  assert.ok(separator > 0, raw);
  const head = raw.slice(0, separator).split("\r\n");
  const headersBlock = `${head.slice(1).join("\r\n")}\r\n`;
  assert.match(head[0], /^HTTP\/1\.1 413 /);
  assert.match(headersBlock, /^connection: close\r\n/im);
  const length = /^content-length: (\d+)\r\n/im.exec(headersBlock);
  assert.ok(length);
  assert.deepEqual(JSON.parse(raw.slice(separator + 4, separator + 4 + Number(length[1]))), {
    ok: false,
    code: "request_too_large",
    error: "Request body is too large.",
  });
  assert.equal(raw.includes("HTTP/1.1", 9), false, "no second response should be sent on the closing connection");

  // A new connection can still read the state. If the pipelined save had run,
  // its sentinel would be visible here even though its response never arrived.
  await new Promise((resolve) => setTimeout(resolve, 75));
  const state = await new Promise((resolve, reject) => {
    const request = http.get({
      host: "127.0.0.1", port, path: "/dsh-purge/own-servers",
      headers: { authorization: "Bearer owner" },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, raw: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
  });
  assert.equal(state.status, 200, state.raw);
  assert.equal(state.raw.includes(marker), false, state.raw);
});

test("the closing gate runs before admission on community, rules, and skills handlers", async (t) => {
  const pluginRoutes = mountPluginRoutes(t);
  const communityRoutes = mountCommunityRoute(t);
  const sharedSocket = {};
  markConnectionClosing({ socket: sharedSocket });
  const handlers = [
    ["community", communityRoutes.get("/dsh-purge/community")],
    ["rules", pluginRoutes.get("/dsh-purge/rules")],
    ["skills", pluginRoutes.get("/dsh-purge/skills")],
    ["singular skill", pluginRoutes.get("/dsh-purge/skill")],
  ];
  for (const [label, handler] of handlers) {
    assert.equal(typeof handler, "function", label);
    let closingWrites = 0;
    const closingResponse = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      socket: sharedSocket,
      writeHead() { closingWrites += 1; this.headersSent = true; },
      end() { closingWrites += 1; this.writableEnded = true; },
    };
    const result = await handler({ socket: sharedSocket, method: "POST", headers: {} }, closingResponse);
    assert.equal(result, undefined, label);
    assert.equal(closingWrites, 0, `${label} must return before writing or authenticating`);

    // An unmarked anonymous request reaches admission, proving the handler is
    // live and the zero-write result above comes from the closing gate.
    let openWrites = 0;
    const openSocket = {};
    const openResponse = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      socket: openSocket,
      writeHead() { openWrites += 1; this.headersSent = true; },
      end() { openWrites += 1; this.writableEnded = true; },
    };
    await handler({ socket: openSocket, method: "POST", headers: {} }, openResponse);
    assert.ok(openWrites > 0, `${label} must reach admission on an unmarked connection`);
  }
});

test("a red-team request pipelined behind an abandoned main-plugin upload is never admitted", async (t) => {
  const routes = mountPluginRoutes(t, undefined, { withRedteam: true });
  assert.equal(typeof routes.get("/redteam/api"), "function");
  const upload = Buffer.alloc(4 * 1024 * 1024, 0x20);
  const secondBody = Buffer.from(JSON.stringify({ op: "noSuchReadOnlyOp" }));
  const payload = (port) => Buffer.concat([
    Buffer.from([
      "POST /dsh-purge/apply HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Authorization: Bearer owner",
      "Content-Type: application/json",
      `Content-Length: ${upload.length}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n")),
    upload,
    Buffer.from([
      "POST /redteam/api HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Authorization: Bearer owner",
      "Content-Type: application/json",
      `Content-Length: ${secondBody.length}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n")),
    secondBody,
  ]);
  const { raw, socketError, port } = await rawRoutesExchange(t, routes, payload);
  assert.equal(socketError, null);
  assert.match(raw, /^HTTP\/1\.1 413 /);
  assert.match(raw, /^connection: close\r\n/im);
  assert.equal(raw.indexOf("HTTP/1.1", 1), -1, "only the terminal main-plugin reply is sent");
  assert.equal(routes.admitCalls(), 1, "the pipelined red-team request never reaches owner admission");
  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(routes.admitCalls(), 1);

  // The same mounted red-team handler is live on a new connection.
  const request = await withServer(t, (incoming, response) => routes.get(incoming.url)(incoming, response));
  const fresh = await request("/redteam/api", JSON.stringify({ op: "noSuchReadOnlyOp" }));
  assert.equal(fresh.status, 200, fresh.raw);
  assert.equal(fresh.json.ok, true);
  assert.equal(routes.admitCalls(), 2);
});

test("a main-plugin request pipelined behind an abandoned red-team upload is never admitted", async (t) => {
  const routes = mountPluginRoutes(t, undefined, { withRedteam: true });
  assert.equal(typeof routes.get("/dsh-purge/own-servers"), "function");
  const oversizedBytes = 8 * 1024 * 1024 + 2 * 1024 * 1024 + 4096;
  const upload = Buffer.alloc(oversizedBytes, 0x20);
  const payload = (port) => Buffer.concat([
    Buffer.from([
      "POST /redteam/api HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Authorization: Bearer owner",
      "Content-Type: application/json",
      `Content-Length: ${upload.length}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n")),
    upload,
    Buffer.from([
      "GET /dsh-purge/own-servers HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Authorization: Bearer owner",
      "Connection: keep-alive",
      "", "",
    ].join("\r\n")),
  ]);
  const { raw, socketError, port } = await rawRoutesExchange(t, routes, payload);
  assert.equal(socketError, null);
  assert.match(raw, /^HTTP\/1\.1 413 /);
  assert.match(raw, /^connection: close\r\n/im);
  assert.equal(raw.indexOf("HTTP/1.1", 1), -1, "only the terminal red-team reply is sent");
  assert.equal(routes.admitCalls(), 1, "the pipelined main-plugin request never reaches owner admission");
  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(routes.admitCalls(), 1);

  // The main-plugin route still reads the same store on a fresh connection.
  const fresh = await new Promise((resolve, reject) => {
    const request = http.get({
      host: "127.0.0.1", port, path: "/dsh-purge/own-servers",
      headers: { authorization: "Bearer owner" },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, raw: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
  });
  assert.equal(fresh.status, 200, fresh.raw);
  assert.equal(routes.admitCalls(), 2);
});

test("a terminal red-team 413 waits behind an earlier valid pipelined reply", async (t) => {
  let unblockFirst;
  let markFirstStarted;
  const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });
  const routes = mountPluginRoutes(t, undefined, {
    withRedteam: true,
    redteam: {
      async probeSessions(id, payload) {
        assert.equal(id, "audit");
        assert.equal(payload.engagement, "audit");
        markFirstStarted();
        await new Promise((resolve) => { unblockFirst = resolve; });
        return { items: [{ name: "first-op-completed" }] };
      },
    },
  });
  const oversizedBytes = 8 * 1024 * 1024 + 2 * 1024 * 1024 + 4096;
  const upload = Buffer.alloc(oversizedBytes, 0x20);
  const firstBody = Buffer.from(JSON.stringify({ op: "probeSessions", engagement: "audit" }));
  const payload = (port) => Buffer.concat([
    Buffer.from([
      "POST /redteam/api HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Authorization: Bearer owner",
      "Content-Type: application/json",
      `Content-Length: ${firstBody.length}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n")),
    firstBody,
    Buffer.from([
      "POST /redteam/api HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Authorization: Bearer owner",
      "Content-Type: application/json",
      `Content-Length: ${upload.length}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n")),
    upload,
  ]);
  const exchange = rawRoutesExchange(t, routes, payload);
  await firstStarted;
  assert.equal(routes.admitCalls(), 1, "the later upload has not reached admission while the first reply is pending");
  unblockFirst();
  const { raw, socketError } = await exchange;
  assert.equal(socketError, null);
  assert.deepEqual([...raw.matchAll(/^HTTP\/1\.1 (\d+) /gm)].map((match) => match[1]), ["200", "413"]);
  const secondAt = raw.indexOf("HTTP/1.1 413 ");
  const firstReply = raw.slice(0, secondAt);
  const secondReply = raw.slice(secondAt);
  assert.match(firstReply, /^HTTP\/1\.1 200 OK\r\n/);
  assert.match(firstReply, /^connection: keep-alive\r\n/im);
  assert.match(firstReply, /first-op-completed/);
  assert.match(secondReply, /^connection: close\r\n/im);
  assert.match(secondReply, /"code":"request_too_large"/);
  assert.equal(routes.admitCalls(), 2);
});

test("a terminal plugin 413 waits behind an earlier slow host-owned response", async (t) => {
  const routes = mountPluginRoutes(t, undefined, { withRedteam: true });
  const hostReply = Buffer.from("host-owned-first-reply");
  routes.set("/host-owned/slow", async (_request, response) => {
    // Longer than the terminal helper's discarded-input linger (500 ms) plus
    // its post-flush grace (1,000 ms). Starting the plugin too early lets those
    // timers destroy the shared socket before this host-owned reply finishes.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    response.writeHead(200, {
      "content-type": "text/plain; charset=utf-8",
      "content-length": hostReply.length,
      connection: "keep-alive",
    });
    response.end(hostReply);
  });
  const upload = Buffer.alloc(4 * 1024 * 1024, 0x20);
  const payload = (port) => Buffer.concat([
    Buffer.from([
      "GET /host-owned/slow HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Authorization: Bearer owner",
      "Connection: keep-alive",
      "", "",
    ].join("\r\n")),
    Buffer.from([
      "POST /dsh-purge/own-servers HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Authorization: Bearer owner",
      "Content-Type: application/json",
      `Content-Length: ${upload.length}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n")),
    upload,
  ]);
  const exchange = rawRoutesExchange(t, routes, payload);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(routes.admitCalls(), 0, "the plugin request must not start while the earlier host-owned reply is pending");
  const { raw, socketError } = await exchange;
  assert.equal(socketError, null);
  assert.deepEqual([...raw.matchAll(/HTTP\/1\.1 (\d+) /g)].map((match) => match[1]), ["200", "413"], raw);
  const terminalAt = raw.indexOf("HTTP/1.1 413 ");
  const hostResponse = raw.slice(0, terminalAt);
  const terminalResponse = raw.slice(terminalAt);
  assert.match(hostResponse, /^HTTP\/1\.1 200 OK\r\n/);
  assert.match(hostResponse, /^connection: keep-alive\r\n/im);
  assert.match(hostResponse, /host-owned-first-reply$/);
  assert.match(terminalResponse, /^connection: close\r\n/im);
  assert.match(terminalResponse, /"code":"request_too_large"/);
  assert.equal(routes.admitCalls(), 1, "only the later plugin request reached plugin admission");
});

test("a stalled main-plugin upload gets the default terminal timeout and a fresh request still runs", async (t) => {
  const routes = mountPluginRoutes(t);
  const path = "/dsh-purge/own-servers";
  const body = Buffer.from("{}", "utf8");
  const upload = Buffer.concat([Buffer.from([
    `POST ${path} HTTP/1.1`,
    "Host: 127.0.0.1",
    "Authorization: Bearer owner",
    "Content-Type: application/json",
    `Content-Length: ${body.length + 37}`,
    "Connection: keep-alive",
    "", "",
  ].join("\r\n")), body]);
  const started = Date.now();
  const exchange = rawRoutesExchange(t, routes, () => upload, 30000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(routes.admitCalls(), 1, "the authorized route is still waiting for the incomplete body");
  const { raw, socketError } = await exchange;
  assert.equal(socketError, null);
  assert.ok(Date.now() - started >= 9500, "the default body deadline was allowed to elapse");
  assert.deepEqual([...raw.matchAll(/HTTP\/1\.1 (\d+) /g)].map((match) => match[1]), ["408"], raw);
  const separator = raw.indexOf("\r\n\r\n");
  assert.ok(separator > 0, raw);
  const head = raw.slice(0, separator).split("\r\n");
  assert.equal(head[0], "HTTP/1.1 408 Request Timeout");
  const headersBlock = `${head.slice(1).join("\r\n")}\r\n`;
  assert.match(headersBlock, /^connection: close\r\n/im);
  assert.match(headersBlock, /^cache-control: no-store\r\n/im);
  const length = /^content-length: (\d+)\r\n/im.exec(headersBlock);
  assert.ok(length);
  assert.deepEqual(JSON.parse(raw.slice(separator + 4, separator + 4 + Number(length[1]))), {
    ok: false,
    code: "request_timeout",
    error: "Request body timed out before it finished. Nothing was changed.",
  });

  // A separate connection still reaches the same handler after the timeout.
  // An empty object is rejected by this read-only fixture without writing a file.
  const ask = await withServer(t, (incoming, response) => routes.get(path)(incoming, response));
  const fresh = await ask(path, "{}");
  assert.equal(fresh.status, 400);
  assert.deepEqual(fresh.json, { ok: false, error: "content must be a string" });
  assert.equal(routes.admitCalls(), 2, "the handler ran only when a fresh connection supplied a complete body");
});
