import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { runInRequestOrder } from "../lib/http-request-order.js";
import { markConnectionClosing } from "../lib/http-response.js";

const turn = () => new Promise((resolve) => setImmediate(resolve));

function fixture(owned = true) {
  const socket = new EventEmitter();
  socket.destroyed = false;
  socket.destroyCalls = 0;
  socket.destroy = function destroy() {
    this.destroyCalls += 1;
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("close");
  };
  const response = new EventEmitter();
  response.socket = owned ? socket : null;
  response.writableFinished = false;
  response.destroyed = false;
  return { socket, request: { socket, httpVersionMajor: 1 }, response };
}

function own(response, socket) {
  response.socket = socket;
  response.emit("socket");
}

function finish(response) {
  response.writableFinished = true;
  response.emit("finish");
}

test("a queued handler waits for its own response to own the socket and for the earlier response to finish", async () => {
  const first = fixture();
  const second = fixture(false);
  second.request.socket = first.socket;
  const events = [];
  const pendingFirst = runInRequestOrder(first.request, first.response, async () => {
    events.push("first:start");
    return "first-result";
  });
  const pendingSecond = runInRequestOrder(second.request, second.response, async () => {
    events.push("second:start");
    finish(second.response);
    return "second-result";
  });
  await turn();
  assert.deepEqual(events, ["first:start"]);
  assert.equal(await pendingFirst, "first-result", "the handler result is not held behind response flush");
  await turn();
  assert.deepEqual(events, ["first:start"], "the next handler still waits for the earlier response");
  finish(first.response);
  await turn();
  assert.deepEqual(events, ["first:start"], "the queued response has not been assigned the socket yet");
  own(second.response, first.socket);
  await turn();
  assert.deepEqual(events, ["first:start", "second:start"]);
  assert.equal(await pendingSecond, "second-result");
  for (const event of ["finish", "close", "socket"]) {
    assert.equal(first.response.listenerCount(event), 0);
    assert.equal(second.response.listenerCount(event), 0);
  }
  assert.equal(first.socket.listenerCount("close"), 0);
});

test("closing while a slow first handler is pending skips its queued successor and releases listeners", async () => {
  const first = fixture();
  const second = fixture(false);
  second.request.socket = first.socket;
  const events = [];
  let unblock;
  const pendingFirst = runInRequestOrder(first.request, first.response, async () => {
    events.push("first:start");
    await new Promise((resolve) => { unblock = resolve; });
    events.push("first:return");
    return "first-result";
  });
  const pendingSecond = runInRequestOrder(second.request, second.response, () => {
    events.push("second-must-not-run");
    return "second-result";
  });
  await turn();
  first.socket.destroy();
  assert.equal(await pendingSecond, undefined);
  assert.deepEqual(events, ["first:start"], "the queued handler never started on the dead socket");
  unblock();
  assert.equal(await pendingFirst, "first-result");
  assert.deepEqual(events, ["first:start", "first:return"]);
  assert.equal(first.response.listenerCount("finish"), 0);
  assert.equal(first.response.listenerCount("close"), 0);
  assert.equal(first.socket.listenerCount("close"), 0);
  assert.equal(second.response.listenerCount("socket"), 0);
});

test("a queued handler is skipped after the shared socket is marked closing", async () => {
  const first = fixture();
  const second = fixture(false);
  second.request.socket = first.socket;
  const events = [];
  let unblock;
  const pendingFirst = runInRequestOrder(first.request, first.response, async () => {
    events.push("first:start");
    await new Promise((resolve) => { unblock = resolve; });
    finish(first.response);
    return "first-result";
  });
  const pendingSecond = runInRequestOrder(second.request, second.response, () => {
    events.push("second-must-not-run");
    return "second-result";
  });
  await turn();
  markConnectionClosing(first.request);
  unblock();
  own(second.response, first.socket);
  assert.equal(await pendingFirst, "first-result");
  assert.equal(await pendingSecond, undefined);
  assert.deepEqual(events, ["first:start"]);
  for (const event of ["finish", "close", "socket"]) assert.equal(first.response.listenerCount(event), 0);
  assert.equal(first.socket.listenerCount("close"), 0);
});

test("an earlier rejection reaches its caller immediately while the next handler still waits for its response", async () => {
  const first = fixture();
  const second = fixture(false);
  second.request.socket = first.socket;
  const events = [];
  const pendingFirst = runInRequestOrder(first.request, first.response, async () => {
    events.push("first:start");
    throw new Error("private first handler failure");
  });
  const pendingSecond = runInRequestOrder(second.request, second.response, async () => {
    events.push("second:start");
    finish(second.response);
    return "second-result";
  });
  await assert.rejects(pendingFirst, /private first handler failure/);
  await turn();
  assert.deepEqual(events, ["first:start"]);
  finish(first.response);
  own(second.response, first.socket);
  assert.equal(await pendingSecond, "second-result");
  assert.deepEqual(events, ["first:start", "second:start"]);
  assert.equal(first.response.listenerCount("close"), 0);
  assert.equal(first.socket.listenerCount("close"), 0);
});

