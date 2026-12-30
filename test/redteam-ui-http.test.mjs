import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { apply, createRedteamApiHandler } from "../lib/redteam/ui.js";
import { markConnectionClosing, isConnectionClosing } from "../lib/http-response.js";
import {
  allowPluginRequest,
  authorityHostname,
  hostTrustedHosts,
  isLoopbackHostname,
  trustedHostnames,
} from "../lib/request-authority.js";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const OVERFLOW_DRAIN_BYTES = 2 * 1024 * 1024;

function responseCapture() {
  return {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    socket: null,
    status: undefined,
    headers: undefined,
    raw: "",
    writeHead(status, headers) {
      this.status = status;
      this.headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
      this.headersSent = true;
      return this;
    },
    end(chunk = "") {
      this.raw += String(chunk);
      this.writableEnded = true;
      return this;
    },
  };
}

function mountRedteam(options = {}) {
  let route;
  let admitCalls = 0;
  const connection = {
    trustedHosts: options.trustedHosts || [],
    admit() {
      admitCalls += 1;
      return options.admit ? options.admit() : { peer: { principal: { kind: "owner" } } };
    },
  };
  const ctx = {
    __dshpEnvAdaptPreStep: true,
    redteam: options.store || {},
    webServer: {
      host: options.host || "127.0.0.1",
      register(spec) {
        route = spec;
        return () => {};
      },
    },
    effect(fn) {
      return fn();
    },
    get(name) {
      if (name === "connection") return connection;
      if (options.services && Object.hasOwn(options.services, name)) return options.services[name];
      return undefined;
    },
  };
  apply(ctx);
  assert.ok(route, "red-team API route registered");
  if (options.bodyTimeoutMs !== undefined) {
    // The mounted entry point above always uses its default. This explicit
    // handler factory seam exercises the same route code with a short deadline.
    route = { ...route, handler: createRedteamApiHandler(ctx, options.store || {}, { bodyTimeoutMs: options.bodyTimeoutMs }) };
  }
  return { handler: route.handler, get admitCalls() { return admitCalls; } };
}

