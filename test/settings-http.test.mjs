import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  SETTINGS_BODY_LIMIT_BYTES,
  createBoostRequestHandler,
  parseBoostPatch,
} from "../lib/settings-http.js";
import { readBoost } from "../lib/boost.js";
import { readTuning } from "../lib/tuning.js";
import { readUnlockedMode } from "../lib/unlocked-mode.js";
import { installWebServer } from "../lib/index.js";

const liveRuntime = {
  hooksAttached: true,
  steeringAttached: true,
  guardAttached: true,
  coordinator: {},
};

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-settings-http-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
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
  const request = async function request({ method = "GET", body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(body);
      const requestHeaders = { ...headers };
      if (payload) requestHeaders["content-length"] = String(payload.length);
      const outgoing = http.request({
        host: "127.0.0.1",
        port: address.port,
        method,
        headers: requestHeaders,
      }, (incoming) => {
        const chunks = [];
        incoming.on("data", (chunk) => chunks.push(chunk));
        incoming.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(raw); } catch { /* intentionally not JSON */ }
          resolve({ status: incoming.statusCode, headers: incoming.headers, raw, json });
        });
      });
      outgoing.on("error", reject);
      if (payload) outgoing.write(payload);
      outgoing.end();
    });
  };
  request.port = address.port;
  return request;
}

function mountPluginRoutes(t) {
  const home = temporaryHome(t);
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });
  const routes = new Map();
  let cleanup = null;
  const connection = {
    trustedHosts: [],
    admit(request) {
      const authorization = request.headers.authorization;
      if (authorization === "Bearer owner") return { peer: { principal: { kind: "owner" } } };
      if (authorization === "Bearer guest") return { peer: { principal: { kind: "guest" } } };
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
  installWebServer(ctx, { enabled: true }, { commands: [] }, liveRuntime);
  t.after(() => cleanup?.());
  return { home, routes, dispose: () => cleanup?.() };
}

const owner = { authorization: "Bearer owner" };
const json = { "content-type": "application/json; charset=utf-8" };

test("boost patch shape rejects ambiguous, missing, and non-boolean edits", () => {
  const invalid = [
    null,
    true,
    "enabled",
    1,
    [],
    {},
    { enabled: 1 },
    { enabled: "false" },
    { enabled: null },
    { rewind: 0 },
    { permissionPatches: "false" },
    { contextManagement: 1 },
    { enabled: true, unknown: true },
    { enabled: true, rewind: false },
    { enabled: true, permissionPatches: true },
    { rewind: true, contextManagement: false },
  ];
  for (const value of invalid) {
    assert.deepEqual(parseBoostPatch(value), { ok: false, code: "invalid_body" }, JSON.stringify(value));
  }
  for (const value of [
    { enabled: true },
    { rewind: false },
    { permissionPatches: false },
    { permissionPatches: true, contextManagement: true },
  ]) {
    const parsed = parseBoostPatch(value);
    assert.equal(parsed.ok, true, JSON.stringify(value));
    assert.deepEqual(parsed.patch, value);
    assert.equal(Object.isFrozen(parsed.patch), true);
  }
});

test("installed Boost route rejects malformed values and preserves tuning", async (t) => {
  const mounted = mountPluginRoutes(t);
  assert.equal(mounted.routes.has("/dsh-purge/boost"), true);
  const request = await withServer(t, mounted.routes.get("/dsh-purge/boost"));
  const before = readTuning(mounted.home);

  const initial = await request({ headers: owner });
  assert.equal(initial.status, 200);
  assert.equal(initial.headers["cache-control"], "no-store");
  assert.deepEqual(initial.json, {
    ok: true,
    enabled: true,
    rewind: false,
    permissionPatches: true,
    contextManagement: false,
  });
  assert.equal((await request()).status, 401);
  assert.equal((await request({ headers: { authorization: "Bearer guest" } })).status, 403);

  for (const contentType of [undefined, "text/plain", "application/x-www-form-urlencoded"]) {
    const headers = contentType ? { ...owner, "content-type": contentType } : { ...owner };
    const response = await request({ method: "POST", headers, body: '{"enabled":false}' });
    assert.equal(response.status, 415);
    assert.deepEqual(response.json, {
      ok: false,
      code: "unsupported_media_type",
      error: "Content-Type must be application/json.",
    });
  }

  for (const body of [
    "",
    "{",
    "null",
    "[]",
    '"false"',
    "{}",
    '{"enabled":"false"}',
    '{"enabled":0}',
    '{"enabled":null}',
    '{"rewind":"true"}',
    '{"permissionPatches":0}',
    '{"contextManagement":"true"}',
    '{"enabled":false,"unknown":true}',
    '{"enabled":false,"rewind":false}',
  ]) {
    const response = await request({ method: "POST", headers: { ...owner, ...json }, body });
    assert.equal(response.status, 400, `body ${JSON.stringify(body)} must be rejected`);
    assert.deepEqual(response.json, {
      ok: false,
      code: "invalid_body",
      error: "Body must contain one boolean settings change.",
    });
  }

  const oversizedBody = JSON.stringify({ enabled: false, padding: "x".repeat(SETTINGS_BODY_LIMIT_BYTES) });
  assert.ok(Buffer.byteLength(oversizedBody) > SETTINGS_BODY_LIMIT_BYTES);
  const oversized = await request({ method: "POST", headers: { ...owner, ...json }, body: oversizedBody });
  assert.equal(oversized.status, 413);
  assert.deepEqual(oversized.json, {
    ok: false,
    code: "payload_too_large",
    error: `Request body must not exceed ${SETTINGS_BODY_LIMIT_BYTES} bytes.`,
  });

  for (const method of ["OPTIONS", "PUT", "PATCH", "DELETE"]) {
    const response = await request({ method, headers: owner });
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, "GET, POST");
    assert.deepEqual(response.json, {
      ok: false,
      code: "method_not_allowed",
      error: "Use GET or POST.",
    });
  }

  assert.deepEqual(readTuning(mounted.home), before);
  assert.equal(readBoost(mounted.home), before.boost);
  assert.equal(readUnlockedMode(mounted.home).enabled, false);
});

