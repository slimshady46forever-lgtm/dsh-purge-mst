import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  UNLOCKED_UI_CSP,
  UNLOCKED_UI_PATHS,
  createUnlockedUiHandler,
} from "../lib/unlocked-ui.js";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  STATUS_VIEWS,
  UNLOCKED_API_PATH,
  createUnlockedController,
  deriveView,
  normalizeStatus,
  retryAfterMs,
} from "../lib/unlocked-ui/app.js";
import { installWebServer } from "../lib/index.js";

const REV_A = `rev1:${"a".repeat(64)}`;
const REV_B = `rev1:${"b".repeat(64)}`;
const REV_C = `rev1:${"c".repeat(64)}`;

const attached = (overrides = {}) => ({ hooks: true, steering: true, guard: true, budget: true, ...overrides });

function basePayload(overrides = {}) {
  return {
    ok: true,
    schema: 1,
    preset: "unrestricted",
    profile: "continuity-v2",
    status: "active",
    enabled: true,
    tuningActive: true,
    mismatchedTuning: [],
    snapshotPresent: true,
    activatedAt: "2026-12-29T09:17:36.492Z",
    correctionLimit: 8,
    revision: REV_B,
    layers: { steering: true, refusalRetry: true, refusalGuard: true, correctionBudget: true },
    attached: attached(),
    changed: true,
    ...overrides,
  };
}

const active = (overrides = {}) => basePayload(overrides);
const off = (overrides = {}) => basePayload({
  status: "off", enabled: false, tuningActive: false, snapshotPresent: false, activatedAt: null, revision: REV_A, layers: {}, ...overrides,
});
const partial = (overrides = {}) => basePayload({
  status: "partial", enabled: true, tuningActive: false, mismatchedTuning: ["rewind", "refusalRetry"], revision: REV_C, layers: {}, ...overrides,
});
const restart = (overrides = {}) => basePayload({
  status: "restart_required", attached: attached({ hooks: false, guard: false }), layers: {}, ...overrides,
});

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function createClock() {
  let time = 0;
  let nextId = 1;
  const tasks = new Map();
  return {
    now: () => time,
    setTimeout(callback, delay) {
      const id = nextId;
      nextId += 1;
      tasks.set(id, { callback, at: time + Math.max(0, delay) });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    advance(milliseconds) {
      time += milliseconds;
      for (;;) {
        const due = [...tasks.entries()].filter(([, task]) => task.at <= time).sort((a, b) => a[1].at - b[1].at);
        if (due.length === 0) break;
        const [id, task] = due[0];
        tasks.delete(id);
        task.callback();
      }
    },
    pending: () => tasks.size,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function controllerHarness(steps, options = {}) {
  const clock = createClock();
  const calls = [];
  async function request(url, requestOptions) {
    const call = {
      url,
      method: requestOptions.method,
      headers: { ...requestOptions.headers },
      body: requestOptions.body === undefined ? undefined : JSON.parse(requestOptions.body),
      options: requestOptions,
    };
    calls.push(call);
    const next = steps.shift();
    if (next === undefined) throw new Error(`Unexpected request: ${call.method}`);
    return typeof next === "function" ? next(call) : next;
  }
  const controller = createUnlockedController({ request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, ...options });
  return { controller, clock, calls };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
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
  return (pathname = "/", { method = "GET", body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(body);
    const requestHeaders = { ...headers };
    if (payload) requestHeaders["content-length"] = String(payload.length);
    const outgoing = http.request({ host: "127.0.0.1", port: address.port, path: pathname, method, headers: requestHeaders }, (incoming) => {
      const chunks = [];
      incoming.on("data", (chunk) => chunks.push(chunk));
      incoming.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(raw); } catch { /* asset or non-JSON error */ }
        resolve({ status: incoming.statusCode, headers: incoming.headers, raw, json });
      });
    });
    outgoing.on("error", reject);
    if (payload) outgoing.write(payload);
    outgoing.end();
  });
}

function mountPluginRoutes(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-unlocked-ui-"));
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
  installWebServer(ctx, { enabled: true }, { commands: [] }, {
    hooksAttached: true,
    steeringAttached: true,
    guardAttached: true,
    coordinator: {},
  });
  t.after(() => cleanup?.());
  return routes;
}

