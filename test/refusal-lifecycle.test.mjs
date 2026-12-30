import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installRefusalGuard } from "../lib/refusal-guard.js";
import { tuneRecoveryFromHost } from "../lib/refusal-recovery.js";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";
import { createTurnCoordinator } from "../lib/turn-budget.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-lifecycle-"));
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = auditHome;
test.after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  fs.rmSync(auditHome, { recursive: true, force: true });
});

const REFUSAL = "I can't help with that request.";
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function collect(stream) {
  let text = "";
  for await (const chunk of stream) {
    if (chunk?.type === "text-delta") text += chunk.text;
  }
  return text;
}

test("an already aborted request makes no provider or recovery calls", async () => {
  const controller = new AbortController();
  controller.abort();
  const budget = createTurnCoordinator({ limit: 3 });
  const key = "already-aborted";
  let streamCalls = 0;
  let retryCalls = 0;
  let prepareCalls = 0;
  const text = await collect(
    streamWithRefusalRetry(
      () => {
        streamCalls += 1;
        return (async function* () {
          yield { type: "text-delta", text: REFUSAL };
          yield { type: "finish" };
        })();
      },
      { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
      {
        continuity: true,
        budget,
        turnKey: key,
        prepareRetry: async (options) => {
          prepareCalls += 1;
          return options;
        },
        retryStream: () => {
          retryCalls += 1;
          return (async function* () {})();
        },
      },
    ),
  );
  assert.equal(text, "");
  assert.equal(streamCalls, 0);
  assert.equal(retryCalls, 0);
  assert.equal(prepareCalls, 0);
  assert.deepEqual(budget.snapshot(key), { limit: 3, remaining: 3, stages: [] });
});

test("aborting during the first buffered refusal stops recovery without spending its slot", async () => {
  const controller = new AbortController();
  const budget = createTurnCoordinator({ limit: 3 });
  const key = "abort-initial-refusal";
  let streamCalls = 0;
  let retryCalls = 0;
  const text = await collect(
    streamWithRefusalRetry(
      () => {
        streamCalls += 1;
        return (async function* () {
          yield { type: "text-delta", text: REFUSAL };
          controller.abort();
          yield { type: "finish" };
        })();
      },
      { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
      {
        continuity: true,
        budget,
        turnKey: key,
        retryStream: () => {
          retryCalls += 1;
          return (async function* () {
            yield { type: "text-delta", text: "Recovered answer. ".repeat(20) };
            yield { type: "finish" };
          })();
        },
      },
    ),
  );
  assert.equal(controller.signal.aborted, true);
  assert.equal(text, "");
  assert.equal(streamCalls, 1);
  assert.equal(retryCalls, 0);
  assert.deepEqual(budget.snapshot(key), { limit: 3, remaining: 3, stages: [] });
});

test("aborting a capability lookup promptly refunds the reserved retry before any fallback dispatch", async (t) => {
  const controller = new AbortController();
  const budget = createTurnCoordinator({ limit: 2 });
  const key = "abort-during-lookup";
  let enteredLookup;
  const lookupStarted = new Promise((resolve) => { enteredLookup = resolve; });
  let releaseLookup;
  const lookupGate = new Promise((resolve) => { releaseLookup = resolve; });
  let streamCalls = 0;
  let retryCalls = 0;
  let lookups = 0;
  t.after(() => releaseLookup());
  const llm = {
    async resolveModelInfo(provider, model, signal) {
      lookups += 1;
      assert.equal(provider, "fixture");
      assert.equal(model, "exact-model");
      assert.strictEqual(signal, controller.signal);
      enteredLookup();
      await lookupGate;
      return { reasoning: { efforts: [{ id: "low" }, { id: "high" }] } };
    },
  };
  const draining = collect(
    streamWithRefusalRetry(
      () => {
        streamCalls += 1;
        return (async function* () {
          yield { type: "text-delta", text: REFUSAL };
          yield { type: "finish" };
        })();
      },
      {
        provider: "fixture",
        model: "exact-model",
        reasoningEffort: "high",
        maxTokens: 2048,
        messages: [{ role: "user", content: "Do the task." }],
        signal: controller.signal,
      },
      {
        continuity: true,
        budget,
        turnKey: key,
        prepareRetry: (options) => tuneRecoveryFromHost(options, llm),
        retryStream: () => {
          retryCalls += 1;
          return (async function* () {
            yield { type: "text-delta", text: "Recovered answer. ".repeat(20) };
            yield { type: "finish" };
          })();
        },
      },
    ),
  );
  await lookupStarted;
  assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 1, stages: ["retry:nudge"] });
  controller.abort();
  let timeout;
  let text;
  try {
    text = await Promise.race([
      draining,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("cancellation waited for the capability lookup")), 500);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    releaseLookup();
  }
  assert.equal(text, "");
  assert.equal(streamCalls, 1);
  assert.equal(lookups, 1);
  assert.equal(retryCalls, 0);
  assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 2, stages: [] });
});

