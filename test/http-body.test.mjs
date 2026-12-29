import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_BODY_TIMEOUT_MS,
  DEFAULT_MAX_OVERFLOW_DRAIN_BYTES,
  DEFAULT_OVERFLOW_DRAIN_TIMEOUT_MS,
  readBoundedRequestBody,
} from "../lib/http-body.js";
import {
  closeRequestAfterResponse,
  DEFAULT_ABANDON_LINGER_MS,
  isConnectionClosing,
  sendJsonAndClose,
  sendJsonResponse,
} from "../lib/http-response.js";
import { createBoostRequestHandler } from "../lib/settings-http.js";
import { createUnlockedRequestHandler } from "../lib/unlocked-http.js";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function streamRequest(produce) {
  const request = new EventEmitter();
  request.pauseCalls = 0;
  request.pause = () => { request.pauseCalls += 1; };
  request[Symbol.asyncIterator] = produce;
  return request;
}

test("bounded body collection defaults and small body preservation", async () => {
  assert.equal(DEFAULT_BODY_TIMEOUT_MS, 10_000);
  assert.equal(DEFAULT_MAX_OVERFLOW_DRAIN_BYTES, 2 * 1024 * 1024);
  assert.equal(DEFAULT_OVERFLOW_DRAIN_TIMEOUT_MS, 2000);
  const request = streamRequest(async function* () {
    yield "ab";
    yield Buffer.from("cde");
  });
  const result = await readBoundedRequestBody(request, { limit: 5 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.buffer, Buffer.from("abcde"));
  assert.equal(request.pauseCalls, 0);
  assert.deepEqual(await readBoundedRequestBody(null), {
    ok: false,
    reason: "read_error",
    closeConnection: false,
  });
});

test("read failures remain private read errors and never win over an oversized body", async () => {
  const earlyRequest = streamRequest(async function* () {
    yield Buffer.from("part");
    throw new Error("private early read detail");
  });
  earlyRequest.socket = {};
  const early = await readBoundedRequestBody(earlyRequest, { limit: 64 });
  assert.deepEqual(early, { ok: false, reason: "read_error", closeConnection: false });
  assert.equal(isConnectionClosing(earlyRequest), false, "a read error before overflow must not mark the socket");

  const late = await readBoundedRequestBody(streamRequest(async function* () {
    yield Buffer.alloc(5);
    throw new Error("private late read detail");
  }), { limit: 4, maxOverflowDrainBytes: 8, overflowDrainTimeoutMs: 500 });
  assert.deepEqual(late, { ok: false, reason: "too_large", closeConnection: false });
});

test("oversized input counts only discarded bytes and does not coerce opaque chunks", async () => {
  const opaque = { toString() { throw new Error("post-overflow data was coerced"); } };
  let pulled = 0;
  const request = streamRequest(async function* () {
    for (const chunk of [Buffer.alloc(5), opaque, Buffer.alloc(6)]) {
      pulled += 1;
      yield chunk;
    }
  });
  request.socket = {};
  assert.equal(isConnectionClosing(request), false);
  const result = await readBoundedRequestBody(request, {
    limit: 4,
    maxOverflowDrainBytes: 6,
    overflowDrainTimeoutMs: 500,
  });
  assert.deepEqual(result, { ok: false, reason: "too_large", closeConnection: true });
  assert.equal(pulled, 3);
  assert.equal(request.pauseCalls, 1);
  assert.equal(isConnectionClosing(request), true, "abandoning the drain must gate later requests immediately");
  assert.doesNotThrow(() => request.emit("error", new Error("late reset after abandon")));

  const exactRequest = streamRequest(async function* () {
    yield Buffer.alloc(10);
  });
  exactRequest.socket = {};
  const exact = await readBoundedRequestBody(exactRequest, {
    limit: 4, maxOverflowDrainBytes: 6, overflowDrainTimeoutMs: 500,
  });
  assert.deepEqual(exact, { ok: false, reason: "too_large", closeConnection: false });
  assert.equal(isConnectionClosing(exactRequest), false, "an in-budget drain leaves keep-alive reuse available");
});

test("a stalled post-overflow drain closes after its deadline and handles a late rejection", async () => {
  let rejectPending;
  const pending = new Promise((_, reject) => { rejectPending = reject; });
  let unhandled;
  const observeUnhandled = (reason) => { unhandled = reason; };
  process.on("unhandledRejection", observeUnhandled);
  // Production deliberately unrefs the drain deadline. Keep this test's event
  // loop alive while awaiting it, as on Node 22 an unreferenced timer alone lets
  // the runner exit with the test promise still pending.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const request = streamRequest(async function* () {
      yield Buffer.alloc(5);
      await pending;
    });
    request.socket = {};
    const started = Date.now();
    const result = await readBoundedRequestBody(request, {
      limit: 4,
      maxOverflowDrainBytes: 1024,
      bodyTimeoutMs: 1000,
      overflowDrainTimeoutMs: 30,
    });
    assert.deepEqual(result, { ok: false, reason: "too_large", closeConnection: true });
    assert.ok(Date.now() - started >= 15, "the post-overflow deadline should be given a chance to elapse");
    assert.ok(Date.now() - started < 500, "overflow must tighten the read deadline, not wait for its larger total");
    rejectPending(new Error("private iterator rejection after timeout"));
    await delay(25);
    assert.equal(unhandled, undefined);
    assert.equal(request.pauseCalls, 1);
    assert.equal(isConnectionClosing(request), true);
    assert.doesNotThrow(() => request.emit("error", new Error("private socket reset after timeout")));
  } finally {
    clearInterval(keepAlive);
    process.removeListener("unhandledRejection", observeUnhandled);
  }
});

