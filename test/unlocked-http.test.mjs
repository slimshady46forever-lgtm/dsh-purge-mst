import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  UNLOCKED_BODY_LIMIT_BYTES,
  createUnlockedRequestHandler,
} from "../lib/unlocked-http.js";
import { readUnlockedMode, unlockedModeFile } from "../lib/unlocked-mode.js";
import { readTuning, writeTuning } from "../lib/tuning.js";
import { allowPluginRequest, apply, installWebServer } from "../lib/index.js";
import { allowOwnerRequest } from "../lib/owner-admission.js";

const liveRuntime = {
  hooksAttached: true,
  steeringAttached: true,
  guardAttached: true,
  coordinator: {},
};

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-unlocked-http-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function responseCapture() {
  const result = { status: 0, headers: {}, body: "", ended: false };
  return {
    result,
    writeHead(status, headers = {}) {
      result.status = status;
      result.headers = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    },
    end(body = "") {
      result.body += String(body);
      result.ended = true;
    },
  };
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

function installHarness(t, home, options = {}) {
  const diagnostics = [];
  const handler = createUnlockedRequestHandler({
    resolveHome: () => home,
    runtime: liveRuntime,
    onDiagnostic: (code) => diagnostics.push(code),
    ...options,
  });
  return { handler, diagnostics };
}

function mountPluginRoutes(t, runtime = liveRuntime, { childOnly = false, trustedHosts = [] } = {}) {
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
    trustedHosts,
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
    ...(childOnly ? {} : { connection }),
    get(name) {
      if (name === "connection") return childOnly ? undefined : connection;
      if (name === "webServer") return host.webServer;
      return undefined;
    },
    inject(names, callback) {
      if (names.includes("webServer")) callback(host);
    },
  };
  installWebServer(ctx, { enabled: true }, { commands: [] }, runtime);
  t.after(() => cleanup?.());
  return { home, routes, dispose: () => cleanup?.() };
}

test("real HTTP requests expose status, activate reversibly, and restore the original tuning", async (t) => {
  const home = temporaryHome(t);
  const original = writeTuning({ boost: false, injectPosition: "tail", refusalRetry: false }, home);
  const { handler, diagnostics } = installHarness(t, home);
  const request = await withServer(t, handler);

  const initial = await request();
  assert.equal(initial.status, 200);
  assert.match(initial.headers["content-type"], /^application\/json; charset=utf-8$/);
  assert.equal(initial.headers["cache-control"], "no-store");
  assert.equal(initial.json.ok, true);
  assert.equal(initial.json.status, "off");
  assert.equal(initial.json.enabled, false);
  assert.match(initial.json.revision, /^rev1:[0-9a-f]{64}$/);

  const enabled = await request({
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ enabled: true, expectedRevision: initial.json.revision }),
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.json.ok, true);
  assert.equal(enabled.json.enabled, true);
  assert.equal(enabled.json.status, "active");
  assert.equal(enabled.json.tuningActive, true);
  assert.equal(enabled.json.snapshotPresent, true);
  assert.equal(enabled.json.correctionLimit, 8);
  assert.equal(enabled.json.changed, true);
  assert.notEqual(enabled.json.revision, initial.json.revision);
  assert.deepEqual(enabled.json.layers, {
    steering: true,
    refusalRetry: true,
    refusalGuard: true,
    correctionBudget: true,
  });
  const active = await request();
  assert.equal(active.json.status, "active");
  assert.equal(active.json.revision, enabled.json.revision, "status exposes the token for the next write");

  const disabled = await request({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: false, expectedRevision: active.json.revision }),
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.json.ok, true);
  assert.equal(disabled.json.status, "off");
  assert.equal(disabled.json.enabled, false);
  assert.equal(disabled.json.changed, true);
  assert.notEqual(disabled.json.revision, active.json.revision);
  assert.deepEqual(readTuning(home), original);
  assert.deepEqual(diagnostics, []);
});