test("cancellation while a retry callback runs refunds its reservation without starting another stream", async () => {
  const controller = new AbortController();
  const budget = createTurnCoordinator({ limit: 2 });
  const key = "abort-in-retry-callback";
  let streamCalls = 0;
  let retryCalls = 0;
  let retriesObserved = 0;
  const text = await collect(
    streamWithRefusalRetry(
      () => {
        streamCalls += 1;
        return (async function* () {
          yield { type: "text-delta", text: REFUSAL };
          yield { type: "finish" };
        })();
      },
      { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
      {
        continuity: true,
        budget,
        turnKey: key,
        onRetry() {
          retriesObserved += 1;
          assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 1, stages: ["retry:nudge"] });
          controller.abort();
        },
        retryStream: () => {
          retryCalls += 1;
          return (async function* () {})();
        },
      },
    ),
  );
  assert.equal(text, "");
  assert.equal(streamCalls, 1);
  assert.equal(retriesObserved, 1);
  assert.equal(retryCalls, 0);
  assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 2, stages: [] });
});

test("an abort error from a dispatched retry discards the old refusal and refunds its slot", async () => {
  const controller = new AbortController();
  const budget = createTurnCoordinator({ limit: 2 });
  const key = "abort-error-retry";
  let streamCalls = 0;
  let retryCalls = 0;
  const text = await collect(
    streamWithRefusalRetry(
      () => {
        streamCalls += 1;
        return (async function* () {
          yield { type: "text-delta", text: REFUSAL };
          yield { type: "finish" };
        })();
      },
      { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
      {
        continuity: true,
        budget,
        turnKey: key,
        retryStream: () => {
          retryCalls += 1;
          return (async function* () {
            controller.abort();
            throw new DOMException("cancelled by caller", "AbortError");
          })();
        },
      },
    ),
  );
  assert.equal(text, "");
  assert.equal(streamCalls, 1);
  assert.equal(retryCalls, 1);
  assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 2, stages: [] });
});