test("a stalled or steadily trickled body times out before overflow", async () => {
  let rejectPending;
  const pending = new Promise((_, reject) => { rejectPending = reject; });
  const unhandled = [];
  const observeUnhandled = (reason) => { unhandled.push(reason); };
  process.on("unhandledRejection", observeUnhandled);
  // The production deadline is unref'd; keep the fixture's event loop alive
  // while awaiting it on Node versions that honor the timer handle only.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const stalledRequest = streamRequest(async function* () {
      yield Buffer.from("retained-until-timeout");
      await pending;
    });
    stalledRequest.socket = {};
    const stalledStarted = Date.now();
    const stalled = await readBoundedRequestBody(stalledRequest, {
      limit: 1024, bodyTimeoutMs: 35, overflowDrainTimeoutMs: 5000,
    });
    assert.deepEqual(stalled, { ok: false, reason: "timeout", closeConnection: true });
    assert.ok(Date.now() - stalledStarted >= 15);
    assert.ok(Date.now() - stalledStarted < 1000);
    assert.equal(stalledRequest.pauseCalls, 1);
    assert.equal(isConnectionClosing(stalledRequest), true);
    rejectPending(new Error("private rejection after the total deadline"));
    await delay(25);
    assert.deepEqual(unhandled, []);
    assert.doesNotThrow(() => stalledRequest.emit("error", new Error("private reset after the total deadline")));

    let yielded = 0;
    const trickledRequest = streamRequest(async function* () {
      while (true) {
        await delay(15);
        yielded += 1;
        yield Buffer.from("small-piece");
      }
    });
    trickledRequest.socket = {};
    const trickled = await readBoundedRequestBody(trickledRequest, {
      limit: 1024 * 1024, bodyTimeoutMs: 120, overflowDrainTimeoutMs: 5000,
    });
    assert.deepEqual(trickled, { ok: false, reason: "timeout", closeConnection: true });
    assert.ok(yielded >= 2, "the deadline must apply to progress below the limit, not only its first read");
    assert.equal(trickledRequest.pauseCalls, 1);
    assert.equal(isConnectionClosing(trickledRequest), true);
    // A late value from the previously awaited chunk is ignored. Give its
    // generator time to settle and observe any unhandled rejection as well.
    await delay(25);
    assert.deepEqual(unhandled, []);
  } finally {
    clearInterval(keepAlive);
    process.removeListener("unhandledRejection", observeUnhandled);
  }
});

test("overflow never extends a total deadline that has less time left than the drain budget", async () => {
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const request = streamRequest(async function* () {
      await delay(20);
      yield Buffer.alloc(5);
      await new Promise(() => {});
    });
    request.socket = {};
    const started = Date.now();
    const result = await readBoundedRequestBody(request, {
      limit: 4, maxOverflowDrainBytes: 1024, bodyTimeoutMs: 150, overflowDrainTimeoutMs: 5000,
    });
    const elapsed = Date.now() - started;
    assert.deepEqual(result, { ok: false, reason: "too_large", closeConnection: true });
    assert.ok(elapsed >= 110, `returned at ${elapsed}ms, before the original total deadline had time to elapse`);
    assert.ok(elapsed < 2000, `overflow replaced the 150ms total deadline with a ${elapsed}ms drain window`);
    assert.equal(request.pauseCalls, 1);
    assert.equal(isConnectionClosing(request), true);
  } finally {
    clearInterval(keepAlive);
  }
});