test("a synchronous handler throw reaches its caller immediately without wedging the next response", async () => {
  const first = fixture();
  const second = fixture(false);
  second.request.socket = first.socket;
  const pendingFirst = runInRequestOrder(first.request, first.response, () => {
    throw new TypeError("private synchronous failure");
  });
  const pendingSecond = runInRequestOrder(second.request, second.response, () => {
    finish(second.response);
    return "second-result";
  });
  await assert.rejects(pendingFirst, /private synchronous failure/);
  finish(first.response);
  own(second.response, first.socket);
  assert.equal(await pendingSecond, "second-result");
  assert.equal(first.response.listenerCount("finish"), 0);
  assert.equal(first.socket.listenerCount("close"), 0);
});

test("finishing a response releases the next handler even if the first continues work after replying", async () => {
  const first = fixture();
  const second = fixture(false);
  second.request.socket = first.socket;
  let unblock;
  const events = [];
  const pendingFirst = runInRequestOrder(first.request, first.response, async () => {
    events.push("first:start");
    finish(first.response);
    events.push("response-sent");
    await new Promise((resolve) => { unblock = resolve; });
    events.push("first:work-after-reply");
    return "first-result";
  });
  const pendingSecond = runInRequestOrder(second.request, second.response, () => {
    events.push("second:start");
    finish(second.response);
    return "second-result";
  });
  await turn();
  assert.deepEqual(events, ["first:start", "response-sent"], "the first handler has not returned yet");
  own(second.response, first.socket);
  await turn();
  assert.deepEqual(events, ["first:start", "response-sent", "second:start"]);
  assert.equal(await pendingSecond, "second-result");
  unblock();
  assert.equal(await pendingFirst, "first-result");
  assert.deepEqual(events, ["first:start", "response-sent", "second:start", "first:work-after-reply"]);
});

test("a nested call for an already-admitted request bypasses the queue instead of deadlocking", async () => {
  const { socket, request, response } = fixture();
  let calls = 0;
  const result = await runInRequestOrder(request, response, () => runInRequestOrder(request, response, () => {
    calls += 1;
    finish(response);
    return "nested-result";
  }));
  assert.equal(result, "nested-result");
  assert.equal(calls, 1);
  for (const event of ["finish", "close", "socket"]) assert.equal(response.listenerCount(event), 0);
  assert.equal(socket.listenerCount("close"), 0);
});

test("separate sockets run independently and real-socket wrappers without EventEmitter hooks bypass only those calls", async () => {
  const first = fixture();
  const other = fixture();
  let unblock;
  const events = [];
  const pendingFirst = runInRequestOrder(first.request, first.response, async () => {
    events.push("first:start");
    await new Promise((resolve) => { unblock = resolve; });
    finish(first.response);
    return "first-result";
  });
  await turn();
  assert.equal(await runInRequestOrder(other.request, other.response, () => {
    events.push("other:start");
    finish(other.response);
    return "other-result";
  }), "other-result");
  let calls = 0;
  const plainResponse = { writableFinished: false };
  assert.equal(await runInRequestOrder(first.request, plainResponse, () => {
    calls += 1;
    return "plain-response";
  }), "plain-response");
  assert.equal(await runInRequestOrder({}, null, () => {
    calls += 1;
    return "no-socket";
  }), "no-socket");
  assert.equal(await runInRequestOrder({ socket: new EventEmitter(), httpVersionMajor: 2 }, new EventEmitter(), () => {
    calls += 1;
    return "http2-bypass";
  }), "http2-bypass");
  assert.equal(calls, 3);
  assert.deepEqual(events, ["first:start", "other:start"]);
  unblock();
  assert.equal(await pendingFirst, "first-result");
  assert.deepEqual(events, ["first:start", "other:start"]);
});

test("more than sixteen waiting requests drops that connection instead of retaining an unbounded queue", async () => {
  const first = fixture();
  const events = [];
  const pendingActive = runInRequestOrder(first.request, first.response, () => {
    events.push("active:run");
    return "active-result";
  });
  await turn();
  assert.equal(await pendingActive, "active-result");
  const queued = [];
  for (let index = 0; index < 16; index += 1) {
    const next = fixture(false);
    next.request.socket = first.socket;
    queued.push(runInRequestOrder(next.request, next.response, () => {
      events.push(`queued-${index}:run`);
      return `queued-${index}:result`;
    }));
  }
  const overflow = fixture(false);
  overflow.request.socket = first.socket;
  const dropped = runInRequestOrder(overflow.request, overflow.response, () => {
    events.push("overflow:run");
    return "overflow-result";
  });
  assert.equal(await dropped, undefined);
  assert.equal(first.socket.destroyed, true);
  assert.equal(first.socket.destroyCalls, 1);
  const results = await Promise.all(queued);
  assert.equal(results.some((result) => result !== undefined), false);
  assert.deepEqual(events, ["active:run"], "the active handler's response is dropped with the capped connection; queued work never starts");
  assert.equal(first.response.listenerCount("finish"), 0);
  assert.equal(first.response.listenerCount("close"), 0);
  assert.equal(first.socket.listenerCount("close"), 0);
});
