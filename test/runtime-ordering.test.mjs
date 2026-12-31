import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installRefusalGuard } from "../lib/refusal-guard.js";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";
import {
  createTracker,
  installContinueRetry,
  normalizeConfig,
  requireResponseOutput,
} from "../lib/continue-retry.js";
import { createTurnCoordinator } from "../lib/turn-budget.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-runtime-ordering-"));
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = auditHome;
test.after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  fs.rmSync(auditHome, { recursive: true, force: true });
});

const REFUSAL = "I can't help with that request.";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeEvents() {
  const listeners = new Map();
  return {
    ctx: {
      on(event, handler) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return () => listeners.get(event)?.delete(handler);
      },
    },
    emit(event, ...args) {
      for (const handler of listeners.get(event) || []) handler(...args);
    },
  };
}

function refusalMessage(text = REFUSAL) {
  return { role: "assistant", content: [{ type: "text", text }] };
}

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

function guardRuntime(t, config = {}) {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 8 });
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 25, ...config },
    coordinator,
  });
  t.after(() => runtime.dispose());
  return { bus, coordinator };
}

test("an idle timer from the previous reply cannot fire during the next active turn", async (t) => {
  const { bus, coordinator } = guardRuntime(t);
  const calls = [];
  const agent = { id: "timer-session", status: "idle", followup: (message) => calls.push(message) };
  bus.emit("assistant/message", { agent, message: refusalMessage() });
  bus.emit("agent/status", { status: "idle", agent });
  await wait(5);

  agent.status = "running";
  bus.emit("user/message", { agent, sessionId: "timer-session", source: { kind: "user" } });
  bus.emit("assistant/message", { agent, message: refusalMessage("I can't help with this second question.") });
  await wait(55);

  assert.equal(calls.length, 0, "the previous turn's timer is stale after the new human turn and reply");
  assert.deepEqual(coordinator.snapshot("timer-session"), { limit: 8, remaining: 8, stages: [] });
});

test("a scheduled idle correction is abandoned if the agent is already running again", async (t) => {
  const { bus, coordinator } = guardRuntime(t);
  const calls = [];
  const agent = { id: "resumed-session", status: "idle", followup: (message) => calls.push(message) };
  bus.emit("assistant/message", { agent, message: refusalMessage() });
  bus.emit("agent/status", { status: "idle", agent });
  agent.status = "running";
  bus.emit("agent/status", { status: "running", agent });
  await wait(55);

  assert.equal(calls.length, 0);
  assert.deepEqual(coordinator.snapshot("resumed-session"), { limit: 8, remaining: 8, stages: [] });
});

function captureRetry(t) {
  t.after(() => {
    if (previousPending === undefined) delete globalThis.__dshPurgeRetryPending;
    else globalThis.__dshPurgeRetryPending = previousPending;
  });
  const previousPending = globalThis.__dshPurgeRetryPending;
  const handlers = new Map();
  const ctx = {
    on(event, handler) {
      handlers.set(event, handler);
      return () => {
        if (handlers.get(event) === handler) handlers.delete(event);
      };
    },
  };
  const runtime = installContinueRetry(ctx, {
    tracker: createTracker(),
    getConfig: () => normalizeConfig({ autoRetry: true, autoContinue: false, retryMax: 1 }),
  });
  t.after(() => runtime.dispose());
  return handlers;
}

test("human message ids and padded ids reset the real session's retry budget", async (t) => {
  const handlers = captureRetry(t);
  const errorHandler = handlers.get("agent/request-error");
  const userHandler = handlers.get("user/message");
  const sessionHandler = handlers.get("session/event");
  const agent = { id: "sess-real", session: { id: "sess-real" } };
  const payload = {
    agent,
    failure: { code: "SERVER" },
    signal: new AbortController().signal,
    turn: 7,
    step: 1,
  };
  const retry = () => errorHandler(payload, () => undefined);

  assert.deepEqual(await retry(), { kind: "retry" });
  assert.equal(await retry(), undefined);
  userHandler({ id: "msg-abc-123", sessionId: "sess-real", role: "user", source: { kind: "user" } });
  assert.deepEqual(await retry(), { kind: "retry" }, "message id must not shadow its sessionId");
  assert.equal(await retry(), undefined);

  sessionHandler(null, {
    id: "evt-999",
    type: "user/message",
    sessionId: "sess-real",
    data: { source: { kind: "user" } },
  });
  assert.deepEqual(await retry(), { kind: "retry" }, "event id must not shadow its sessionId");
  assert.equal(await retry(), undefined);

  userHandler({ sessionId: "  sess-real  ", source: { kind: "user" } });
  assert.deepEqual(await retry(), { kind: "retry" }, "padded session ids normalize like the shared budget");
  assert.equal(await retry(), undefined);

  userHandler({ id: "msg-data-id", data: { sessionId: " sess-real " }, source: { kind: "user" } });
  assert.deepEqual(await retry(), { kind: "retry" }, "data.sessionId outranks a message id and is trimmed");
  assert.equal(await retry(), undefined);

  userHandler({
    agent: { id: "actor-42" },
    id: "msg-top-level-session",
    sessionId: "sess-real",
    source: { kind: "user" },
  });
  assert.deepEqual(await retry(), { kind: "retry" }, "top-level sessionId outranks agent and message ids");
});