test("the total deadline is cleared after success or a private read failure", async () => {
  const successful = streamRequest(async function* () {
    yield Buffer.from("complete");
  });
  successful.socket = {};
  const ok = await readBoundedRequestBody(successful, { limit: 64, bodyTimeoutMs: 20 });
  assert.equal(ok.ok, true);
  assert.equal(ok.buffer.toString(), "complete");
  const failed = streamRequest(async function* () {
    throw new Error("private early failure");
  });
  failed.socket = {};
  const early = await readBoundedRequestBody(failed, { limit: 64, bodyTimeoutMs: 20 });
  assert.deepEqual(early, { ok: false, reason: "read_error", closeConnection: false });
  await delay(40);
  assert.equal(isConnectionClosing(successful), false);
  assert.equal(isConnectionClosing(failed), false);
  assert.equal(successful.pauseCalls, 0);
  assert.equal(failed.pauseCalls, 0);
});

test("a deadline still expires when synchronous chunks starve the timer queue", async () => {
  const piece = Buffer.from("x");
  let pulled = 0;
  const request = streamRequest(() => ({
    next() {
      if (pulled >= 1_000_000) return { done: true };
      pulled += 1;
      return { done: false, value: piece };
    },
  }));
  request.socket = {};
  const started = performance.now();
  const result = await readBoundedRequestBody(request, {
    limit: 1_000_001,
    bodyTimeoutMs: 10,
    overflowDrainTimeoutMs: 5000,
  });
  assert.deepEqual(result, { ok: false, reason: "timeout", closeConnection: true });
  assert.ok(performance.now() - started >= 10);
  assert.ok(pulled < 1_000_000, "the monotonic deadline must stop an iterator whose microtasks keep timers from running");
  assert.equal(request.pauseCalls, 1);
  assert.equal(isConnectionClosing(request), true);
});

test("request teardown waits for the flushed response, is idempotent, and has a grace fallback", async () => {
  const response = new EventEmitter();
  response.writableFinished = false;
  let destroys = 0;
  const request = { destroyed: false, destroy() { destroys += 1; this.destroyed = true; } };
  closeRequestAfterResponse(request, response, { graceMs: 100 });
  assert.equal(destroys, 0);
  assert.equal(response.listenerCount("finish"), 1);
  assert.equal(response.listenerCount("close"), 1);
  response.emit("finish");
  response.emit("close");
  assert.equal(destroys, 1);
  assert.equal(response.listenerCount("finish"), 0);
  assert.equal(response.listenerCount("close"), 0);

  const alreadyFinished = new EventEmitter();
  alreadyFinished.writableFinished = true;
  let immediate = 0;
  closeRequestAfterResponse({ destroyed: false, destroy() { immediate += 1; } }, alreadyFinished);
  assert.equal(immediate, 1);

  const stuck = new EventEmitter();
  stuck.writableFinished = false;
  let fallback = 0;
  closeRequestAfterResponse({ destroyed: false, destroy() { fallback += 1; } }, stuck, { graceMs: 10 });
  assert.equal(fallback, 0);
  await delay(35);
  assert.equal(fallback, 1);
  assert.equal(stuck.listenerCount("finish"), 0);
  assert.equal(stuck.listenerCount("close"), 0);
  assert.doesNotThrow(() => closeRequestAfterResponse({
    destroyed: false,
    destroy() { throw new Error("private destroy failure"); },
  }, null));
});

function temporaryHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-http-body-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

async function startServer(t, handler) {
  const server = http.createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end('{"ok":false}');
      } else {
        response.destroy();
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  }));
  return server.address().port;
}

function getJson(port, requestPath) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      host: "127.0.0.1", port, path: requestPath, agent: false,
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        payload: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      }));
    });
    request.on("error", reject);
  });
}

// Send more body bytes than announced by the short payload, then deliberately
// leave the request open. The server must respond without waiting for EOF.
function sendUnfinishedRequest(port, requestPath, payload) {
  return new Promise((resolve, reject) => {
    let receivedResponse = false;
    let timer;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const request = http.request({
      host: "127.0.0.1",
      port,
      path: requestPath,
      method: "POST",
      agent,
      headers: {
        "content-type": "application/json",
        "content-length": String(payload.length + 1024 * 1024),
      },
    }, (response) => {
      receivedResponse = true;
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", async () => {
        clearTimeout(timer);
        const text = Buffer.concat(chunks).toString("utf8");
        let socketClosed = Boolean(response.socket?.destroyed || request.socket?.destroyed || request.destroyed);
        if (!socketClosed) {
          let observedClose = false;
          await new Promise((resolve) => {
            let waitTimer;
            const remove = () => {
              request.removeListener("close", closed);
              response.removeListener("close", closed);
            };
            const closed = () => {
              observedClose = true;
              clearTimeout(waitTimer);
              remove();
              resolve();
            };
            request.once("close", closed);
            response.once("close", closed);
            waitTimer = setTimeout(() => {
              remove();
              resolve();
            }, 1500);
          });
          socketClosed = observedClose || Boolean(response.socket?.destroyed || request.socket?.destroyed || request.destroyed);
        }
        request.destroy();
        agent.destroy();
        resolve({
          status: response.statusCode,
          headers: response.headers,
          payload: JSON.parse(text),
          socketClosed,
        });
      });
    });
    timer = setTimeout(() => {
      request.destroy();
      agent.destroy();
      reject(new Error("unfinished request did not receive a bounded response"));
    }, 5000);
    request.on("error", (error) => {
      if (!receivedResponse) {
        clearTimeout(timer);
        agent.destroy();
        reject(error);
      }
    });
    request.write(payload);
  });
}