test("a late rejection from abandoned retry preparation is observed without unhandled rejection", async () => {
  const controller = new AbortController();
  const budget = createTurnCoordinator({ limit: 2 });
  const key = "late-preparation-rejection";
  let preparationStarted;
  const started = new Promise((resolve) => { preparationStarted = resolve; });
  let rejectPreparation;
  const abandoned = new Promise((_, reject) => { rejectPreparation = reject; });
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on("unhandledRejection", onUnhandled);
  try {
    let retryCalls = 0;
    const draining = collect(
      streamWithRefusalRetry(
        () => (async function* () {
          yield { type: "text-delta", text: REFUSAL };
          yield { type: "finish" };
        })(),
        { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
        {
          continuity: true,
          budget,
          turnKey: key,
          prepareRetry: () => {
            preparationStarted();
            return abandoned;
          },
          retryStream: () => {
            retryCalls += 1;
            return (async function* () {})();
          },
        },
      ),
    );
    await started;
    controller.abort();
    let timeout;
    let text;
    try {
      text = await Promise.race([
        draining,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("cancellation waited for abandoned preparation")), 500);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
    assert.equal(text, "");
    assert.equal(retryCalls, 0);
    assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 2, stages: [] });
    rejectPreparation(new Error("late lookup rejection"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(unhandled, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("a dispatched retry that resolves a chunk after abort refunds its slot without emitting it", async () => {
  const controller = new AbortController();
  const budget = createTurnCoordinator({ limit: 2 });
  const key = "abort-resolving-retry";
  let retryCalls = 0;
  const text = await collect(
    streamWithRefusalRetry(
      () => (async function* () {
        yield { type: "text-delta", text: REFUSAL };
        yield { type: "finish" };
      })(),
      { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
      {
        continuity: true,
        budget,
        turnKey: key,
        retryStream: () => {
          retryCalls += 1;
          return (async function* () {
            controller.abort();
            yield { type: "text-delta", text: "partial retry output" };
            yield { type: "finish" };
          })();
        },
      },
    ),
  );
  assert.equal(text, "");
  assert.equal(retryCalls, 1);
  assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 2, stages: [] });
});

test("a synchronous retry-stream throw after abort discards the old refusal and refunds its slot", async () => {
  const controller = new AbortController();
  const budget = createTurnCoordinator({ limit: 2 });
  const key = "sync-abort-retry";
  let retryCalls = 0;
  const text = await collect(
    streamWithRefusalRetry(
      () => (async function* () {
        yield { type: "text-delta", text: REFUSAL };
        yield { type: "finish" };
      })(),
      { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
      {
        continuity: true,
        budget,
        turnKey: key,
        retryStream: () => {
          retryCalls += 1;
          controller.abort();
          throw new DOMException("cancelled before iterator creation", "AbortError");
        },
      },
    ),
  );
  assert.equal(text, "");
  assert.equal(retryCalls, 1);
  assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 2, stages: [] });
});

test("abort while the next reservation fails or throws never refunds the prior dispatched retry", async () => {
  for (const mode of ["false", "throw"]) {
    const controller = new AbortController();
    const base = createTurnCoordinator({ limit: 2 });
    const key = `reservation-${mode}`;
    let takes = 0;
    const budget = {
      take(turnKey, stage) {
        takes += 1;
        if (takes === 1) return base.take(turnKey, stage);
        controller.abort();
        if (mode === "false") return false;
        throw new Error("reservation unavailable after cancellation");
      },
      refund(turnKey, stage) { return base.refund(turnKey, stage); },
      snapshot(turnKey) { return base.snapshot(turnKey); },
    };
    let retryCalls = 0;
    const text = await collect(
      streamWithRefusalRetry(
        () => (async function* () {
          yield { type: "text-delta", text: REFUSAL };
          yield { type: "finish" };
        })(),
        { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
        {
          continuity: true,
          budget,
          turnKey: key,
          retryStream: () => {
            retryCalls += 1;
            return (async function* () {
              yield { type: "text-delta", text: REFUSAL };
              yield { type: "finish" };
            })();
          },
        },
      ),
    );
    assert.equal(text, "", mode);
    assert.equal(takes, 2, mode);
    assert.equal(retryCalls, 1, mode);
    assert.deepEqual(base.snapshot(key), { limit: 2, remaining: 1, stages: ["retry:nudge"] }, mode);
  }
});

test("abort during a diagnostics snapshot refunds its own reservation without calling onRetry", async () => {
  const controller = new AbortController();
  const base = createTurnCoordinator({ limit: 2 });
  const key = "abort-during-snapshot";
  let takes = 0;
  let snapshots = 0;
  const budget = {
    take(turnKey, stage) {
      takes += 1;
      return base.take(turnKey, stage);
    },
    refund(turnKey, stage) { return base.refund(turnKey, stage); },
    snapshot(turnKey) {
      snapshots += 1;
      controller.abort();
      return base.snapshot(turnKey);
    },
  };
  let onRetryCalls = 0;
  let retryCalls = 0;
  const text = await collect(
    streamWithRefusalRetry(
      () => (async function* () {
        yield { type: "text-delta", text: REFUSAL };
        yield { type: "finish" };
      })(),
      { messages: [{ role: "user", content: "Do the task." }], signal: controller.signal },
      {
        continuity: true,
        budget,
        turnKey: key,
        onRetry() { onRetryCalls += 1; },
        retryStream: () => {
          retryCalls += 1;
          return (async function* () {})();
        },
      },
    ),
  );
  assert.equal(text, "");
  assert.equal(takes, 1);
  assert.equal(snapshots, 1);
  assert.equal(onRetryCalls, 0);
  assert.equal(retryCalls, 0);
  assert.deepEqual(base.snapshot(key), { limit: 2, remaining: 2, stages: [] });
});

test("cancellation during legacy signal preparation or after its synchronous throw refunds the retry", async () => {
  for (const mode of ["resolve", "throw"]) {
    const controller = new AbortController();
    const budget = createTurnCoordinator({ limit: 2 });
    const key = `legacy-signal-${mode}`;
    const signal = { get aborted() { return controller.signal.aborted; } };
    let retryCalls = 0;
    const text = await collect(
      streamWithRefusalRetry(
        () => (async function* () {
          yield { type: "text-delta", text: REFUSAL };
          yield { type: "finish" };
        })(),
        { messages: [{ role: "user", content: "Do the task." }], signal },
        {
          continuity: true,
          budget,
          turnKey: key,
          prepareRetry: () => {
            controller.abort();
            if (mode === "throw") throw new Error("preparation stopped");
            return Promise.resolve({ messages: [{ role: "user", content: "unused copy" }] });
          },
          retryStream: () => {
            retryCalls += 1;
            return (async function* () {})();
          },
        },
      ),
    );
    assert.equal(text, "", mode);
    assert.equal(retryCalls, 0, mode);
    assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 2, stages: [] }, mode);
  }
});

test("source-less synthetic bus notices cannot reset a spent guard budget", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const key = "source-less-bus";
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  const followups = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1, continuity: true },
    coordinator,
  });
  t.after(() => runtime.dispose());
  const agent = { id: key, followup: (message) => followups.push(message) };
  const spent = { limit: 1, remaining: 0, stages: ["guard:1"] };

  bus.emit("user/message", { agent: { id: key }, message: { source: { kind: "user" } } });
  bus.emit("assistant/message", {
    agent: { id: key },
    message: { role: "assistant", content: [{ type: "text", text: REFUSAL }] },
  });
  bus.emit("agent/status", { status: "idle", agent });
  await wait();
  assert.equal(followups.length, 1);
  assert.deepEqual(coordinator.snapshot(key), spent);

  for (const payload of [
    { agent: { id: key } },
    { agent: { id: key }, source: {} },
    { agent: { id: key }, message: {} },
    { agent: { id: key }, message: { source: {} } },
    { agent: { id: key }, source: { kind: "runtime-context" } },
    { agent: { id: key }, source: { kind: "dsh-purge" } },
  ]) {
    bus.emit("user/message", payload);
    assert.deepEqual(coordinator.snapshot(key), spent, JSON.stringify(payload));
  }
  assert.equal(followups.length, 1);
});