test("malformed, wrong-type, and oversized POST bodies are rejected without changing state", async (t) => {
  const home = temporaryHome(t);
  const original = writeTuning({ boost: false, refusalRetry: false }, home);
  const { handler, diagnostics } = installHarness(t, home);
  const request = await withServer(t, handler);
  const json = { "content-type": "application/json" };

  for (const contentType of [undefined, "text/plain", "application/x-www-form-urlencoded"]) {
    const headers = contentType ? { "content-type": contentType } : {};
    const response = await request({ method: "POST", headers, body: '{"enabled":true}' });
    assert.equal(response.status, 415);
    assert.deepEqual(response.json, {
      ok: false,
      code: "unsupported_media_type",
      error: "Content-Type must be application/json.",
    });
  }

  const invalidBodies = [
    "",
    "{",
    "null",
    "[]",
    '"true"',
    "{}",
    '{"enabled":"true"}',
    '{"enabled":1}',
    '{"enabled":null}',
  ];
  for (const body of invalidBodies) {
    const response = await request({ method: "POST", headers: json, body });
    assert.equal(response.status, 400, `body ${JSON.stringify(body)} must be rejected`);
    assert.deepEqual(response.json, {
      ok: false,
      code: "invalid_body",
      error: "Body must be JSON with boolean 'enabled'.",
    });
  }

  const oversizedBody = JSON.stringify({ enabled: true, padding: "x".repeat(UNLOCKED_BODY_LIMIT_BYTES) });
  assert.ok(Buffer.byteLength(oversizedBody) > UNLOCKED_BODY_LIMIT_BYTES);
  const oversized = await request({ method: "POST", headers: json, body: oversizedBody });
  assert.equal(oversized.status, 413);
  assert.deepEqual(oversized.json, {
    ok: false,
    code: "payload_too_large",
    error: `Request body must not exceed ${UNLOCKED_BODY_LIMIT_BYTES} bytes.`,
  });

  assert.equal((await request()).json.status, "off");
  assert.deepEqual(readTuning(home), original);
  assert.deepEqual(diagnostics, []);
});

test("unsupported methods return 405 and JSON with an Allow header", async (t) => {
  const home = temporaryHome(t);
  const { handler } = installHarness(t, home);
  const request = await withServer(t, handler);
  for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const response = await request({ method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, "GET, POST");
    assert.deepEqual(response.json, {
      ok: false,
      code: "method_not_allowed",
      error: "Use GET or POST.",
    });
  }
  assert.equal((await request()).json.status, "off");
});

test("state failures return a stable sanitized error while the HTTP server stays responsive", async (t) => {
  const home = temporaryHome(t);
  const file = unlockedModeFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const corrupt = '{"enabled":true,"snapshot":';
  fs.writeFileSync(file, corrupt, "utf8");
  const { handler, diagnostics } = installHarness(t, home);
  const request = await withServer(t, handler);

  const read = await request();
  assert.equal(read.status, 500);
  assert.deepEqual(read.json, {
    ok: false,
    code: "unlocked_mode_error",
    error: "Unlocked Mode state could not be read.",
  });
  assert.equal(read.raw.includes(home), false);
  assert.equal(/unexpected|syntax|json/i.test(read.raw), false);

  const write = await request({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, expectedRevision: `rev1:${"a".repeat(64)}` }),
  });
  assert.equal(write.status, 500);
  assert.deepEqual(write.json, {
    ok: false,
    code: "unlocked_mode_error",
    error: "Unlocked Mode state could not be updated.",
  });
  assert.equal(write.raw.includes(home), false);
  assert.equal(fs.readFileSync(file, "utf8"), corrupt);
  assert.deepEqual(diagnostics, ["unlocked_mode_unreadable", "unlocked_mode_unreadable"]);
});