async function withMounted(options, run) {
  const mounted = mountRedteam(options);
  const sockets = [];
  const server = http.createServer((req, res) => {
    sockets.push(req.socket);
    Promise.resolve(mounted.handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(599, { "content-type": "text/plain" });
      if (!res.writableEnded) res.end("unhandled test handler failure");
      else res.destroy();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    return await run({ handler: mounted.handler, admitCalls: () => mounted.admitCalls, port: server.address().port, sockets });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

function request(port, { method = "POST", headers = {}, body, agent } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port, path: "/redteam/api", method, headers, agent,
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json;
        try { json = JSON.parse(raw); } catch { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function rawExchange(port, payload, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let raw = Buffer.alloc(0);
    let socketError = null;
    let settled = false;
    const socket = net.connect({ host: "127.0.0.1", port });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`raw exchange timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    socket.once("connect", () => socket.write(payload));
    socket.on("data", (chunk) => { raw = Buffer.concat([raw, chunk]); });
    socket.on("error", (error) => { socketError = error; });
    socket.on("close", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ raw: raw.toString("utf8"), error: socketError });
    });
  });
}

function parseJsonResponse(raw) {
  const split = raw.indexOf("\r\n\r\n");
  assert.ok(split > 0, "raw HTTP response includes headers");
  const lines = raw.slice(0, split).split("\r\n");
  const status = Number(lines.shift().split(" ")[1]);
  const headers = Object.fromEntries(lines.map((line) => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()];
  }));
  const body = raw.slice(split + 4);
  return { status, headers, body, json: JSON.parse(body) };
}

test("shared authority normalizes loopback and trusted hosts and rejects unsafe origins", () => {
  assert.equal(authorityHostname("LOCALHOST.:43120"), "localhost");
  assert.equal(authorityHostname("[::1]:43120"), "::1");
  assert.equal(authorityHostname("127.0.0.1:99999"), "");
  assert.equal(isLoopbackHostname("127.8.9.10"), true);
  assert.equal(isLoopbackHostname("::1"), true);
  assert.equal(isLoopbackHostname("::ffff:7f00:1"), true);
  assert.equal(isLoopbackHostname("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackHostname("evil.example"), false);
  const hosts = trustedHostnames("0.0.0.0", ["Desk.Example:43120", "bad/host"]);
  assert.equal(hosts.has("desk.example"), true);
  assert.equal(hosts.has("bad/host"), false);
  assert.deepEqual(hostTrustedHosts(
    { get(name) { return name === "connection" ? { trustedHosts: ["desk.example", "", 3, "desk.example"] } : undefined; } },
    { connection: { trustedHosts: ["other.example"] } },
  ), ["desk.example", "other.example"]);

  const allowedCases = [
    { host: "127.0.0.1:3080" },
    { host: "127.0.0.1:3080", origin: "http://127.0.0.1:3080", "sec-fetch-site": "same-origin" },
    { host: "localhost:3080", origin: "http://localhost:3080" },
    { host: "[::1]:3080", origin: "http://[::1]:3080", "sec-fetch-site": "same-site" },
    { host: "desk.example:43120", origin: "http://desk.example:43120" },
    { host: "app.example:443", origin: "https://app.example" },
    { host: "app.example:80", origin: "http://app.example" },
    { host: "localhost:80", origin: "http://localhost" },
    { host: "[::1]:80", origin: "http://[::1]" },
  ];
  for (const headers of allowedCases) {
    const response = responseCapture();
    assert.equal(allowPluginRequest({ headers }, response, new Set(["desk.example", "app.example"])), true, JSON.stringify(headers));
    assert.equal(response.headersSent, false);
  }
  const secureResponse = responseCapture();
  assert.equal(allowPluginRequest({
    headers: { host: "localhost:3080", origin: "https://localhost:3080" },
    socket: { encrypted: true },
  }, secureResponse, new Set(["desk.example"])), true);
  const deniedCases = [
    {},
    { host: "attacker.example", origin: "http://attacker.example" },
    { host: "127.0.0.1:3080", origin: "null" },
    { host: "127.0.0.1:3080", origin: "app://dsh" },
    { host: "127.0.0.1:3080", origin: "file:///tmp/index.html" },
    { host: "127.0.0.1:3080", origin: "http://127.0.0.1:9999" },
    { host: "127.0.0.1:3080", origin: "http://127.0.0.1:3080.evil.example" },
    { host: "localhost:3080", origin: "https://localhost:3080" },
    { host: "127.0.0.1:3080", origin: "not a url" },
    { host: "127.0.0.1:3080", "sec-fetch-site": "cross-site" },
    { host: "desk.example:43120", origin: "http://desk.example:43121" },
    { host: "app.example:80", origin: "https://app.example" },
    { host: "app.example:443", origin: "http://app.example" },
    { host: "app.example:443", origin: "https://app.example:444" },
  ];
  for (const headers of deniedCases) {
    const response = responseCapture();
    assert.equal(allowPluginRequest({ headers }, response, new Set(["desk.example", "app.example"])), false, JSON.stringify(headers));
    assert.equal(response.status, 403);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
    assert.deepEqual(JSON.parse(response.raw), { ok: false, error: "cross-origin blocked" });
  }
  const downgradeResponse = responseCapture();
  assert.equal(allowPluginRequest({
    headers: { host: "localhost:3080", origin: "http://localhost:3080" },
    socket: { encrypted: true },
  }, downgradeResponse, new Set(["desk.example"])), false);
  assert.equal(downgradeResponse.status, 403);
});

test("the mounted red-team route preserves normal results and business errors", async () => {
  await withMounted({}, async ({ port }) => {
    const business = await request(port, {
      headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "addVuln" }),
    });
    assert.equal(business.status, 200);
    assert.deepEqual(business.json, { ok: false, error: "select or create an engagement at the top first" });
    assert.equal(business.headers["cache-control"], "no-store");
    assert.match(business.headers["content-type"], /^application\/json/);

    const ordinary = await request(port, {
      headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "noSuchReadOnlyOp" }),
    });
    assert.equal(ordinary.status, 200);
    assert.deepEqual(ordinary.json, { ok: true, items: [], total: 0, stats: null, segments: [], stages: [], roles: [] });

    const wrongMethod = await request(port, { method: "GET" });
    assert.equal(wrongMethod.status, 405);
    assert.deepEqual(wrongMethod.json, { ok: false, error: "POST only" });
  });
});

test("real red-team requests enforce Host, Origin, and fetch-site policy without a loopback bypass", async () => {
  await withMounted({ trustedHosts: ["desk.example:43120", "app.example"] }, async ({ port, sockets, admitCalls }) => {
    const portOrigin = `http://127.0.0.1:${port}`;
    for (const headers of [
      { origin: portOrigin, "sec-fetch-site": "same-origin" },
      { host: `localhost:${port}`, origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" },
      { host: "desk.example:43120", origin: "http://desk.example:43120", "sec-fetch-site": "same-origin" },
      { host: "app.example:443", origin: "https://app.example", "sec-fetch-site": "same-origin" },
      { host: "localhost:80", origin: "http://localhost", "sec-fetch-site": "same-origin" },
    ]) {
      const response = await request(port, {
        headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ op: "addVuln" }),
      });
      assert.equal(response.status, 200, JSON.stringify(headers));
      assert.equal(response.json.ok, false);
      assert.equal(response.json.error, "select or create an engagement at the top first");
    }
    const allowedAdmissions = admitCalls();
    assert.equal(sockets.length, 5);

    const deniedHeaders = [
      { host: "attacker.example", origin: "http://attacker.example" },
      { origin: "null" },
      { origin: `https://127.0.0.1:${port}` },
      { origin: "app://dsh" },
      { origin: "file:///tmp/index.html" },
      { origin: `http://127.0.0.1:${port + 1}` },
      { origin: "http://127.0.0.1.evil.example" },
      { origin: "not a url" },
      { "sec-fetch-site": "cross-site" },
      { host: "desk.example:43120", origin: "http://desk.example:43121" },
      { host: "desk.example.evil:43120", origin: "http://desk.example.evil:43120" },
      { host: "app.example:80", origin: "https://app.example" },
      { host: "app.example:443", origin: "http://app.example" },
    ];
    for (const headers of deniedHeaders) {
      const response = await request(port, {
        headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ op: "addVuln" }),
      });
      assert.equal(response.status, 403, JSON.stringify(headers));
      assert.deepEqual(response.json, { ok: false, error: "cross-origin blocked" });
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
    }
    assert.equal(admitCalls(), allowedAdmissions + deniedHeaders.length);
    assert.equal(sockets.slice(allowedAdmissions).length, deniedHeaders.length);

    const unsupportedMediaTypes = [
      {},
      { "content-type": "text/plain" },
      { "content-type": "application/x-www-form-urlencoded" },
      { "content-type": "multipart/form-data" },
    ];
    const countBeforeMedia = admitCalls();
    for (const headers of unsupportedMediaTypes) {
      const response = await request(port, {
        headers: { ...headers, origin: portOrigin }, body: JSON.stringify({ op: "addVuln" }),
      });
      assert.equal(response.status, 415, JSON.stringify(headers));
      assert.deepEqual(response.json, {
        ok: false, code: "unsupported_media_type", error: "Request body must use application/json.",
      });
      assert.equal(response.headers["cache-control"], "no-store");
    }
    assert.equal(admitCalls(), countBeforeMedia + unsupportedMediaTypes.length);
  });
});