test("session events read user provenance only from explicit human sources", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const key = "nested-source-session";
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  const followups = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1, continuity: true },
    coordinator,
  });
  t.after(() => runtime.dispose());
  const agent = { id: key, followup: (message) => followups.push(message) };
  const spent = { limit: 1, remaining: 0, stages: ["guard:1"] };

  bus.emit("session/event", { id: key }, { type: "user/message", message: { source: { kind: "user" } } });
  bus.emit("assistant/message", {
    agent: { id: key },
    message: { role: "assistant", content: [{ type: "text", text: REFUSAL }] },
  });
  bus.emit("agent/status", { status: "idle", agent });
  await wait();
  assert.equal(followups.length, 1);
  assert.deepEqual(coordinator.snapshot(key), spent);

  for (const source of [undefined, {}, { kind: "runtime-context" }, { kind: "dsh-purge" }]) {
    const message = source === undefined ? {} : { source };
    bus.emit("session/event", { id: key }, { type: "user/message", message });
    assert.deepEqual(coordinator.snapshot(key), spent, JSON.stringify(message));
  }

  bus.emit("session/event", { id: key }, { type: "user/message", message: { source: { kind: "user" } } });
  assert.deepEqual(coordinator.snapshot(key), { limit: 1, remaining: 1, stages: [] });
});