test("a failing home resolver is logged by category only and cannot leak its message", async (t) => {
  const diagnostics = [];
  const handler = createUnlockedRequestHandler({
    resolveHome: () => { throw Object.assign(new Error("C:\\private\\profile\\secret"), { code: "EACCES" }); },
    runtime: liveRuntime,
    onDiagnostic: (code) => diagnostics.push(code),
  });
  const request = await withServer(t, handler);
  const response = await request();
  assert.equal(response.status, 500);
  assert.deepEqual(response.json, {
    ok: false,
    code: "unlocked_mode_error",
    error: "Unlocked Mode state could not be read.",
  });
  assert.equal(response.raw.includes("private"), false);
  assert.deepEqual(diagnostics, ["EACCES"]);
});

test("host-origin admission rejects rebinding, cross-site, null, and mismatched origins", () => {
  const allowed = responseCapture();
  assert.equal(allowPluginRequest({
    headers: { host: "127.0.0.1:3080", origin: "http://127.0.0.1:3080", "sec-fetch-site": "same-origin" },
  }, allowed, new Set()), true);
  assert.equal(allowed.result.ended, false);

  const deniedRequests = [
    { host: "attacker.example", origin: "http://attacker.example" },
    { host: "127.0.0.1:3080", "sec-fetch-site": "cross-site" },
    { host: "127.0.0.1:3080", origin: "null" },
    { host: "127.0.0.1:3080", origin: "http://127.0.0.1:9999" },
    { host: "127.0.0.1:3080", origin: "not a url" },
    {},
  ];
  for (const headers of deniedRequests) {
    const denied = responseCapture();
    assert.equal(allowPluginRequest({ headers }, denied, new Set()), false, JSON.stringify(headers));
    assert.equal(denied.result.status, 403);
    assert.equal(denied.result.headers["cache-control"], "no-store");
    assert.equal(denied.result.ended, true);
  }
});

test("owner admission accepts only an owner decision and fails closed for unauthenticated callers", () => {
  function decision(value) {
    const ctx = { connection: { admit: typeof value === "function" ? value : () => value } };
    return ctx;
  }
  const owner = decision({ peer: { principal: { kind: "owner" } } });
  const okResponse = responseCapture();
  assert.equal(allowOwnerRequest(owner, {}, okResponse), true);
  assert.equal(okResponse.result.ended, false);

  const cases = [
    [{ peer: { principal: { kind: "guest" } } }, 403, "Host owner access required."],
    [{ rejection: 401 }, 401, "Host owner authentication required."],
    [{ rejection: 403 }, 403, "Host owner authentication required."],
    [{ rejection: 418 }, 503, "Host owner authentication required."],
    [{}, 503, "Host owner authentication is unavailable."],
    [{ peer: { principal: {} } }, 503, "Host owner authentication is unavailable."],
    [null, 503, "Host owner authentication is unavailable."],
  ];
  for (const [admission, status, error] of cases) {
    const response = responseCapture();
    assert.equal(allowOwnerRequest(decision(admission), {}, response), false, JSON.stringify(admission));
    assert.equal(response.result.status, status);
    assert.equal(response.result.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(response.result.body), { ok: false, error });
  }
  for (const ctx of [
    {},
    { connection: {} },
    decision(() => { throw new Error("authentication backend down"); }),
    decision(Promise.resolve({ peer: { principal: { kind: "owner" } } })),
  ]) {
    const response = responseCapture();
    assert.equal(allowOwnerRequest(ctx, {}, response), false);
    assert.equal(response.result.status, 503);
    assert.equal(response.result.body.includes("backend down"), false);
  }
});