test("red-team JSON input and unreadable bodies return fixed errors without echoing diagnostics", async () => {
  await withMounted({}, async ({ port }) => {
    const invalidJson = await request(port, { headers: { "content-type": "application/json" }, body: "{" });
    assert.equal(invalidJson.status, 400);
    assert.deepEqual(invalidJson.json, { ok: false, code: "invalid_json", error: "Request body must be valid JSON." });
    assert.equal(invalidJson.headers["cache-control"], "no-store");
    for (const body of ["null", "[]", "42", "true", "\"text\""]) {
      const invalidShape = await request(port, { headers: { "content-type": "application/json" }, body });
      assert.equal(invalidShape.status, 400, body);
      assert.deepEqual(invalidShape.json, { ok: false, code: "invalid_request", error: "Request body must be a JSON object." });
    }
    for (const body of ["", "  \r\n\t"]) {
      const empty = await request(port, { headers: { "content-type": "application/json" }, body });
      assert.equal(empty.status, 200, JSON.stringify(body));
      assert.deepEqual(empty.json, { ok: false, error: "missing op" });
    }
  });

  const mounted = mountRedteam();
  const socket = { destroyed: false };
  const failingRequest = {
    method: "POST", headers: { host: "127.0.0.1:3080", "content-type": "application/json; charset=utf-8" }, socket,
    async *[Symbol.asyncIterator]() {
      const error = new Error("private filesystem read token");
      error.code = "EIO";
      throw error;
    },
  };
  const first = responseCapture();
  await mounted.handler(failingRequest, first);
  assert.equal(first.status, 400);
  assert.deepEqual(JSON.parse(first.raw), { ok: false, code: "invalid_body", error: "Request body could not be read." });
  assert.equal(first.raw.includes("private"), false);

  const second = responseCapture();
  await mounted.handler({ method: "POST", headers: { host: "127.0.0.1:3080", "content-type": "application/json" }, socket: { destroyed: false } }, second);
  assert.equal(second.status, 400);
  assert.deepEqual(JSON.parse(second.raw), { ok: false, code: "invalid_body", error: "Request body could not be read." });
});