for (const surface of [
  { name: "Unlocked Mode", path: "/dsh-purge/unlocked", factory: createUnlockedRequestHandler, code: "payload_too_large" },
  { name: "Boost settings", path: "/dsh-purge/settings", factory: createBoostRequestHandler, code: "payload_too_large" },
]) {
  test(`${surface.name} closes a flooded or stalled oversized request and serves later requests`, async (t) => {
    const home = temporaryHome(t);
    const handler = surface.factory({
      resolveHome: () => home,
      maxBodyBytes: 1024,
      maxOverflowDrainBytes: 256 * 1024,
      overflowDrainTimeoutMs: 70,
    });
    const port = await startServer(t, handler);
    const flooded = await sendUnfinishedRequest(port, surface.path, Buffer.alloc(1024 + 256 * 1024 + 2048, 0x20));
    assert.equal(flooded.status, 413);
    assert.equal(flooded.headers.connection, "close");
    assert.equal(flooded.headers["cache-control"], "no-store");
    assert.deepEqual(flooded.payload, {
      ok: false,
      code: surface.code,
      error: "Request body must not exceed 1024 bytes.",
    });
    assert.equal(flooded.socketClosed, true);
    assert.equal((await getJson(port, surface.path)).status, 200);

    const stalled = await sendUnfinishedRequest(port, surface.path, Buffer.alloc(1025, 0x20));
    assert.equal(stalled.status, 413);
    assert.equal(stalled.headers.connection, "close");
    assert.equal(stalled.payload.code, surface.code);
    assert.equal(stalled.socketClosed, true);
    assert.equal((await getJson(port, surface.path)).status, 200);
  });
}