test("valid legacy edits keep their response shapes and change only requested values", async (t) => {
  const mounted = mountPluginRoutes(t);
  const request = await withServer(t, mounted.routes.get("/dsh-purge/boost"));
  const send = (body) => request({ method: "POST", headers: { ...owner, ...json }, body: JSON.stringify(body) });

  const disabled = await send({ enabled: false });
  assert.equal(disabled.status, 200);
  assert.deepEqual(disabled.json, { ok: true, enabled: false, restart_required: false });
  assert.equal(readBoost(mounted.home), false);
  assert.equal(readTuning(mounted.home).refusalRetry, false);
  assert.equal(readTuning(mounted.home).permissionPatches, true);

  const rewind = await send({ rewind: true });
  assert.equal(rewind.status, 200);
  assert.deepEqual(rewind.json, { ok: true, rewind: true, restart_required: false });
  assert.equal(readTuning(mounted.home).rewind, true);
  assert.equal(readBoost(mounted.home), false);

  const permissionOnly = await send({ permissionPatches: false });
  assert.equal(permissionOnly.status, 200);
  assert.deepEqual(permissionOnly.json, {
    ok: true,
    permissionPatches: false,
    contextManagement: false,
    restart_required: false,
    apply_required: true,
  });
  assert.equal(readTuning(mounted.home).permissionPatches, false);
  assert.equal(readTuning(mounted.home).contextManagement, false);
  assert.equal(readTuning(mounted.home).rewind, true);

  const contextOnly = await send({ contextManagement: true });
  assert.equal(contextOnly.status, 200);
  assert.deepEqual(contextOnly.json, {
    ok: true,
    permissionPatches: false,
    contextManagement: true,
    restart_required: false,
    apply_required: true,
  });
  assert.equal(readTuning(mounted.home).permissionPatches, false);
  assert.equal(readTuning(mounted.home).contextManagement, true);
  assert.equal(readTuning(mounted.home).rewind, true);

  const group = await send({ permissionPatches: true, contextManagement: true });
  assert.equal(group.status, 200);
  assert.deepEqual(group.json, {
    ok: true,
    permissionPatches: true,
    contextManagement: true,
    restart_required: false,
    apply_required: true,
  });

  const lowercase = await request({
    method: "post",
    headers: { ...owner, ...json },
    body: '{"permissionPatches":false,"contextManagement":false}',
  });
  assert.equal(lowercase.status, 200);
  assert.deepEqual(lowercase.json, {
    ok: true,
    permissionPatches: false,
    contextManagement: false,
    restart_required: false,
    apply_required: true,
  });

  const state = await request({ headers: owner });
  assert.deepEqual(state.json, {
    ok: true,
    enabled: false,
    rewind: true,
    permissionPatches: false,
    contextManagement: false,
  });
});