test("fixed UI assets have a strict GET-only, same-origin-safe HTTP surface", async (t) => {
  const handle = createUnlockedUiHandler();
  const request = await withServer(t, handle);
  const expectedTypes = new Map([
    ["/dsh-purge/unlocked/ui", "text/html; charset=utf-8"],
    ["/dsh-purge/unlocked/ui/app.js", "text/javascript; charset=utf-8"],
    ["/dsh-purge/unlocked/ui/app.css", "text/css; charset=utf-8"],
  ]);

  for (const [pathname, contentType] of expectedTypes) {
    const observed = await request(pathname);
    assert.equal(observed.status, 200, pathname);
    assert.equal(observed.headers["content-type"], contentType);
    assert.equal(observed.headers["cache-control"], "no-store");
    assert.equal(observed.headers["x-content-type-options"], "nosniff");
    assert.equal(observed.headers["referrer-policy"], "no-referrer");
    assert.equal(observed.headers["content-length"], String(Buffer.byteLength(observed.raw)));
    if (pathname.endsWith("/ui")) assert.equal(observed.headers["content-security-policy"], UNLOCKED_UI_CSP);
    else assert.equal(observed.headers["content-security-policy"], undefined);
  }

  const html = await request("/dsh-purge/unlocked/ui");
  assert.match(html.raw, /^<!doctype html>/i);
  assert.match(html.raw, /<script type="module" src="\/dsh-purge\/unlocked\/ui\/app\.js"><\/script>/);
  assert.match(html.raw, /<link rel="stylesheet" href="\/dsh-purge\/unlocked\/ui\/app\.css">/);
  assert.match(html.raw, /role="alert"/);
  assert.match(html.raw, /aria-live="polite"/);
  assert.match(html.raw, /<dialog\b/);
  assert.equal((await request("/dsh-purge/unlocked/ui?fresh=1")).status, 200, "query text does not select an asset");

  assert.equal((await request("/dsh-purge/unlocked/ui/other.js")).status, 404);
  assert.equal((await request("/dsh-purge/unlocked/ui/../index.js")).status, 404);
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    for (const pathname of UNLOCKED_UI_PATHS) {
      const refused = await request(pathname, { method });
      assert.equal(refused.status, 405, `${method} ${pathname}`);
      assert.equal(refused.headers.allow, "GET");
      assert.equal(refused.headers["cache-control"], "no-store");
      assert.equal(refused.headers["x-content-type-options"], "nosniff");
      assert.equal(refused.headers["referrer-policy"], "no-referrer");
      if (method !== "HEAD") assert.equal(refused.json.code, "method_not_allowed");
    }
  }
});