test("large complete uploads receive the real 413 through both http.request and fetch", async (t) => {
  // A body just over the abort threshold fits Node's socket buffer, so a peer
  // can finish writing before observing a premature reset. Twelve MiB also
  // crosses the default limit and drain budgets by a wide margin.
  const body = Buffer.alloc(12 * 1024 * 1024, 0x20);
  assert.equal(DEFAULT_ABANDON_LINGER_MS, 500);
  for (const surface of [
    { name: "Unlocked Mode", path: "/dsh-purge/unlocked", factory: createUnlockedRequestHandler },
    { name: "Boost settings", path: "/dsh-purge/settings", factory: createBoostRequestHandler },
  ]) {
    const home = temporaryHome(t);
    const port = await startServer(t, surface.factory({ resolveHome: () => home }));
    const expected = {
      ok: false,
      code: "payload_too_large",
      error: "Request body must not exceed 1024 bytes.",
    };
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const viaHttp = await new Promise((resolve, reject) => {
        const request = http.request({
          host: "127.0.0.1",
          port,
          path: surface.path,
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(body.length),
          },
        }, (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => resolve({
            status: response.statusCode,
            headers: response.headers,
            payload: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          }));
          response.on("error", reject);
        });
        request.on("error", reject);
        request.end(body);
      });
      assert.equal(viaHttp.status, 413, `${surface.name} http.request upload ${attempt + 1}`);
      assert.equal(viaHttp.headers.connection, "close");
      assert.deepEqual(viaHttp.payload, expected);

      const viaFetch = await fetch(`http://127.0.0.1:${port}${surface.path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      assert.equal(viaFetch.status, 413, `${surface.name} fetch upload ${attempt + 1}`);
      assert.equal(viaFetch.headers.get("connection"), "close");
      assert.deepEqual(await viaFetch.json(), expected);
    }
    assert.equal((await getJson(port, surface.path)).status, 200);
  }
});

for (const surface of [
  { name: "Unlocked Mode", path: "/dsh-purge/unlocked", factory: createUnlockedRequestHandler },
  { name: "Boost settings", path: "/dsh-purge/settings", factory: createBoostRequestHandler },
]) {
  test(`${surface.name} times out an unfinished valid-looking edit and leaves state unchanged`, async (t) => {
    const home = temporaryHome(t);
    const handler = surface.factory({
      resolveHome: () => home,
      maxBodyBytes: 1024,
      bodyTimeoutMs: 70,
    });
    const port = await startServer(t, handler);
    const before = await getJson(port, surface.path);
    assert.equal(before.status, 200);

    // A complete, valid edit that would actually change state is present, but
    // the request has not ended and its
    // declared content-length still expects more bytes. Finishing the read at
    // this point would change state; the deadline must instead abandon it.
    const completeEdit = surface.name === "Unlocked Mode"
      ? { enabled: !before.payload.enabled, expectedRevision: before.payload.revision }
      : { enabled: !before.payload.enabled };
    const incomplete = await sendUnfinishedRequest(port, surface.path, Buffer.from(JSON.stringify(completeEdit)));
    assert.equal(incomplete.status, 408);
    assert.equal(incomplete.headers.connection, "close");
    assert.equal(incomplete.headers["cache-control"], "no-store");
    assert.deepEqual(incomplete.payload, {
      ok: false,
      code: "request_timeout",
      error: "Request body timed out before it finished. Nothing was changed.",
    });
    assert.equal(incomplete.socketClosed, true);

    const after = await getJson(port, surface.path);
    assert.equal(after.status, 200);
    assert.deepEqual(after, before, "a timeout must not apply any part of the unfinished edit");
  });
}

test("reader options normalize fractional limits, byte budgets and timer ranges", async () => {
  const tenBytes = await readBoundedRequestBody(streamRequest(async function* () {
    yield Buffer.alloc(10);
  }), { limit: 10.9 });
  assert.equal(tenBytes.ok, true);
  assert.equal(tenBytes.buffer.length, 10);

  const elevenBytes = await readBoundedRequestBody(streamRequest(async function* () {
    yield Buffer.alloc(11);
  }), { limit: 10.9 });
  assert.deepEqual(elevenBytes, { ok: false, reason: "too_large", closeConnection: false });

  // A positive limit below one must still allow one byte, not round down to
  // zero or fall back to the much larger default.
  const oneByte = await readBoundedRequestBody(streamRequest(async function* () {
    yield Buffer.alloc(1);
  }), { limit: 0.5 });
  assert.equal(oneByte.ok, true);
  assert.equal(oneByte.buffer.length, 1);
  const twoBytes = await readBoundedRequestBody(streamRequest(async function* () {
    yield Buffer.alloc(2);
  }), { limit: 0.5 });
  assert.deepEqual(twoBytes, { ok: false, reason: "too_large", closeConnection: false });

  // A fractional allowance must round down, not fall back to the larger default.
  const fractionalBudget = await readBoundedRequestBody(streamRequest(async function* () {
    yield Buffer.alloc(5);
  }), { limit: 4, maxOverflowDrainBytes: 0.9, overflowDrainTimeoutMs: 500 });
  assert.deepEqual(fractionalBudget, { ok: false, reason: "too_large", closeConnection: true });

  const originalSetTimeout = globalThis.setTimeout;
  const delays = [];
  globalThis.setTimeout = (callback, delay, ...args) => {
    delays.push(delay);
    const timer = originalSetTimeout(callback, delay, ...args);
    timer.unref?.();
    return timer;
  };
  try {
    const expectedDelays = [];
    // With the default 10,000 ms total still having time left, a three-billion
    // millisecond overflow budget is larger than the remaining window. It is
    // normalized by the shared helper but intentionally never extends the timer.
    for (const configured of [0.5, 3_000_000_000, Number.NaN]) {
      const outcome = await readBoundedRequestBody(streamRequest(async function* () {
        yield Buffer.alloc(5);
        yield Buffer.alloc(1);
      }), { limit: 4, maxOverflowDrainBytes: 16, overflowDrainTimeoutMs: configured });
      assert.deepEqual(outcome, { ok: false, reason: "too_large", closeConnection: false });
      expectedDelays.push(DEFAULT_BODY_TIMEOUT_MS);
      if (configured === 0.5) expectedDelays.push(1);
      if (Number.isNaN(configured)) expectedDelays.push(2000);
    }
    assert.deepEqual(delays, expectedDelays);

    // The overall deadline is always armed and has the same finite, clamped
    // normalization as the drain budget. Zero and non-finite values cannot
    // disable it.
    for (const [configured, expected] of [
      [0.5, 1], [3_000_000_000, 2_147_483_647], [Number.NaN, DEFAULT_BODY_TIMEOUT_MS],
      [0, DEFAULT_BODY_TIMEOUT_MS], [-1, DEFAULT_BODY_TIMEOUT_MS],
      [Infinity, DEFAULT_BODY_TIMEOUT_MS], [null, DEFAULT_BODY_TIMEOUT_MS],
    ]) {
      delays.length = 0;
      const outcome = await readBoundedRequestBody(streamRequest(async function* () {
        yield Buffer.from("ok");
      }), { bodyTimeoutMs: configured });
      assert.equal(outcome.ok, true);
      assert.deepEqual(delays, [expected]);
    }

    for (const configured of [0.5, 0, 3_000_000_000]) {
      const fixture = closeFixture();
      delays.length = 0;
      assert.equal(sendJsonAndClose(fixture.request, fixture.response, 413, { ok: false }, {}, {
        lingerMs: configured,
      }), true);
      assert.equal(delays[0], configured === 3_000_000_000 ? 2_147_483_647 : 0);
      fixture.request.emit("end");
    }
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("terminal JSON replies flush a fixed body before ending, discard linger input, and clean up", async () => {
  const payload = { ok: false, code: "payload_too_large", error: "Request body is too large." };
  const fixture = closeFixture();
  const { request, response } = fixture;
  request.readQueue.push(Buffer.from("discarded-one"), Buffer.from("discarded-two"));
  assert.equal(sendJsonAndClose(request, response, 413, payload, {}, { lingerMs: 1000 }), true);
  assert.equal(response.status, 413);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(response.headers.connection, "close");
  assert.equal(response.headers["content-length"], Buffer.byteLength(JSON.stringify(payload)));
  assert.deepEqual(JSON.parse(response.body), payload);
  assert.equal(response.writableEnded, false, "end waits until the request drains or the linger ends");
  assert.ok(request.readCalls >= 3, "available post-response input is drained synchronously");
  assert.equal(request.discardStored, undefined);
  assert.doesNotThrow(() => request.emit("error", new Error("private late client reset")));
  assert.equal(response.writableEnded, false, "a request error alone does not end the deadline early");
  request.emit("end");
  assert.equal(response.writableEnded, true);
  assert.equal(response.endCalls, 1);
  assert.equal(request.destroyCalls, 1);
  assert.equal(request.listenerCount("readable"), 0);
  assert.equal(request.listenerCount("end"), 0);
  assert.doesNotThrow(() => response.emit("error", new Error("private response reset")));
  assert.doesNotThrow(() => response.emit("error", new Error("private second late response error")));
  await delay(30);
  assert.equal(response.endCalls, 1);
  assert.equal(request.destroyCalls, 1);

  const stalled = closeFixture();
  assert.equal(sendJsonAndClose(stalled.request, stalled.response, 413, payload, {}, { lingerMs: 20 }), true);
  assert.equal(stalled.response.writableEnded, false);
  await delay(45);
  assert.equal(stalled.response.writableEnded, true);
  assert.equal(stalled.response.endCalls, 1);
  assert.equal(stalled.request.destroyCalls, 1);
  assert.equal(stalled.request.listenerCount("readable"), 0);

  const eof = closeFixture();
  eof.request.readableEnded = true;
  assert.equal(sendJsonAndClose(eof.request, eof.response, 413, payload), true);
  assert.equal(eof.response.writableEnded, true);
  assert.equal(eof.response.endCalls, 1);
  assert.equal(eof.request.destroyCalls, 1);
});

test("terminal JSON replies suppress late writes but still release the abandoned request", async () => {
  const fixture = closeFixture();
  fixture.response.headersSent = true;
  fixture.response.writableEnded = true;
  fixture.response.writableFinished = true;
  assert.equal(sendJsonAndClose(fixture.request, fixture.response, 413, { ok: false }), false);
  assert.equal(fixture.response.writeHeadCalls, 0);
  assert.equal(fixture.response.endCalls, 0);
  assert.equal(fixture.request.destroyCalls, 1);

  const throwing = closeFixture();
  throwing.response.write = () => { throw new Error("private synchronous write failure"); };
  assert.doesNotThrow(() => assert.equal(
    sendJsonAndClose(throwing.request, throwing.response, 413, { ok: false }, {}, { lingerMs: 1000 }), true,
  ));
  assert.equal(throwing.response.endCalls, 1);
  assert.equal(throwing.request.destroyCalls, 1);
  assert.equal(throwing.request.listenerCount("readable"), 0);
});

test("a terminal response marks its socket for route gating only after headers are accepted", () => {
  const accepted = closeFixture();
  assert.equal(isConnectionClosing({ socket: accepted.response.socket }), false);
  assert.equal(sendJsonAndClose(accepted.request, accepted.response, 413, { ok: false }), true);
  assert.equal(isConnectionClosing({ socket: accepted.request.socket }), true);
  assert.equal(isConnectionClosing({ socket: { destroyed: false } }), false);
  assert.equal(isConnectionClosing(null), false);
  accepted.request.emit("end");

  const rejected = closeFixture();
  rejected.response.writeHead = () => { throw new Error("private rejected headers"); };
  assert.equal(sendJsonAndClose(rejected.request, rejected.response, 413, { ok: false }), false);
  assert.equal(rejected.response.headersSent, false);
  assert.equal(rejected.response.endCalls, 0);
  assert.equal(rejected.request.destroyCalls, 1);
  assert.equal(rejected.request.listenerCount("readable"), 0);
  assert.equal(rejected.request.listenerCount("end"), 0);
  assert.equal(isConnectionClosing({ socket: rejected.request.socket }), false);
});

function closeFixture() {
  const request = new EventEmitter();
  request.pause = () => {};
  request.readableEnded = false;
  request.destroyed = false;
  request.discardStored = undefined;
  request.readCalls = 0;
  request.readQueue = [];
  request.read = () => {
    request.readCalls += 1;
    request.discardStored = request.readQueue.shift();
    return request.discardStored === undefined ? null : request.discardStored;
  };
  request.destroyCalls = 0;
  request.destroy = () => {
    request.destroyCalls += 1;
    request.destroyed = true;
  };
  request.socket = { destroyed: false };
  const response = new EventEmitter();
  response.headersSent = false;
  response.writableEnded = false;
  response.writableFinished = false;
  response.destroyed = false;
  response.socket = request.socket;
  response.writeHeadCalls = 0;
  response.endCalls = 0;
  response.chunks = [];
  response.writeHead = (status, headers) => {
    response.writeHeadCalls += 1;
    response.status = status;
    response.headers = headers;
    response.headersSent = true;
  };
  response.write = (chunk) => {
    response.chunks.push(chunk);
    response.body = response.chunks.join("");
    return true;
  };
  response.end = () => {
    response.endCalls += 1;
    response.body = response.chunks.join("");
    response.writableEnded = true;
    response.writableFinished = true;
    response.emit("finish");
    response.emit("close");
  };
  return { request, response };
}

test("discarded drain chunks do not accumulate through the deadline race", () => {
  const moduleUrl = new URL("../lib/http-body.js", import.meta.url).href;
  const script = `
    import { readBoundedRequestBody } from ${JSON.stringify(moduleUrl)};
    const refs = [];
    const never = new Promise(() => {});
    const request = {
      pause() {},
      on() {},
      [Symbol.asyncIterator]() {
        let sentInitial = false;
        let sent = 0;
        return {
          next() {
            if (!sentInitial) {
              sentInitial = true;
              return Promise.resolve({ done: false, value: Buffer.alloc(1025) });
            }
            if (sent < 1000) {
              const chunk = Buffer.alloc(1024);
              refs.push(new WeakRef(chunk));
              sent += 1;
              return Promise.resolve({ done: false, value: chunk });
            }
            return never;
          },
        };
      },
    };
    const result = readBoundedRequestBody(request, {
      limit: 1024,
      maxOverflowDrainBytes: 2 * 1024 * 1024,
      overflowDrainTimeoutMs: 1000,
    });
    let live = refs.length;
    for (let attempt = 0; attempt < 30 && live >= 100; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      global.gc();
      await new Promise((resolve) => setImmediate(resolve));
      global.gc();
      live = refs.reduce((count, ref) => count + (ref.deref() ? 1 : 0), 0);
    }
    const keepAlive = setInterval(() => {}, 1000);
    const outcome = await result;
    clearInterval(keepAlive);
    process.stdout.write(JSON.stringify({ total: refs.length, live, outcome }));
    process.exit(outcome.reason === "too_large" && outcome.closeConnection === true
      && refs.length === 1000 && live < 100 ? 0 : 1);
  `;
  const child = spawnSync(process.execPath, [
    "--expose-gc", "--input-type=module", "--eval", script,
  ], { encoding: "utf8", timeout: 30_000 });
  assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`);
  const report = JSON.parse(child.stdout);
  assert.equal(report.total, 1000);
  assert.equal(report.outcome.ok, false);
  assert.equal(report.outcome.closeConnection, true);
  assert.ok(report.live < 100, `retained discarded chunks: ${report.live}`);
});