test("a connection marked by an abandoned reader is ignored before admission or body access", async () => {
  const mounted = mountRedteam();
  const socket = { destroyed: false };
  const request = {
    method: "POST", headers: { host: "127.0.0.1:3080" }, socket,
    async *[Symbol.asyncIterator]() { throw new Error("body must not be consumed"); },
  };
  markConnectionClosing(request);
  const response = responseCapture();
  await mounted.handler(request, response);
  assert.equal(isConnectionClosing(request), true);
  assert.equal(mounted.admitCalls, 0);
  assert.equal(response.headersSent, false);
  assert.equal(response.raw, "");
});

test("an unexpected red-team operation failure is a fixed 500 with a code-only diagnostic", async () => {
  const error = new Error("private /srv/dsh-redteam-token");
  error.code = "EACCES";
  const store = Object.defineProperty({}, "root", { get() { throw error; } });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.join(" ")); };
  try {
    await withMounted({ store }, async ({ port }) => {
      const response = await request(port, {
        headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "platformConfigGet" }),
      });
      assert.equal(response.status, 500);
      assert.deepEqual(response.json, {
        ok: false,
        code: "redteam_operation_failed",
        error: "The red-team operation could not be completed.",
      });
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
      for (const forbidden of ["private", "dsh-redteam-token", "EACCES", "/srv/"]) assert.equal(response.raw.includes(forbidden), false);
    });
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(warnings, ["[dsh-purge] red-team api failed/EACCES"]);
});

test("a missing skill keeps its normal business error without a read-failure warning", async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.join(" ")); };
  try {
    await withMounted({}, async ({ port }) => {
      const missing = "missing-round15-private-sentinel";
      const response = await request(port, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "skillRead", name: missing }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(response.json, { ok: false, error: `skill not found: ${missing}` });
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
    });
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(warnings, []);
});