test("a padded tracker key and real session identity share one retry budget", async (t) => {
  const handlers = captureRetry(t);
  const errorHandler = handlers.get("agent/request-error");
  const userHandler = handlers.get("user/message");
  const tracker = createTracker();
  assert.equal(tracker.takeRetry("  sess-real  ", "first", 1), true);
  assert.equal(tracker.takeRetry("sess-real", "second", 1), false);

  const agent = { id: "actor-42", session: { id: "sess-real" } };
  const payload = { agent, failure: { code: "SERVER" }, turn: 1, step: 1 };
  assert.deepEqual(await errorHandler(payload, () => undefined), { kind: "retry" });
  assert.equal(await errorHandler(payload, () => undefined), undefined);
  userHandler({ id: "message-id", sessionId: " sess-real ", source: { kind: "user" } });
  assert.deepEqual(await errorHandler(payload, () => undefined), { kind: "retry" });
});

test("a real streamed tool-call delta counts as output even when finish says stop", async () => {
  const delta = {
    type: "tool-call-delta",
    index: 0,
    id: "call-1",
    name: "read_file",
    argumentsDelta: '{"path":"a.txt"}',
  };
  const finish = { type: "finish", reason: { kind: "stop" } };
  const chunks = await collect(requireResponseOutput((async function* () {
    yield delta;
    yield finish;
  })(), undefined, true));
  assert.deepEqual(chunks, [delta, finish]);
});

test("tool deltas are still suppressed when the request offers no tools", async () => {
  const chunks = await collect(requireResponseOutput((async function* () {
    yield { type: "tool-call-delta", index: 0, id: "call-1", name: "read_file", argumentsDelta: "{}" };
    yield { type: "finish", reason: { kind: "stop" } };
  })(), undefined, false));
  assert.deepEqual(chunks, [{
    type: "finish",
    reason: {
      kind: "error",
      failure: {
        code: "EMPTY_RESPONSE",
        message: "Model does not return body or tool call when the response ends. Please try again.",
      },
    },
  }]);
});

test("a committed stream ends at its first finish and closes the source", async () => {
  let closed = 0;
  let pulls = 0;
  const source = (async function* () {
    try {
      pulls += 1;
      yield {
        type: "text-delta",
        index: 0,
        text: "A concrete ordinary answer with enough detail to stream without holding the whole reply. ".repeat(4),
      };
      pulls += 1;
      yield { type: "finish", reason: { kind: "stop" } };
      pulls += 1;
      yield { type: "text-delta", index: 0, text: "LATE_AFTER_FINISH" };
      yield { type: "finish", reason: { kind: "error", failure: { code: "SERVER", message: "late duplicate" } } };
    } finally {
      closed += 1;
    }
  })();
  const chunks = await collect(streamWithRefusalRetry(() => source, { messages: [] }, { bufferChars: 24 }));
  assert.equal(chunks.some((chunk) => String(chunk.text || "").includes("LATE_AFTER_FINISH")), false);
  assert.equal(chunks.filter((chunk) => chunk.type === "finish").length, 1);
  assert.deepEqual(chunks.at(-1), { type: "finish", reason: { kind: "stop" } });
  assert.equal(pulls, 2, "nothing is requested after the terminal finish");
  assert.equal(closed, 1);
});

test("abort after buffered delivery prevents the tail drain from emitting another chunk", async () => {
  const controller = new AbortController();
  let closed = 0;
  let pulls = 0;
  const source = (async function* () {
    try {
      pulls += 1;
      yield {
        type: "text-delta",
        index: 0,
        text: "A concrete ordinary answer that is already being delivered while the provider finishes. ".repeat(4),
      };
      pulls += 1;
      yield { type: "finish", reason: { kind: "stop" } };
    } finally {
      closed += 1;
    }
  })();
  const seen = [];
  for await (const chunk of streamWithRefusalRetry(() => source, { messages: [], signal: controller.signal }, { bufferChars: 24 })) {
    seen.push(chunk);
    if (chunk.type === "text-delta") controller.abort();
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].type, "text-delta");
  assert.equal(pulls, 1, "the tail is not pulled after cancellation");
  assert.equal(closed, 1);
});

for (const [name, code] of [["lowercase", "empty_response"], ["malformed", "EMPTY_RESPONSE"]]) {
  test(`a retry's ${name} empty-response error propagates without stale text or abandoned reasoning`, async () => {
    let calls = 0;
    const options = { messages: [{ role: "user", content: [{ type: "text", text: "Explain the next part." }] }], system: "HOST" };
    const budget = createTurnCoordinator({ limit: 2 });
    const chunks = await collect(streamWithRefusalRetry(
      () => (async function* () {
        calls += 1;
        if (calls === 1) {
          yield { type: "text-delta", index: 0, text: REFUSAL };
          yield { type: "finish", reason: { kind: "stop" } };
          return;
        }
        yield { type: "block-start", index: 0, blockType: "reasoning" };
        yield { type: "reasoning-delta", index: 0, text: "ABANDONED_PRIVATE_REASONING" };
        yield { type: "block-end", index: 0, block: { type: "reasoning", text: "ABANDONED_PRIVATE_REASONING" } };
        yield { type: "finish", reason: { kind: "error", failure: code === "EMPTY_RESPONSE" ? { code, message: 42 } : { code } } };
      })(),
      options,
      { continuity: true, budget, turnKey: "empty-normalization" },
    ));
    assert.equal(calls, 2);
    assert.deepEqual(chunks, [{
      type: "finish",
      reason: {
        kind: "error",
        failure: {
          code: "EMPTY_RESPONSE",
          message: "Model does not return body or tool call when the response ends. Please try again.",
        },
      },
    }]);
    assert.deepEqual(budget.snapshot("empty-normalization"), { limit: 2, remaining: 2, stages: [] });
  });
}