test("the installed plugin route composes origin and owner admission before toggling or reporting state", async (t) => {
  const mounted = mountPluginRoutes(t);
  assert.equal(mounted.routes.has("/dsh-purge/unlocked"), true);
  const request = await withServer(t, mounted.routes.get("/dsh-purge/unlocked"));
  const owner = { authorization: "Bearer owner" };
  const json = { "content-type": "application/json" };

  const anonymousRead = await request();
  assert.equal(anonymousRead.status, 401);
  assert.equal(anonymousRead.json.ok, false);
  const anonymousWrite = await request({ method: "POST", headers: json, body: '{"enabled":true}' });
  assert.equal(anonymousWrite.status, 401);

  const guestRead = await request({ headers: { authorization: "Bearer guest" } });
  assert.equal(guestRead.status, 403);
  assert.deepEqual(guestRead.json, { ok: false, error: "Host owner access required." });
  const guestWrite = await request({
    method: "POST",
    headers: { ...json, authorization: "Bearer guest" },
    body: '{"enabled":true}',
  });
  assert.equal(guestWrite.status, 403);
  assert.equal(readUnlockedMode(mounted.home).enabled, false);
  assert.deepEqual(readTuning(mounted.home), {
    boost: true,
    injectPosition: "head",
    askNoBlock: true,
    rewind: false,
    refusalRetry: false,
    refusalDecompose: true,
    refusalSeed: true,
    permissionPatches: true,
    contextManagement: false,
    extraPatches: [],
  });

  for (const extra of [
    { origin: "http://attacker.example" },
    { "sec-fetch-site": "cross-site" },
    { origin: "null" },
  ]) {
    const denied = await request({
      method: "POST",
      headers: { ...json, ...owner, ...extra },
      body: '{"enabled":true}',
    });
    assert.equal(denied.status, 403, JSON.stringify(extra));
    assert.equal(readUnlockedMode(mounted.home).enabled, false);
  }

  const status = await request({ headers: owner });
  assert.equal(status.status, 200);
  assert.equal(status.json.status, "off");

  const enabled = await request({
    method: "POST",
    headers: { ...json, ...owner },
    body: JSON.stringify({ enabled: true, expectedRevision: status.json.revision }),
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.json.status, "active");
  assert.equal(enabled.json.layers.correctionBudget, true);
  assert.equal(readUnlockedMode(mounted.home).enabled, true);

  const invalid = await request({
    method: "POST",
    headers: { ...json, ...owner },
    body: JSON.stringify({ enabled: "false", expectedRevision: enabled.json.revision }),
  });
  assert.equal(invalid.status, 400);
  assert.equal(readUnlockedMode(mounted.home).enabled, true, "invalid input must not disable or alter mode");

  const disabled = await request({
    method: "POST",
    headers: { ...json, ...owner },
    body: JSON.stringify({ enabled: false, expectedRevision: enabled.json.revision }),
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.json.status, "off");
  assert.equal(readUnlockedMode(mounted.home).enabled, false);

  mounted.dispose();
  assert.equal(mounted.routes.size, 0, "route disposer removes all plugin routes");
});

test("the installed routes honor trusted hosts exposed only on the injected host connection", async (t) => {
  const mounted = mountPluginRoutes(t, liveRuntime, { childOnly: true, trustedHosts: ["remote.example"] });
  assert.equal(mounted.routes.has("/dsh-purge/unlocked"), true);
  const request = await withServer(t, mounted.routes.get("/dsh-purge/unlocked"));
  const status = await request({
    headers: { host: "remote.example:43120", authorization: "Bearer owner" },
  });
  assert.equal(status.status, 200);
  assert.equal(status.json.ok, true);
  assert.equal(status.json.status, "off");

  const untrusted = await request({
    headers: { host: "attacker.example:43120", authorization: "Bearer owner" },
  });
  assert.equal(untrusted.status, 403);
  assert.equal(untrusted.json.ok, false);

  for (const pathname of ["/dsh-purge/rules", "/dsh-purge/skills"]) {
    const mountedRoute = await withServer(t, mounted.routes.get(pathname));
    const anonymous = await mountedRoute({
      method: "OPTIONS",
      headers: { host: "remote.example:43120" },
    });
    assert.equal(anonymous.status, 401, `${pathname} must still require owner authentication`);
    const owner = await mountedRoute({
      method: "OPTIONS",
      headers: { host: "remote.example:43120", authorization: "Bearer owner" },
    });
    assert.equal(owner.status, 204, `${pathname} must use the injected host connection for owner admission`);
  }
});

test("disabled plugin activation registers no stream interceptor while its owner routes remain disposable", (t) => {
  const home = temporaryHome(t);
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });
  const events = new Map();
  const routes = new Map();
  const effects = [];
  const connection = { trustedHosts: [], admit: () => ({ peer: { principal: { kind: "owner" } } }) };
  const host = {
    connection,
    webServer: {
      host: "127.0.0.1",
      protocol: "http:",
      register(spec) {
        routes.set(spec.path, spec.handler);
        return () => routes.delete(spec.path);
      },
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") effects.push(dispose);
      return dispose;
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
      if (names.includes("webServer")) return callback(host);
      return undefined;
    },
    on(name, listener) {
      const listeners = events.get(name) || [];
      listeners.push(listener);
      events.set(name, listeners);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") effects.push(dispose);
      return dispose;
    },
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    apply(ctx, { enabled: false });
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(events.get("llm/stream")?.length || 0, 0);
  assert.equal(routes.has("/dsh-purge/unlocked"), true);
  for (const dispose of effects.reverse()) dispose();
  assert.equal(routes.size, 0);
});

test("interrupted and post-overflow body reads preserve failure order without changing state", async (t) => {
  const home = temporaryHome(t);
  const original = writeTuning({ boost: false, refusalRetry: false }, home);
  const { handler, diagnostics } = installHarness(t, home);
  const headers = { "content-type": "application/json; charset=utf-8" };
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
    const response = responseCapture();
    await handler(request, response);
    assert.equal(response.result.ended, true);
    return {
      status: response.result.status,
      headers: response.result.headers,
      json: JSON.parse(response.result.body),
    };
  };

  const completeLooking = JSON.stringify({ enabled: true, expectedRevision: `rev1:${"a".repeat(64)}` });
  const interrupted = await send(requestFrom([Buffer.from(completeLooking)], true));
  assert.equal(interrupted.status, 400);
  assert.deepEqual(interrupted.json, {
    ok: false,
    code: "invalid_body",
    error: "Body must be JSON with boolean 'enabled'.",
  });

  const oversizedThenReset = await send(requestFrom([Buffer.from("x".repeat(UNLOCKED_BODY_LIMIT_BYTES + 1))], true));
  assert.equal(oversizedThenReset.status, 413);
  assert.deepEqual(oversizedThenReset.json, {
    ok: false,
    code: "payload_too_large",
    error: `Request body must not exceed ${UNLOCKED_BODY_LIMIT_BYTES} bytes.`,
  });

  // Once the limit is crossed, later chunks must not be coerced or parsed.
  const drained = [];
  const oversizedThenOpaque = await send(requestFrom([
    Buffer.alloc(UNLOCKED_BODY_LIMIT_BYTES + 1, 0x78),
    { toString() { throw new Error("must not coerce a post-overflow chunk"); } },
    Buffer.from("still draining"),
  ], false, drained));
  assert.equal(oversizedThenOpaque.status, 413);
  assert.equal(oversizedThenOpaque.json.code, "payload_too_large");
  assert.equal(oversizedThenOpaque.headers["cache-control"], "no-store");
  assert.equal(drained.length, 3);
  assert.equal(drained[2].toString(), "still draining");

  const current = await send({ method: "GET", headers: {} });
  assert.equal(current.status, 200);
  assert.equal(current.json.status, "off");
  assert.deepEqual(readTuning(home), original);
  assert.deepEqual(diagnostics, []);
});

test("an unfinished Unlocked body returns a fixed terminal 408 without changing either setting", async (t) => {
  const home = temporaryHome(t);
  const originalTuning = writeTuning({ boost: false, refusalRetry: false }, home);
  const originalMode = readUnlockedMode(home).enabled;
  const { handler, diagnostics } = installHarness(t, home, { bodyTimeoutMs: 70 });
  const request = await withServer(t, handler);
  const partial = Buffer.from('{"enabled":true,"expectedRevision":"partial');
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
  assert.equal(readUnlockedMode(home).enabled, originalMode);
  assert.deepEqual(readTuning(home), originalTuning);
  const fresh = await request({ method: "GET" });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.json.status, originalMode ? "on" : "off");
  assert.deepEqual(diagnostics, []);
});