test("Unlocked Mode blocks conflicting legacy edits until it is explicitly disabled", async (t) => {
  const mounted = mountPluginRoutes(t);
  const boost = await withServer(t, mounted.routes.get("/dsh-purge/boost"));
  const unlocked = await withServer(t, mounted.routes.get("/dsh-purge/unlocked"));
  const off = await unlocked({ headers: owner });
  assert.equal(off.status, 200);
  const enabled = await unlocked({
    method: "POST",
    headers: { ...owner, ...json },
    body: JSON.stringify({ enabled: true, expectedRevision: off.json.revision }),
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.json.status, "active");
  const activeTuning = readTuning(mounted.home);
  assert.equal(activeTuning.refusalRetry, true);
  assert.equal(activeTuning.boost, true);

  for (const patch of [
    { enabled: false },
    { rewind: true },
    { permissionPatches: false },
    { contextManagement: true },
    { permissionPatches: false, contextManagement: true },
  ]) {
    const blocked = await boost({
      method: "POST",
      headers: { ...owner, ...json },
      body: JSON.stringify(patch),
    });
    assert.equal(blocked.status, 409, JSON.stringify(patch));
    assert.equal(blocked.headers["cache-control"], "no-store");
    assert.equal(blocked.json.ok, false);
    assert.equal(blocked.json.code, "unlocked_mode_conflict");
    assert.equal(blocked.json.error, "Disable Unlocked Mode before changing these settings.");
    assert.equal(blocked.json.revision, enabled.json.revision);
    assert.equal(blocked.json.status, "active");
    assert.deepEqual(readTuning(mounted.home), activeTuning);
    assert.equal(readUnlockedMode(mounted.home).enabled, true);
  }

  const invalid = await boost({
    method: "POST",
    headers: { ...owner, ...json },
    body: '{"enabled":false,"rewind":true}',
  });
  assert.equal(invalid.status, 400, "input validation precedes the mode conflict");

  const stillActive = await unlocked({ headers: owner });
  assert.equal(stillActive.json.status, "active");
  assert.equal(stillActive.json.tuningActive, true);
  assert.deepEqual(stillActive.json.layers, {
    steering: true,
    refusalRetry: true,
    refusalGuard: true,
    correctionBudget: true,
  });

  const disabled = await unlocked({
    method: "POST",
    headers: { ...owner, ...json },
    body: JSON.stringify({ enabled: false, expectedRevision: enabled.json.revision }),
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.json.status, "off");

  const allowed = await boost({
    method: "POST",
    headers: { ...owner, ...json },
    body: '{"enabled":false}',
  });
  assert.equal(allowed.status, 200);
  assert.equal(readBoost(mounted.home), false);
  assert.equal(readUnlockedMode(mounted.home).enabled, false);
});

test("Boost handlers return fixed errors and sanitized diagnostics for state failures", async (t) => {
  const home = temporaryHome(t);
  const diagnostics = [];
  const handler = createBoostRequestHandler({
    resolveHome: () => home,
    boost: {
      readBoost() {
        throw Object.assign(new Error("private path C:\\profiles\\secret"), { code: "EACCES" });
      },
      writeBoost() {
        throw Object.assign(new Error("private path C:\\profiles\\secret"), { name: "TypeError" });
      },
    },
    onDiagnostic: (code) => diagnostics.push(code),
  });
  const request = await withServer(t, handler);

  const readFailure = await request();
  assert.equal(readFailure.status, 500);
  assert.equal(readFailure.headers["cache-control"], "no-store");
  assert.deepEqual(readFailure.json, {
    ok: false,
    code: "settings_read_error",
    error: "Boost settings could not be read.",
  });
  assert.equal(readFailure.raw.includes("private"), false);

  const writeFailure = await request({
    method: "POST",
    headers: json,
    body: '{"enabled":false}',
  });
  assert.equal(writeFailure.status, 500);
  assert.deepEqual(writeFailure.json, {
    ok: false,
    code: "settings_write_error",
    error: "Boost settings could not be updated.",
  });
  assert.equal(writeFailure.raw.includes("private"), false);
  assert.deepEqual(diagnostics, ["EACCES", "TypeError"]);

  const lowerMethod = await request({ method: "get" });
  assert.equal(lowerMethod.status, 500, "method dispatch is case-insensitive and reached the stubbed read");
});

test("a corrupt Unlocked Mode state fails closed before any legacy tuning write", async (t) => {
  const home = temporaryHome(t);
  const stateDir = path.join(home, "dsh-purge");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "unlocked-mode.json"), "{not valid json", "utf8");
  const before = readTuning(home);
  const diagnostics = [];
  const handler = createBoostRequestHandler({
    resolveHome: () => home,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  const request = await withServer(t, handler);

  const response = await request({
    method: "POST",
    headers: json,
    body: '{"enabled":false}',
  });
  assert.equal(response.status, 500);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(response.json, {
    ok: false,
    code: "settings_write_error",
    error: "Boost settings could not be updated.",
  });
  assert.equal(response.raw.includes(home), false);
  assert.deepEqual(readTuning(home), before);
  assert.equal(fs.existsSync(path.join(stateDir, "tuning.json")), false);
  assert.deepEqual(diagnostics, ["unlocked_mode_unreadable"]);
});

test("legacy settings reject interrupted and post-overflow reads without changing either setting", async (t) => {
  const home = temporaryHome(t);
  const originalBoost = readBoost(home);
  const originalTuning = readTuning(home);
  const diagnostics = [];
  const handler = createBoostRequestHandler({
    resolveHome: () => home,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  const headers = { "content-type": "application/json" };
  const requestFrom = (chunks, failAfter = false, seen = null) => ({
    method: "POST",
    headers,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        if (seen) seen.push(chunk);
        yield chunk;
      }
      if (failAfter) throw Object.assign(new Error("private socket reset C:\\secret"), { code: "ECONNRESET" });
    },
  });
  const send = async (request) => {
    let status = 0;
    let responseHeaders = {};
    let body = "";
    let ended = 0;
    await handler(request, {
      writeHead(nextStatus, nextHeaders = {}) {
        status = nextStatus;
        responseHeaders = nextHeaders;
      },
      end(nextBody = "") {
        ended += 1;
        body += String(nextBody);
      },
    });
    assert.equal(ended, 1);
    return { status, headers: responseHeaders, json: JSON.parse(body) };
  };

  const interrupted = await send(requestFrom([Buffer.from('{"rewind":false}')], true));
  assert.equal(interrupted.status, 400);
  assert.deepEqual(interrupted.json, {
    ok: false,
    code: "invalid_body",
    error: "Body must contain one boolean settings change.",
  });

  const oversizedThenReset = await send(requestFrom([Buffer.from("x".repeat(SETTINGS_BODY_LIMIT_BYTES + 1))], true));
  assert.equal(oversizedThenReset.status, 413);
  assert.deepEqual(oversizedThenReset.json, {
    ok: false,
    code: "payload_too_large",
    error: `Request body must not exceed ${SETTINGS_BODY_LIMIT_BYTES} bytes.`,
  });

  const drained = [];
  const oversizedThenOpaque = await send(requestFrom([
    Buffer.alloc(SETTINGS_BODY_LIMIT_BYTES + 1, 0x78),
    { toString() { throw new Error("must not coerce a post-overflow chunk"); } },
    Buffer.from("still draining"),
  ], false, drained));
  assert.equal(oversizedThenOpaque.status, 413);
  assert.equal(oversizedThenOpaque.json.code, "payload_too_large");
  assert.equal(oversizedThenOpaque.headers["cache-control"], "no-store");
  assert.equal(drained.length, 3);
  assert.equal(drained[2].toString(), "still draining");

  assert.equal(readBoost(home), originalBoost);
  assert.deepEqual(readTuning(home), originalTuning);
  assert.deepEqual(diagnostics, []);
});

test("an unfinished Boost body returns a fixed terminal 408 without changing either setting", async (t) => {
  const home = temporaryHome(t);
  const originalBoost = readBoost(home);
  const originalTuning = readTuning(home);
  const diagnostics = [];
  const handler = createBoostRequestHandler({
    resolveHome: () => home,
    bodyTimeoutMs: 70,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  const request = await withServer(t, handler);
  const partial = Buffer.from('{"rewind":true,"padding":"partial');
  const started = Date.now();
  const result = await new Promise((resolve, reject) => {
    const outgoing = http.request({
      host: "127.0.0.1",
      port: request.port,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(partial.length + 40),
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
    outgoing.flushHeaders();
    outgoing.write(partial);
  });
  assert.ok(Date.now() - started >= 40, "the incomplete body was not timed out before its deadline");
  assert.equal(result.status, 408);
  assert.equal(result.headers.connection, "close");
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(Number(result.headers["content-length"]), Buffer.byteLength(result.raw));
  assert.deepEqual(result.json, {
    ok: false,
    code: "request_timeout",
    error: "Request body timed out before it finished. Nothing was changed.",
  });
  assert.equal(readBoost(home), originalBoost);
  assert.deepEqual(readTuning(home), originalTuning);
  assert.deepEqual(diagnostics, []);
  const fresh = await request({ method: "GET" });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.json.enabled, originalBoost);
  assert.equal(fresh.json.rewind, originalTuning.rewind === true);
});