test("red-team skill reads reject traversal and linked entries while keeping bundled skills usable", async (t) => {
  const pluginDir = fileURLToPath(new URL("../skills/redteam", import.meta.url));
  const outsideDir = mkdtempSync(join(tmpdir(), "dshp-round19-skills-"));
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const marker = `ROUND19_PRIVATE_SKILL_${tag}`;
  const privateFile = join(outsideDir, `private-${tag}.md`);
  const externalLink = `round19-external-${tag}.md`;
  const internalLink = `round19-internal-${tag}.md`;
  const warnings = [];
  const originalWarn = console.warn;
  const links = [];
  writeFileSync(privateFile, `---\nname: private-${tag}\ndescription: ${marker}\n---\n${marker}\n`);
  const traversal = relative(pluginDir, privateFile.slice(0, -3)).split(sep).join("/");
  try {
    for (const [link, target] of [
      [externalLink, privateFile],
      [internalLink, join(pluginDir, "nuclei-scan.md")],
    ]) {
      try {
        symlinkSync(target, join(pluginDir, link), "file");
        links.push(join(pluginDir, link));
      } catch (error) {
        if (!["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) throw error;
      }
    }
    const linked = links.length === 2;
    console.warn = (...args) => { warnings.push(args.join(" ")); };
    await withMounted({}, async ({ port }) => {
      const call = (body) => request(port, { headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      for (const name of [traversal, `${traversal}.md`, "../../README", "..\\..\\README", privateFile, "nuclei-scan\u0000.txt"]) {
        const response = await call({ op: "skillRead", name });
        assert.equal(response.status, 200);
        assert.deepEqual(response.json, { ok: false, error: `skill not found: ${name}` });
        assert.equal(response.headers["cache-control"], "no-store");
        assert.equal(response.raw.includes(marker), false);
      }
      for (const name of ["nuclei-scan", "nuclei-scan.md"]) {
        const response = await call({ op: "skillRead", name });
        assert.equal(response.status, 200);
        assert.equal(response.json.ok, true);
        assert.equal(response.json.name, "nuclei-scan");
        assert.equal(response.json.content, readFileSync(join(pluginDir, "nuclei-scan.md"), "utf8"));
      }
      if (linked) {
        for (const name of [externalLink, externalLink.slice(0, -3), internalLink]) {
          const response = await call({ op: "skillRead", name });
          assert.equal(response.status, 200);
          assert.deepEqual(response.json, { ok: false, error: `skill not found: ${name}` });
          assert.equal(response.raw.includes(marker), false);
        }
        const catalog = await call({ op: "skillCatalog" });
        assert.equal(catalog.status, 200);
        assert.equal(catalog.json.ok, true);
        const names = catalog.json.items.map((item) => item.name);
        assert.equal(names.includes(externalLink.slice(0, -3)), false);
        assert.equal(names.includes(internalLink.slice(0, -3)), false);
        assert.equal(catalog.raw.includes(marker), false);
        const regular = readdirSync(pluginDir).filter((file) => file.endsWith(".md") && file !== externalLink && file !== internalLink);
        for (const file of regular) assert.ok(names.includes(file.slice(0, -3)), `missing regular skill ${file}`);
        assert.ok(names.length >= regular.length);
      } else {
        t.diagnostic("file symlinks are unavailable on this host; catalog link exclusion was not exercised");
      }
    });
  } finally {
    console.warn = originalWarn;
    for (const link of links) rmSync(link, { force: true });
    rmSync(outsideDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  assert.deepEqual(warnings, []);
});

test("official skill catalog and reads omit linked bodies outside the configured home", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "dshp-round30-http-home-"));
  const outside = mkdtempSync(join(tmpdir(), "dshp-round30-http-outside-"));
  const originalHome = process.env.DSH_HOME;
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const marker = `ROUND30_HTTP_PRIVATE_${tag}`;
  const privateFile = join(outside, `private-${tag}.md`);
  const visibleName = `visible-round30-${tag}`;
  const linkedName = `linked-round30-${tag}`;
  const visibleContent = `# Visible ${tag}\n\nA regular official skill.\n`;
  writeFileSync(privateFile, `# Private\n\n${marker}\n`);
  mkdirSync(join(home, "skills", visibleName), { recursive: true });
  writeFileSync(join(home, "skills", visibleName, "SKILL.md"), visibleContent);
  mkdirSync(join(home, "skills", linkedName));
  let linked = false;
  try {
    try {
      symlinkSync(privateFile, join(home, "skills", linkedName, "SKILL.md"), "file");
      linked = true;
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) throw error;
    }
    process.env.DSH_HOME = home;
    await withMounted({}, async ({ port }) => {
      const call = (body) => request(port, { headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const catalogResponse = await call({ op: "skillCatalog" });
      assert.equal(catalogResponse.status, 200);
      assert.equal(catalogResponse.json.ok, true);
      const names = catalogResponse.json.items.map((item) => item.name);
      assert.ok(names.includes(visibleName));
      if (linked) assert.equal(names.includes(linkedName), false);
      assert.equal(catalogResponse.raw.includes(marker), false);

      const visible = await call({ op: "skillRead", library: "official", name: visibleName });
      assert.equal(visible.status, 200);
      assert.equal(visible.json.ok, true);
      assert.equal(visible.json.library, "official");
      assert.equal(visible.json.content, visibleContent);
      assert.equal(visible.json.provider, "dsh");

      const denied = await call({ op: "skillRead", library: "official", name: linkedName });
      assert.equal(denied.status, 200);
      assert.deepEqual(denied.json, { ok: false, error: `skill not found: ${linkedName}` });
      assert.equal(denied.raw.includes(marker), false);
    });
    if (!linked) t.diagnostic("file symlinks are unavailable on this host; linked official-body exclusion was not exercised");
  } finally {
    if (originalHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = originalHome;
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the outer red-team failure guard does not write again after a reply already failed in flight", async () => {
  const mounted = mountRedteam();
  const socket = { destroyed: false };
  const request = {
    method: "POST",
    headers: { host: "127.0.0.1:3080", "content-type": "application/json" },
    socket,
    async *[Symbol.asyncIterator]() { yield Buffer.from('{"op":"noSuchReadOnlyOp"}'); },
  };
  let writeHeadCalls = 0;
  let endCalls = 0;
  const response = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    socket,
    writeHead(status, headers) {
      writeHeadCalls += 1;
      this.status = status;
      this.headers = headers;
      this.headersSent = true;
      return this;
    },
    end() {
      endCalls += 1;
      const error = new Error("private write-after-end detail");
      error.code = "ERR_STREAM_WRITE_AFTER_END";
      throw error;
    },
  };
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.join(" ")); };
  try {
    await mounted.handler(request, response);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(writeHeadCalls, 1);
  assert.equal(endCalls, 1);
  assert.equal(response.status, 200);
  assert.deepEqual(warnings, ["[dsh-purge] red-team api failed/ERR_STREAM_WRITE_AFTER_END"]);
});

test("an unfinished red-team body is a fixed terminal 408 and later requests still work", async () => {
  await withMounted({ bodyTimeoutMs: 70 }, async ({ port, admitCalls }) => {
    const started = Date.now();
    const body = Buffer.from(JSON.stringify({ op: "noSuchReadOnlyOp" }), "utf8");
    const headers = Buffer.from([
      "POST /redteam/api HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Content-Type: application/json",
      `Content-Length: ${body.length + 37}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n"), "utf8");
    const { raw, error } = await rawExchange(port, Buffer.concat([headers, body]));
    assert.equal(error, null);
    assert.ok(Date.now() - started >= 40, "the incomplete body was not abandoned before its deadline");
    assert.equal(raw.indexOf("HTTP/1.1", 9), -1, "only the terminal timeout response is written");
    const response = parseJsonResponse(raw);
    assert.equal(response.status, 408);
    assert.equal(response.headers.connection, "close");
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(Number(response.headers["content-length"]), Buffer.byteLength(response.body));
    assert.deepEqual(response.json, {
      ok: false,
      code: "request_timeout",
      error: "Request body timed out before it finished. Nothing was changed.",
    });
    assert.equal(admitCalls(), 1, "the authorized request was admitted once and did not dispatch an incomplete body");

    const fresh = await request(port, {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "noSuchReadOnlyOp" }),
    });
    assert.equal(fresh.status, 200);
    assert.deepEqual(fresh.json, { ok: true, items: [], total: 0, stats: null, segments: [], stages: [], roles: [] });
    assert.equal(admitCalls(), 2);
  });
});

test("a completed upload just over eight MiB gets 413 and the same keep-alive connection remains usable", async () => {
  const payload = Buffer.alloc(MAX_BODY_BYTES + 1024, 0x20);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    await withMounted({}, async ({ port, sockets }) => {
      const first = await request(port, {
        agent,
        headers: { "content-type": "application/json", "content-length": String(payload.length) },
        body: payload,
      });
      assert.equal(first.status, 413);
      assert.deepEqual(first.json, { ok: false, code: "request_too_large", error: "Request body is too large." });
      assert.equal(first.headers["cache-control"], "no-store");
      assert.equal(first.headers["content-type"], "application/json; charset=utf-8");
      assert.notEqual(first.headers.connection, "close");
      const second = await request(port, { agent, method: "GET" });
      assert.equal(second.status, 405);
      assert.deepEqual(second.json, { ok: false, error: "POST only" });
      assert.equal(sockets.length, 2);
      assert.strictEqual(sockets[0], sockets[1], "the second reply uses the same server-side connection");
    });
  } finally {
    agent.destroy();
  }
});

test("an upload beyond the drain budget gets one clean 413 and a pipelined red-team request is not admitted", async () => {
  const oversizedBytes = MAX_BODY_BYTES + OVERFLOW_DRAIN_BYTES + 4096;
  const secondBody = Buffer.from(JSON.stringify({ op: "addVuln" }), "utf8");
  const second = Buffer.concat([
    Buffer.from([
      "POST /redteam/api HTTP/1.1",
      "Host: 127.0.0.1:3080",
      "Content-Type: application/json",
      `Content-Length: ${secondBody.length}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n"), "utf8"),
    secondBody,
  ]);
  await withMounted({}, async ({ port, admitCalls }) => {
    const firstHeaders = Buffer.from([
      "POST /redteam/api HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Content-Type: application/json",
      `Content-Length: ${oversizedBytes}`,
      "Connection: keep-alive",
      "", "",
    ].join("\r\n"), "utf8");
    const upload = Buffer.alloc(oversizedBytes, 0x20);
    const { raw, error } = await rawExchange(port, Buffer.concat([firstHeaders, upload, second]));
    assert.equal(error, null);
    assert.equal(raw.indexOf("HTTP/1.1", 9), -1, "only the terminal response is written");
    const response = parseJsonResponse(raw);
    assert.equal(response.status, 413);
    assert.equal(response.headers.connection, "close");
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(Number(response.headers["content-length"]), Buffer.byteLength(response.body));
    assert.deepEqual(response.json, { ok: false, code: "request_too_large", error: "Request body is too large." });
    assert.equal(admitCalls(), 1, "the pipelined request never reaches owner admission");
    await delay(100);
    assert.equal(admitCalls(), 1);

    const fresh = await request(port, {
      headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "addVuln" }),
    });
    assert.equal(fresh.status, 200);
    assert.deepEqual(fresh.json, { ok: false, error: "select or create an engagement at the top first" });
    assert.equal(admitCalls(), 2);
  });
});