test("retained in-limit chunks become collectible after the total deadline rejects the upload", () => {
  const moduleUrl = new URL("../lib/http-body.js", import.meta.url).href;
  const script = `
    import { readBoundedRequestBody } from ${JSON.stringify(moduleUrl)};
    const refs = [];
    const request = {
      pause() {},
      on() {},
      [Symbol.asyncIterator]() {
        let sent = 0;
        return {
          async next() {
            if (sent >= 1000) {
              return new Promise(() => {});
            }
            await new Promise((resolve) => setImmediate(resolve));
            const chunk = Buffer.alloc(1024);
            refs.push(new WeakRef(chunk));
            sent += 1;
            return { done: false, value: chunk };
          },
        };
      },
    };
    const result = readBoundedRequestBody(request, {
      limit: 1024 * 1024,
      bodyTimeoutMs: 80,
      overflowDrainTimeoutMs: 1000,
    });
    const keepAlive = setInterval(() => {}, 1000);
    const outcome = await result;
    clearInterval(keepAlive);
    let live = refs.length;
    const allowedLive = Math.max(5, Math.floor(refs.length / 10));
    for (let attempt = 0; attempt < 50 && live > allowedLive; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      global.gc();
      await new Promise((resolve) => setImmediate(resolve));
      global.gc();
      live = refs.reduce((count, ref) => count + (ref.deref() ? 1 : 0), 0);
    }
    process.stdout.write(JSON.stringify({ total: refs.length, live, outcome }));
    process.exit(outcome.reason === "timeout" && outcome.closeConnection === true
      && refs.length >= 10 && live <= allowedLive ? 0 : 1);
  `;
  const child = spawnSync(process.execPath, [
    "--expose-gc", "--input-type=module", "--eval", script,
  ], { encoding: "utf8", timeout: 30_000 });
  assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`);
  const report = JSON.parse(child.stdout);
  assert.ok(report.total >= 10, `the generator yielded only ${report.total} chunks before the deadline`);
  assert.equal(report.outcome.ok, false);
  assert.equal(report.outcome.reason, "timeout");
  assert.equal(report.outcome.closeConnection, true);
  assert.ok(report.live <= Math.max(5, Math.floor(report.total / 10)),
    `retained in-limit chunks after the total deadline: ${report.live}/${report.total}`);
});

test("an ordinary error reply after abandoned input closes its connection instead of stranding a keep-alive peer", async (t) => {
  const outcomes = [];
  let postSocket;
  let getSocket;
  const server = http.createServer(async (request, response) => {
    if (request.method === "POST") {
      postSocket = request.socket;
      // Simulate a caller that loses the reader's error and answers with a normal
      // JSON error instead of the terminal sendJsonAndClose reply path.
      const outcome = await readBoundedRequestBody(request, {
        limit: 1024, maxOverflowDrainBytes: 64 * 1024, overflowDrainTimeoutMs: 500,
      });
      outcomes.push(outcome);
      sendJsonResponse(response, 500, { ok: false, code: "test_fallback" });
      return;
    }
    getSocket = request.socket;
    sendJsonResponse(response, 200, { ok: true });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const port = server.address().port;

  const partialBody = Buffer.alloc(1024 + 64 * 1024 + 4096, 0x20);
  let openRequest;
  let firstPort;
  const first = await new Promise((resolve, reject) => {
    let responseSeen = false;
    const request = http.request({
      host: "127.0.0.1", port, path: "/dsh-purge/apply", method: "POST", agent,
      headers: { "content-type": "application/json", "content-length": String(partialBody.length + 1024 * 1024) },
    }, (response) => {
      responseSeen = true;
      firstPort = response.socket?.remotePort;
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode, headers: response.headers, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      });
    });
    openRequest = request;
    const timer = setTimeout(() => { request.destroy(); reject(new Error("fallback reply did not finish")); }, 5000);
    request.on("error", (error) => { if (!responseSeen) { clearTimeout(timer); reject(error); } });
    request.write(partialBody);
  });
  openRequest?.destroy();
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].reason, "too_large");
  assert.equal(outcomes[0].closeConnection, true);
  assert.equal(first.status, 500);
  assert.equal(first.headers.connection, "close");
  assert.deepEqual(first.json, { ok: false, code: "test_fallback" });

  let secondPort;
  const second = await new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: "/dsh-purge/status", method: "GET", agent }, (response) => {
      secondPort = response.socket?.remotePort;
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      });
    });
    const timer = setTimeout(() => { request.destroy(); reject(new Error("follow-up request was stranded on the abandoned connection")); }, 2500);
    request.on("error", (error) => { clearTimeout(timer); reject(error); });
    request.end();
  });
  assert.equal(second.status, 200);
  assert.deepEqual(second.json, { ok: true });
  assert.ok(firstPort && secondPort);
  assert.notEqual(getSocket, postSocket, "the follow-up must use a fresh connection");
});