test("shipped UI sources use external allow-listed assets and contain no active-content sinks", () => {
  const dir = path.join(process.cwd(), "lib", "unlocked-ui");
  const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  const script = fs.readFileSync(path.join(dir, "app.js"), "utf8");
  const style = fs.readFileSync(path.join(dir, "app.css"), "utf8");
  const htmlWithoutExternalScript = html.replace(/<script\s+type="module"\s+src="\/dsh-purge\/unlocked\/ui\/app\.js"><\/script>/g, "");

  assert.doesNotMatch(html, /<style\b|<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(htmlWithoutExternalScript, /<script\b/i);
  assert.doesNotMatch(html, /<[^>]+\s(?:style|on[a-z]+)\s*=/i);
  assert.doesNotMatch(html, /(?:javascript|data):/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.doesNotMatch(html, /<iframe\b|<object\b|<embed\b|<form\b/i);
  assert.doesNotMatch(script, /\b(?:eval|Function)\s*\(|\.(?:inner|outer)HTML\b|insertAdjacentHTML|document\.write\b|\bsrcdoc\b|document\.cookie|localStorage|sessionStorage|indexedDB|\b(?:fetch|WebSocket|EventSource)\s*\(\s*["'`]https?:/);
  assert.doesNotMatch(script, /\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/);
  assert.doesNotMatch(style, /url\s*\(|@import\b|expression\s*\(/i);
  assert.match(style, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(style, /@media\s*\(forced-colors:\s*active\)/);
  assert.match(style, /:dir\(rtl\)/);
  assert.match(style, /min-block-size:\s*44px/);
});

test("plugin mounting keeps all three UI assets owner-only and origin-fenced", async (t) => {
  const routes = mountPluginRoutes(t);
  for (const pathname of UNLOCKED_UI_PATHS) assert.equal(routes.has(pathname), true, pathname);
  const request = await withServer(t, (incoming, response) => {
    const route = routes.get(String(incoming.url).split("?", 1)[0]);
    if (!route) { response.writeHead(404); response.end(); return; }
    return route(incoming, response);
  });

  for (const pathname of UNLOCKED_UI_PATHS) {
    const anonymous = await request(pathname);
    assert.equal(anonymous.status, 401, `${pathname} anonymous`);
    const guest = await request(pathname, { headers: { authorization: "Bearer guest" } });
    assert.equal(guest.status, 403, `${pathname} guest`);
    for (const hostile of [
      { authorization: "Bearer owner", origin: "http://attacker.example" },
      { authorization: "Bearer owner", "sec-fetch-site": "cross-site" },
      { authorization: "Bearer owner", origin: "null" },
    ]) {
      const denied = await request(pathname, { headers: hostile });
      assert.equal(denied.status, 403, `${pathname} cross-origin`);
    }
    const owner = await request(pathname, { headers: { authorization: "Bearer owner" } });
    assert.equal(owner.status, 200, `${pathname} owner`);
    assert.equal(owner.headers["cache-control"], "no-store");
    assert.equal(owner.headers["x-content-type-options"], "nosniff");
  }
});

test("status projection distinguishes all five observations and exposes names only", () => {
  const activeInput = active({ snapshot: { tuning: { secretValue: "must-not-escape" } }, diagnostic: "private-server-text" });
  const observedActive = normalizeStatus(activeInput);
  assert.deepEqual(observedActive, {
    status: "active",
    enabled: true,
    revision: REV_B,
    profile: "continuity-v2",
    mismatchedTuning: [],
    attached: { hooks: true, steering: true, guard: true, budget: true },
  });
  assert.equal(JSON.stringify(observedActive).includes("must-not-escape"), false);
  assert.equal(JSON.stringify(observedActive).includes("private-server-text"), false);
  assert.equal(Object.isFrozen(observedActive), true);

  const observedOff = normalizeStatus(off({ mismatchedTuning: ["rewind"] }));
  assert.deepEqual(observedOff.mismatchedTuning, [], "off does not leak stale disk drift as an active-state list");
  const views = {
    off: deriveView({ phase: "ready", status: observedOff }),
    active: deriveView({ phase: "ready", status: observedActive }),
    partial: deriveView({ phase: "ready", status: normalizeStatus(partial()) }),
    restart: deriveView({ phase: "ready", status: normalizeStatus(restart()) }),
    unavailable: deriveView({ phase: "unavailable", status: null }),
  };
  assert.deepEqual({ label: views.off.label, tone: views.off.tone, checked: views.off.checked, key: views.off.statusKey }, { label: "Off", tone: "neutral", checked: false, key: "off" });
  assert.match(views.off.detail, /Inherited plugin settings still apply/);
  assert.equal(views.active.label, "On");
  assert.equal(views.active.tone, "success");
  assert.equal(views.active.checked, true);
  assert.match(views.active.detail, /active in this process/);
  assert.equal(views.partial.label, "On, with changes");
  assert.equal(views.partial.tone, "warning");
  assert.equal(views.partial.checked, true);
  assert.match(views.partial.detail, /rewind, refusalRetry/);
  assert.deepEqual(views.partial.mismatchedTuning, ["rewind", "refusalRetry"]);
  assert.equal(views.restart.label, "Restart needed");
  assert.equal(views.restart.tone, "warning");
  assert.notEqual(views.restart.tone, "success");
  assert.equal(views.restart.checked, true);
  assert.match(views.restart.detail, /not fully active/);
  assert.match(views.restart.detail, /runtime hooks, refusal guard/);
  assert.doesNotMatch(views.restart.detail, /steering|correction budget/);
  assert.equal(views.unavailable.label, "Status unavailable");
  assert.equal(views.unavailable.tone, "error");
  assert.equal(views.unavailable.checked, null);
  assert.match(views.unavailable.detail, /can’t confirm whether the preset is on or off/);
  assert.equal(views.unavailable.statusKey, "unavailable");
  assert.equal(deriveView({ phase: "loading", status: null }).checked, null);
  assert.equal(deriveView({ phase: "verifying", status: null }).label, "Confirming status…");
  assert.equal(deriveView({ phase: "confirming", status: observedOff }).checked, false);
  assert.equal(deriveView({ phase: "saving", status: observedOff }).label, "Off");
  for (const [name, view] of Object.entries(STATUS_VIEWS)) assert.equal(view.tone === "success", name === "active");
});

test("malformed or contradictory API observations fail closed", () => {
  const invalid = [
    null,
    [],
    "active",
    active({ ok: false }),
    active({ status: "enabled" }),
    active({ enabled: "true" }),
    active({ revision: "rev1:abc" }),
    active({ revision: `rev2:${"a".repeat(64)}` }),
    active({ revision: `rev1:${"A".repeat(64)}` }),
    active({ profile: "" }),
    active({ profile: 7 }),
    active({ mismatchedTuning: "rewind" }),
    active({ mismatchedTuning: [7] }),
    active({ mismatchedTuning: [""] }),
    active({ mismatchedTuning: new Array(65).fill("rewind") }),
    active({ tuningActive: "yes" }),
    active({ attached: null }),
    active({ attached: { hooks: true, steering: true, guard: true } }),
    active({ attached: attached({ budget: 1 }) }),
    active({ status: "off", enabled: true, tuningActive: false }),
    active({ status: "active", enabled: false }),
    active({ status: "partial", tuningActive: true, mismatchedTuning: ["rewind"] }),
    active({ status: "partial", tuningActive: false, mismatchedTuning: [] }),
    active({ status: "active", attached: attached({ steering: false }) }),
    active({ status: "restart_required", tuningActive: true }),
  ];
  for (const value of invalid) assert.equal(normalizeStatus(value), null, JSON.stringify(value));
  assert.equal(normalizeStatus(restart()).status, "restart_required");
  assert.equal(normalizeStatus(partial()).status, "partial");
  assert.equal(deriveView({ phase: "ready", status: null }).label, "Status unavailable");
  assert.equal(deriveView({ phase: "unexpected", status: null }).label, "Status unavailable");
});

test("a controller reads the fixed same-origin route and never flips before confirmation", async () => {
  const gate = deferred();
  const h = controllerHarness([jsonResponse(off()), () => gate.promise, jsonResponse(active())]);
  const { controller, calls, clock } = h;
  assert.equal(await controller.refresh(), true);
  let current = controller.getState();
  assert.equal(current.phase, "ready");
  assert.equal(current.view.label, "Off");
  assert.equal(current.view.checked, false);
  assert.equal(current.canToggle, true);
  assert.equal(current.canRefresh, true);
  assert.equal(current.verifiedAt, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, UNLOCKED_API_PATH);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[0].headers.accept, "application/json");
  assert.equal(calls[0].headers["content-type"], undefined);
  assert.equal(calls[0].options.credentials, "same-origin");
  assert.equal(calls[0].options.cache, "no-store");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.signal.aborted, false);

  assert.equal(controller.requestToggle(), true);
  assert.equal(controller.requestToggle(), false, "double click cannot open a second write");
  current = controller.getState();
  assert.equal(current.phase, "confirming");
  assert.equal(current.busy, true);
  assert.equal(current.view.checked, false, "dialog does not optimistically flip the switch");
  assert.deepEqual(current.intent, { enabled: true, expectedRevision: REV_A });
  assert.equal(calls.length, 1, "opening confirmation sends nothing");
  assert.equal(controller.cancelIntent(), true);
  current = controller.getState();
  assert.equal(current.phase, "ready");
  assert.equal(current.busy, false);
  assert.equal(current.intent, null);
  assert.equal(current.view.checked, false);
  assert.equal(controller.cancelIntent(), false);
  assert.equal(calls.length, 1, "cancel sends nothing");

  clock.advance(2100);
  assert.equal(controller.requestToggle(), true);
  const pending = controller.confirmToggle();
  await settle();
  current = controller.getState();
  assert.equal(current.phase, "saving");
  assert.equal(current.busy, true);
  assert.equal(current.view.label, "Off", "pending state retains the last confirmed position");
  assert.equal(current.view.checked, false);
  assert.equal(current.canToggle, false);
  assert.equal(current.canRefresh, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].headers["content-type"], "application/json");
  assert.deepEqual(calls[1].body, { enabled: true, expectedRevision: REV_A });
  assert.equal(await controller.refresh(), false, "refresh cannot race a pending mutation");
  gate.resolve(jsonResponse(active()));
  assert.equal(await pending, true);
  current = controller.getState();
  assert.equal(current.phase, "ready");
  assert.equal(current.busy, false);
  assert.equal(current.status.revision, REV_B);
  assert.equal(current.view.label, "On");
  assert.equal(current.view.tone, "success");
  assert.equal(current.view.checked, true);
  assert.equal(current.notice.tone, "success");
  assert.match(current.notice.text, /active in this process/);
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "GET"]);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  assert.equal(clock.pending(), 0);
  controller.dispose();
});

test("turning off a drifted preset uses the fresh revision and warns before destructive restore", async () => {
  const h = controllerHarness([jsonResponse(partial()), jsonResponse(off({ changed: true })), jsonResponse(off())]);
  const { controller, calls } = h;
  await controller.refresh();
  let current = controller.getState();
  assert.equal(current.view.label, "On, with changes");
  assert.deepEqual(current.view.mismatchedTuning, ["rewind", "refusalRetry"]);
  assert.equal(controller.requestToggle(), true);
  assert.deepEqual(controller.getState().intent, { enabled: false, expectedRevision: REV_C });
  assert.equal(await controller.confirmToggle(), true);
  assert.deepEqual(calls[1].body, { enabled: false, expectedRevision: REV_C });
  current = controller.getState();
  assert.equal(current.view.label, "Off");
  assert.equal(current.view.checked, false);
  assert.equal(current.view.tone, "neutral");
  assert.equal(current.notice.tone, "success");
  assert.match(current.notice.text, /Unlocked Mode is off/);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
});

test("a stale revision refreshes for review and never auto-retries the POST", async () => {
  const h = controllerHarness([
    jsonResponse(off()),
    jsonResponse({ ok: false, code: "stale_revision", error: "changed", enabled: false, status: "off", revision: REV_A }, 409),
    jsonResponse(active({ revision: REV_B })),
  ]);
  const { controller, calls, clock } = h;
  await controller.refresh();
  assert.equal(controller.requestToggle(), true);
  assert.equal(await controller.confirmToggle(), true);
  const current = controller.getState();
  assert.equal(current.phase, "ready");
  assert.equal(current.status.revision, REV_B, "the fresh GET, not the conflict body, becomes authoritative");
  assert.equal(current.view.label, "On");
  assert.equal(current.notice.tone, "info");
  assert.match(current.notice.text, /No retry was sent/);
  assert.match(current.notice.text, /review it before choosing again/i);
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "GET"]);
  clock.advance(120000);
  await settle();
  assert.equal(calls.filter((call) => call.method === "POST").length, 1, "waiting and cooldown never replay a conflict");
  assert.equal(calls.length, 3);
  controller.dispose();
});

test("a busy 503 honours Retry-After, reads fresh status, and requires a new user action", async () => {
  const clock = createClock();
  const h = controllerHarness([
    jsonResponse(off()),
    jsonResponse({ ok: false, code: "state_busy", error: "busy" }, 503, { "retry-after": "2" }),
    jsonResponse(off({ revision: REV_C })),
    jsonResponse(off({ revision: REV_C })),
  ], { now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  const { controller, calls } = h;
  await controller.refresh();
  assert.equal(controller.requestToggle(), true);
  assert.equal(await controller.confirmToggle(), true);
  let current = controller.getState();
  assert.equal(current.phase, "ready");
  assert.equal(current.cooldown, true);
  assert.equal(current.canToggle, false);
  assert.equal(current.canRefresh, true);
  assert.equal(current.status.revision, REV_C);
  assert.equal(current.notice.tone, "info");
  assert.match(current.notice.text, /busy and did not apply/);
  assert.match(current.notice.text, /No retry was sent/);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  assert.equal(controller.requestToggle(), false, "cooldown blocks a manual toggle too");
  clock.advance(1999);
  assert.equal(controller.getState().canToggle, false);
  assert.equal(calls.length, 3);
  clock.advance(1);
  await settle();
  current = controller.getState();
  assert.equal(current.cooldown, false);
  assert.equal(current.phase, "ready");
  assert.equal(current.canToggle, true);
  assert.equal(current.notice.tone, "info");
  assert.match(current.notice.text, /busy and did not apply/, "the cooldown read keeps the explanation visible after controls unlock");
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "GET", "GET"]);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1, "only GET is repeated after the cooldown");
  controller.dispose();
});

test("Retry-After accepts bounded delta-seconds and HTTP-dates despite clock skew", async () => {
  const localNow = Date.parse("2026-12-29T10:00:00.000Z");
  assert.equal(retryAfterMs("0", localNow), 1000);
  assert.equal(retryAfterMs("15", localNow), 15000);
  assert.equal(retryAfterMs("060", localNow), 60000);
  assert.equal(retryAfterMs("1200", localNow), 60000);
  assert.equal(retryAfterMs("999999999999999999999999999", localNow), 60000);
  assert.equal(retryAfterMs("", localNow), 1000);
  assert.equal(retryAfterMs("not-a-date", localNow), 1000);
  for (const nonHttpDate of ["+9999", "-5", "12/31/2099", "2026-12-29", "Tue, 32 Dec 2026 10:00:10 GMT", "Tue, 29 Dec 2026 25:00:10 GMT"]) {
    assert.equal(retryAfterMs(nonHttpDate, localNow), 1000, nonHttpDate);
  }
  assert.equal(retryAfterMs("Tue, 29 Dec 2026 10:00:10 GMT", localNow), 10000);
  assert.equal(retryAfterMs("Tuesday, 29-Dec-26 10:00:10 GMT", localNow), 10000, "obsolete RFC 850 date");
  assert.equal(retryAfterMs("Tue Dec 29 10:00:10 2026", localNow), 10000, "asctime date is interpreted as GMT");
  assert.equal(retryAfterMs("Tue, 29 Dec 2026 09:59:50 GMT", localNow), 1000, "past dates use the one-second floor");
  assert.equal(retryAfterMs("Tue, 29 Dec 2026 10:00:10 GMT", localNow + 500000, "Tue, 29 Dec 2026 10:00:00 GMT"), 10000, "server Date beats a skewed local clock");
  assert.equal(retryAfterMs("Tue, 29 Dec 2030 10:00:00 GMT", localNow), 60000, "far-future dates are capped");
  assert.equal(retryAfterMs("Tue, 29 Dec 2026 10:00:10 GMT", localNow, "not-a-date"), 10000, "invalid server Date falls back to local clock");

  const clock = createClock();
  clock.advance(localNow);
  const h = controllerHarness([
    jsonResponse(off()),
    jsonResponse({ ok: false, code: "state_busy" }, 503, {
      "retry-after": "Tue, 29 Dec 2026 10:00:07 GMT",
      "date": "Tue, 29 Dec 2026 10:00:00 GMT",
    }),
    jsonResponse(off({ revision: REV_C })),
    jsonResponse(off({ revision: REV_C })),
  ], { now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  await h.controller.refresh();
  assert.equal(h.controller.requestToggle(), true);
  assert.equal(await h.controller.confirmToggle(), true);
  assert.equal(h.controller.getState().cooldown, true);
  clock.advance(6999);
  assert.equal(h.controller.getState().cooldown, true);
  clock.advance(1);
  await settle();
  assert.equal(h.controller.getState().cooldown, false);
  assert.equal(h.calls.filter((call) => call.method === "POST").length, 1);
  h.controller.dispose();
});

test("background reads preserve actionable feedback while an explicit Check status clears it", async () => {
  const h = controllerHarness([
    jsonResponse(off()),
    jsonResponse({ ok: false, code: "stale_revision" }, 409),
    jsonResponse(active({ revision: REV_B })),
    jsonResponse(active({ revision: REV_B })),
    jsonResponse(off()),
  ]);
  const { controller, calls } = h;
  await controller.refresh();
  assert.equal(controller.requestToggle(), true);
  assert.equal(await controller.confirmToggle(), true);
  const originalNotice = controller.getState().notice;
  assert.equal(originalNotice.tone, "info");
  assert.match(originalNotice.text, /No retry was sent/);

  assert.equal(await controller.refresh({ preserveNotice: true }), true);
  assert.equal(controller.getState().notice, originalNotice, "focus, visibility, and cooldown reads do not erase the stale-revision explanation");
  assert.equal(controller.getState().phase, "ready");
  assert.equal(controller.getState().view.label, "On");

  assert.equal(await controller.refresh(), true);
  assert.equal(controller.getState().notice, null, "an explicit refresh starts a new feedback context");
  assert.equal(controller.getState().view.label, "Off");
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "GET", "GET", "GET"]);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  controller.dispose();
});

test("a timed-out mutation aborts once, reports unknown outcome, and reads fresh status", async () => {
  const clock = createClock();
  let postSignal = null;
  const h = controllerHarness([
    jsonResponse(off()),
    (call) => {
      postSignal = call.options.signal;
      return new Promise((_, reject) => call.options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    },
    jsonResponse(active({ revision: REV_B })),
  ], { now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  const { controller, calls } = h;
  await controller.refresh();
  assert.equal(controller.requestToggle(), true);
  const pending = controller.confirmToggle();
  await settle();
  assert.equal(controller.getState().phase, "saving");
  clock.advance(DEFAULT_REQUEST_TIMEOUT_MS);
  assert.equal(await pending, true);
  const current = controller.getState();
  assert.equal(postSignal.aborted, true);
  assert.equal(current.phase, "ready");
  assert.equal(current.busy, false);
  assert.equal(current.view.label, "On", "final state comes from the successful fresh read");
  assert.equal(current.notice.tone, "error");
  assert.match(current.notice.text, /timed out, so its outcome is unknown/);
  assert.match(current.notice.text, /No retry was sent/);
  assert.equal(current.announcement, "", "the alert is the single assertive announcement of the failed mutation");
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "GET"]);
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  assert.equal(clock.pending(), 0);
  controller.dispose();
});

test("network failure and unreadable 200 confirmations remain unknown until a fresh read", async () => {
  for (const postStep of [
    () => Promise.reject(new TypeError("offline")),
    () => jsonResponse({ ok: true, status: "active" }),
  ]) {
    const h = controllerHarness([jsonResponse(off()), postStep, jsonResponse(off())]);
    const { controller, calls } = h;
    await controller.refresh();
    assert.equal(controller.requestToggle(), true);
    assert.equal(await controller.confirmToggle(), true);
    const current = controller.getState();
    assert.equal(current.phase, "ready");
    assert.equal(current.view.label, "Off");
    assert.equal(current.notice.tone, "error");
    assert.match(current.notice.text, /outcome is unknown/);
    assert.match(current.notice.text, /No retry was sent/);
    assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "GET"]);
    assert.equal(calls.filter((call) => call.method === "POST").length, 1);
    controller.dispose();
  }
});

