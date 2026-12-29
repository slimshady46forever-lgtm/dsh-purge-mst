import test from "node:test";
import assert from "node:assert/strict";
import { canWriteJsonResponse, markConnectionClosing, sendJsonResponse } from "../lib/http-response.js";
import { allowOwnerRequest } from "../lib/owner-admission.js";

function responseCapture(overrides = {}) {
  const writes = { headers: 0, bodies: 0 };
  const response = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    socket: { destroyed: false },
    status: 0,
    headers: null,
    body: null,
    writes,
    writeHead(status, headers) {
      writes.headers += 1;
      this.status = status;
      this.headers = headers;
    },
    end(body) {
      writes.bodies += 1;
      this.body = body;
    },
    ...overrides,
  };
  return response;
}

test("JSON responses are written once with their status and headers intact", () => {
  const response = responseCapture();
  assert.equal(canWriteJsonResponse(response), true);
  assert.equal(sendJsonResponse(response, 503, { ok: false, code: "state_busy" }, { "retry-after": "1" }), true);
  assert.equal(response.writes.headers, 1);
  assert.equal(response.writes.bodies, 1);
  assert.equal(response.status, 503);
  assert.deepEqual(response.headers, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "retry-after": "1",
  });
  assert.deepEqual(JSON.parse(response.body), { ok: false, code: "state_busy" });
});

test("committed, ended, or disconnected responses never receive a second write", () => {
  const unavailable = [
    null,
    undefined,
    responseCapture({ headersSent: true }),
    responseCapture({ writableEnded: true }),
    responseCapture({ destroyed: true }),
    responseCapture({ socket: { destroyed: true } }),
    responseCapture({ headersSent: true, writableEnded: true }),
  ];
  for (const response of unavailable) {
    assert.equal(canWriteJsonResponse(response), false);
    assert.equal(sendJsonResponse(response, 500, { ok: false, error: "must not be sent" }), false);
    if (response) {
      assert.equal(response.writes.headers, 0);
      assert.equal(response.writes.bodies, 0);
    }
  }
});

test("ordinary JSON replies close a socket already marked by its abandoning reader", () => {
  const sharedSocket = { destroyed: false };
  const request = { socket: sharedSocket };
  const unrelated = responseCapture({ socket: { destroyed: false } });
  assert.equal(sendJsonResponse(unrelated, 200, { ok: true }), true);
  assert.equal(unrelated.headers.connection, undefined);
  markConnectionClosing(request);
  for (const connectionHeader of ["connection", "Connection", "cOnNeCtIoN"]) {
    const fallback = responseCapture({ socket: sharedSocket });
    assert.equal(sendJsonResponse(fallback, 500, { ok: false, code: "test_fallback" }, { [connectionHeader]: "keep-alive" }), true);
    assert.deepEqual(Object.keys(fallback.headers).filter((name) => name.toLowerCase() === "connection"), ["connection"]);
    assert.equal(fallback.headers.connection, "close", "a later ordinary error reply must not advertise reuse");
    assert.equal(fallback.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(fallback.body), { ok: false, code: "test_fallback" });
  }
});

test("owner admission rejection cannot write after a response is committed", () => {
  const response = responseCapture({ headersSent: true });
  assert.equal(allowOwnerRequest({}, {}, response), false);
  assert.equal(response.writes.headers, 0);
  assert.equal(response.writes.bodies, 0);

  const fresh = responseCapture();
  assert.equal(allowOwnerRequest({}, {}, fresh), false);
  assert.equal(fresh.writes.headers, 1);
  assert.equal(fresh.writes.bodies, 1);
  assert.equal(fresh.status, 503);
  assert.equal(fresh.headers["cache-control"], "no-store");
  assert.match(JSON.parse(fresh.body).error, /authentication is unavailable/);
});