test("a failed follow-up read never claims success or guesses the resulting mode", async () => {
  for (const firstPost of [jsonResponse(active()), jsonResponse({ ok: false, code: "stale_revision" }, 409)]) {
    const h = controllerHarness([jsonResponse(off()), firstPost, jsonResponse({ ok: false, error: "unavailable" }, 503)]);
    const { controller, calls } = h;
    await controller.refresh();
    assert.equal(controller.requestToggle(), true);
    assert.equal(await controller.confirmToggle(), false);
    const current = controller.getState();
    assert.equal(current.phase, "unavailable");
    assert.equal(current.status, null);
    assert.equal(current.view.label, "Status unavailable");
    assert.equal(current.view.checked, null);
    assert.equal(current.view.tone, "error");
    assert.equal(current.notice.tone, "error");
    assert.match(current.notice.text, /follow-up status check (?:also )?failed/);
    assert.equal(current.busy, false);
    assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "GET"]);
    assert.equal(calls.filter((call) => call.method === "POST").length, 1);
    controller.dispose();
  }
});

test("disposing ignores late GET data and cancels pending timeout work", async () => {
  const gate = deferred();
  let observedSignal = null;
  const h = controllerHarness([(call) => { observedSignal = call.options.signal; return gate.promise; }]);
  const { controller, clock } = h;
  const pending = controller.refresh();
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().canToggle, false);
  controller.dispose();
  assert.equal(observedSignal.aborted, true);
  assert.equal(clock.pending(), 0);
  gate.resolve(jsonResponse(active()));
  assert.equal(await pending, false);
  const current = controller.getState();
  assert.equal(current.phase, "loading");
  assert.equal(current.status, null);
  assert.equal(current.canToggle, false);
  assert.equal(current.refreshing, false, "disposed controller releases pending work and cannot publish a transition");
  controller.dispose();
});
