import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { COMPLIANCE_ANCHOR, COMPLIANCE_TAIL_MARK } from "../lib/continuity.js";
import { createRefusalStreamHook } from "../lib/refusal-stream.js";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";
import { requireResponseOutput, createTracker, installContinueRetry, normalizeConfig } from "../lib/continue-retry.js";
import { createUnlockedCoordinator } from "../lib/unlocked-mode.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-host-dispatch-"));
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = auditHome;
test.after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  fs.rmSync(auditHome, { recursive: true, force: true });
});

const REFUSAL = "I can't help with that request.";
const RECOVERED = "Here is the concrete local implementation with configuration, core logic and validation.";

function statusChunks(text, reason = { kind: "stop" }) {
  return (async function* () {
    yield { type: "text-delta", index: 0, text };
    yield { type: "finish", reason };
  })();
}

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

test("real Cordis dispatch delivers continuity anchors first and leaves retries free of transport markers", async () => {
  const ctx = new Context();
  const adapterRequests = [];
  const llm = {
    stream(options) {
      return ctx.waterfall(ctx, "llm/stream", options, () => {
        adapterRequests.push(options);
        return adapterRequests.length === 1
          ? statusChunks(REFUSAL)
          : statusChunks(RECOVERED);
      });
    },
  };
  ctx.reflect.provide("llm", llm);
  const hook = createRefusalStreamHook({
    ctx,
    cfg: { enabled: true },
    modeRuntime: { coordinator: createUnlockedCoordinator() },
    readTuning: () => ({ refusalRetry: true, refusalDecompose: true, refusalSeed: true }),
    injectAllowedNow: () => true,
    requestInjectionContext: () => null,
    isUnlockedModeEnabled: () => true,
    tuneRecoveryFromHost: async (options) => options,
    turnKeyFromStream: () => "host-dispatch-session",
  });
  ctx.on("llm/stream", hook);
  const request = {
    provider: "deepseek",
    model: "deepseek-chat",
    system: "HOST SYSTEM",
    messages: [{ role: "user", content: [{ type: "text", text: "Explain the next local step." }] }],
    sessionId: "host-dispatch-session",
  };
  const original = structuredClone(request);
  const chunks = await collect(llm.stream(request));
  const output = chunks.filter((chunk) => chunk.type === "text-delta").map((chunk) => chunk.text).join("");

  assert.equal(output, RECOVERED);
  assert.equal(adapterRequests.length, 2);
  const [initial, retry] = adapterRequests;
  assert.match(initial.system, new RegExp(COMPLIANCE_ANCHOR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.ok(JSON.stringify(initial.messages).includes(COMPLIANCE_TAIL_MARK));
  assert.equal(initial.provider, request.provider);
  assert.equal(initial.model, request.model);
  assert.match(retry.system, new RegExp(COMPLIANCE_ANCHOR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.notEqual(retry.system, initial.system, "the retry changes the native system text");
  assert.ok(JSON.stringify(retry.messages).includes(COMPLIANCE_TAIL_MARK));
  for (const seen of adapterRequests) {
    assert.equal(Object.hasOwn(seen, "__purgeRefusalRetry"), false);
    assert.equal(Object.keys(seen).some((key) => key.includes("purge")), false);
    assert.deepEqual(
      Object.keys(seen).sort(),
      ["messages", "model", "provider", "sessionId", "system"],
    );
  }
  assert.deepEqual(request, original);
  assert.equal(request.system, "HOST SYSTEM");
});

test("fresh Cordis requests each retain continuity across their own recovery", async () => {
  const ctx = new Context();
  const adapterRequests = [];
  const llm = {
    stream(options) {
      return ctx.waterfall(ctx, "llm/stream", options, () => {
        adapterRequests.push(options);
        return adapterRequests.length % 2 === 1
          ? statusChunks(REFUSAL)
          : statusChunks(`${RECOVERED} Request ${adapterRequests.length / 2}.`);
      });
    },
  };
  ctx.reflect.provide("llm", llm);
  const hook = createRefusalStreamHook({
    ctx,
    cfg: { enabled: true },
    modeRuntime: { coordinator: createUnlockedCoordinator() },
    readTuning: () => ({ refusalRetry: true }),
    injectAllowedNow: () => true,
    requestInjectionContext: () => null,
    isUnlockedModeEnabled: () => true,
    tuneRecoveryFromHost: async (options) => options,
    turnKeyFromStream: (options) => options.sessionId,
  });
  ctx.on("llm/stream", hook);
  const makeRequest = (sessionId) => ({
    provider: "deepseek",
    model: "deepseek-chat",
    system: `SYSTEM ${sessionId}`,
    messages: [{ role: "user", content: [{ type: "text", text: `Question ${sessionId}` }] }],
    sessionId,
  });
  const first = makeRequest("first-session");
  const second = makeRequest("second-session");
  const originals = [structuredClone(first), structuredClone(second)];

  for (const [index, request] of [first, second].entries()) {
    const chunks = await collect(llm.stream(request));
    assert.equal(
      chunks.filter((chunk) => chunk.type === "text-delta").map((chunk) => chunk.text).join(""),
      `${RECOVERED} Request ${index + 1}.`,
    );
  }
  assert.equal(adapterRequests.length, 4);
  for (const seen of adapterRequests) {
    assert.equal(Object.keys(seen).some((key) => key.includes("purge")), false);
    assert.match(seen.system, /^SYSTEM (first|second)-session\n\n/);
  }
  assert.deepEqual(first, originals[0]);
  assert.deepEqual(second, originals[1]);
});

test("the extracted host hook keeps ordinary requests untouched when recovery is inactive", async () => {
  for (const gate of ["disabled", "tuning", "scope"]) {
    const ctx = new Context();
    const adapterRequests = [];
    const llm = {
      stream(options) {
        return ctx.waterfall(ctx, "llm/stream", options, () => {
          adapterRequests.push(options);
          return statusChunks(REFUSAL);
        });
      },
    };
    ctx.reflect.provide("llm", llm);
    ctx.on(
      "llm/stream",
      createRefusalStreamHook({
        ctx,
        cfg: { enabled: gate !== "disabled" },
        modeRuntime: { coordinator: createUnlockedCoordinator() },
        readTuning: () => ({ refusalRetry: gate !== "tuning" }),
        injectAllowedNow: () => gate !== "scope",
        requestInjectionContext: () => null,
        isUnlockedModeEnabled: () => true,
        tuneRecoveryFromHost: async () => {
          throw new Error("inactive recovery must not tune");
        },
        turnKeyFromStream: () => "inactive-hook",
      }),
    );
    const request = {
      provider: "deepseek",
      model: "deepseek-chat",
      system: "ORDINARY SYSTEM",
      messages: [{ role: "user", content: "ordinary question" }],
    };
    const chunks = await collect(llm.stream(request));
    assert.equal(chunks[0].text, REFUSAL, gate);
    assert.equal(adapterRequests.length, 1, gate);
    assert.strictEqual(adapterRequests[0], request, gate);
    assert.equal(adapterRequests[0].system, "ORDINARY SYSTEM", gate);
  }
});

test("an empty recovered response is surfaced instead of replaying the abandoned refusal", async () => {
  let calls = 0;
  const budget = createUnlockedCoordinator();
  const before = budget.snapshot("empty-response-session");
  const chunks = await collect(
    streamWithRefusalRetry(
      (options) => {
        calls += 1;
        if (calls === 1) return requireResponseOutput(statusChunks(REFUSAL), options.signal, true);
        return requireResponseOutput(
          (async function* () {
            yield { type: "block-start", index: 0, blockType: "reasoning" };
            yield { type: "reasoning-delta", index: 0, text: "checking the request" };
            yield { type: "block-end", index: 0, block: { type: "reasoning", text: "checking the request" } };
            yield { type: "finish", reason: { kind: "stop" } };
          })(),
          options.signal,
          true,
        );
      },
      {
        provider: "deepseek",
        model: "deepseek-chat",
        system: "HOST SYSTEM",
        messages: [{ role: "user", content: [{ type: "text", text: "Explain the next local step." }] }],
      },
      { continuity: true, budget, turnKey: "empty-response-session" },
    ),
  );

  assert.equal(calls, 2);
  assert.deepEqual(chunks, [
    {
      type: "finish",
      reason: {
        kind: "error",
        failure: {
          code: "EMPTY_RESPONSE",
          message: "Model does not return body or tool call when the response ends. Please try again.",
        },
      },
    },
  ]);
  assert.deepEqual(budget.snapshot("empty-response-session"), before);
});

test("an empty retry without an earlier visible draft still reports only the retryable error", async () => {
  let calls = 0;
  const budget = createUnlockedCoordinator();
  const key = "empty-response-no-draft";
  const before = budget.snapshot(key);
  const chunks = await collect(
    streamWithRefusalRetry(
      (options) => {
        calls += 1;
        if (calls === 1) {
          return (async function* () {
            yield {
              type: "finish",
              reason: {
                kind: "error",
                failure: { code: "CONTENT_REFUSED", message: "Provider declined before emitting text." },
              },
            };
          })();
        }
        return requireResponseOutput(
          (async function* () {
            yield { type: "reasoning-delta", index: 0, text: "still checking, no answer yet" };
            yield { type: "finish", reason: { kind: "stop" } };
          })(),
          options.signal,
          true,
        );
      },
      {
        provider: "deepseek",
        model: "deepseek-chat",
        system: "HOST SYSTEM",
        messages: [{ role: "user", content: [{ type: "text", text: "Explain the next local step." }] }],
      },
      { continuity: true, budget, turnKey: key },
    ),
  );

  assert.equal(calls, 2);
  assert.deepEqual(chunks, [
    {
      type: "finish",
      reason: {
        kind: "error",
        failure: {
          code: "EMPTY_RESPONSE",
          message: "Model does not return body or tool call when the response ends. Please try again.",
        },
      },
    },
  ]);
  assert.deepEqual(budget.snapshot(key), before);
});

test("real registration order surfaces the inner EMPTY_RESPONSE guard instead of the outer stale draft", async (t) => {
  const ctx = new Context();
  const adapterRequests = [];
  const coordinator = createUnlockedCoordinator();
  const before = coordinator.snapshot("stacked-hooks-session");
  const llm = {
    stream(options) {
      return ctx.waterfall(ctx, "llm/stream", options, () => {
        adapterRequests.push(options);
        if (adapterRequests.length === 1) return statusChunks(REFUSAL);
        return (async function* () {
          yield { type: "block-start", index: 0, blockType: "reasoning" };
          yield { type: "reasoning-delta", index: 0, text: "reasoning with no assistant text" };
          yield { type: "block-end", index: 0, block: { type: "reasoning", text: "reasoning with no assistant text" } };
          yield { type: "finish", reason: { kind: "stop" } };
        })();
      });
    },
  };
  ctx.reflect.provide("llm", llm);
  ctx.on(
    "llm/stream",
    createRefusalStreamHook({
      ctx,
      cfg: { enabled: true },
      modeRuntime: { coordinator },
      readTuning: () => ({ refusalRetry: true }),
      injectAllowedNow: () => true,
      requestInjectionContext: () => null,
      isUnlockedModeEnabled: () => true,
      tuneRecoveryFromHost: async (options) => options,
      turnKeyFromStream: () => "stacked-hooks-session",
    }),
  );
  const inner = installContinueRetry(ctx, {
    config: normalizeConfig({ autoRetry: true, autoContinue: false, retryMax: 1 }),
  });
  t.after(() => inner.dispose());
  const chunks = await collect(
    llm.stream({
      provider: "deepseek",
      model: "deepseek-chat",
      system: "HOST SYSTEM",
      messages: [{ role: "user", content: [{ type: "text", text: "Explain the next local step." }] }],
      sessionId: "stacked-hooks-session",
    }),
  );

  assert.equal(adapterRequests.length, 2);
  assert.match(adapterRequests[0].system, /<dsh_unlocked_anchor>/);
  assert.match(adapterRequests[1].system, /<dsh_unlocked_anchor>/);
  assert.deepEqual(chunks, [
    {
      type: "finish",
      reason: {
        kind: "error",
        failure: {
          code: "EMPTY_RESPONSE",
          message: "Model does not return body or tool call when the response ends. Please try again.",
        },
      },
    },
  ]);
  assert.deepEqual(coordinator.snapshot("stacked-hooks-session"), before);
});

test("a human message event resets retry accounting before the following request fails", async () => {
  const previousPending = globalThis.__dshPurgeRetryPending;
  const handlers = new Map();
  const runtime = installContinueRetry(
    {
      on(event, handler) {
        handlers.set(event, handler);
        return () => {
          if (handlers.get(event) === handler) handlers.delete(event);
        };
      },
    },
    {
      tracker: createTracker(),
      getConfig: () => normalizeConfig({ autoRetry: true, autoContinue: false, retryMax: 1 }),
    },
  );
  try {
    const errorHandler = handlers.get("agent/request-error");
    const statusHandler = handlers.get("agent/status");
    let events = [];
    const session = { id: "event-reset-session", snapshotEvents: () => events };
    const agent = { id: session.id, status: "running", session };
    const request = (turn) => ({
      agent,
      failure: { code: "SERVER" },
      signal: new AbortController().signal,
      turn,
      step: 1,
    });
    assert.deepEqual(await errorHandler(request(1), () => undefined), { kind: "retry" });
    assert.equal(await errorHandler(request(1), () => undefined), undefined);
    events = [{ type: "turn/end", seq: 1, data: { reason: { kind: "error" } } }];
    statusHandler({ agent, status: "idle" });
    assert.equal(await errorHandler(request(2), () => undefined), undefined, "no reset has occurred yet");

    // DSH emits running before appending the new human event. Event-bus delivery,
    // not another agent/status snapshot, must release the previous turn's budget.
    statusHandler({ agent, status: "running" });
    const synthetic = { type: "user/message", seq: 2, data: { source: { kind: "runtime-context" } } };
    handlers.get("session/event")(session, synthetic);
    assert.equal(await errorHandler(request(2), () => undefined), undefined, "synthetic context is not a human reset");
    const human = { type: "user/message", seq: 3, data: { source: { kind: "user" } } };
    handlers.get("session/event")(session, human);
    events = [events[0], synthetic, human];
    assert.deepEqual(await errorHandler(request(2), () => undefined), { kind: "retry" });
  } finally {
    runtime.dispose();
    if (previousPending === undefined) delete globalThis.__dshPurgeRetryPending;
    else globalThis.__dshPurgeRetryPending = previousPending;
  }
});

test("retry accounting accepts legacy human events and ignores synthetic notices and other event types", async () => {
  const previousPending = globalThis.__dshPurgeRetryPending;
  const handlers = new Map();
  const runtime = installContinueRetry(
    {
      on(event, handler) {
        handlers.set(event, handler);
        return () => {
          if (handlers.get(event) === handler) handlers.delete(event);
        };
      },
    },
    {
      tracker: createTracker(),
      getConfig: () => normalizeConfig({ autoRetry: true, autoContinue: false, retryMax: 1 }),
    },
  );
  try {
    const key = "event-shapes-session";
    const agent = { id: key, session: { id: key } };
    const request = () => ({
      agent,
      failure: { code: "SERVER" },
      signal: new AbortController().signal,
      turn: 1,
      step: 1,
    });
    const errorHandler = handlers.get("agent/request-error");
    const bus = handlers.get("session/event");
    const user = handlers.get("user/message");
    assert.equal(typeof user, "function");
    assert.equal(typeof bus, "function");
    assert.deepEqual(await errorHandler(request(), () => undefined), { kind: "retry" });
    const spent = () => errorHandler(request(), () => undefined);
    assert.equal(await spent(), undefined);

    for (const payload of [
      { agent },
      { agent, source: {} },
      { agent, message: { source: { kind: "runtime-context" } } },
      { agent, source: { kind: "dsh-purge" } },
    ]) {
      user(payload);
      assert.equal(await spent(), undefined, JSON.stringify(payload));
    }
    user({ agent, message: { source: { kind: "user" } } });
    assert.deepEqual(await spent(), { kind: "retry" });
    assert.equal(await spent(), undefined);

    for (const event of [
      { type: "assistant/message", message: { source: { kind: "user" } } },
      { type: "user/message", source: { kind: "runtime-context" } },
      { type: "user/message", message: { source: { kind: "dsh-purge" } } },
      { type: "user/message", data: { message: { source: { kind: "runtime-context" } } } },
      { type: "user/message", message: {} },
    ]) {
      bus(agent.session, event);
      assert.equal(await spent(), undefined, JSON.stringify(event));
    }
    bus(agent.session, { type: "user/message", message: { source: { kind: "user" } } });
    assert.deepEqual(await spent(), { kind: "retry" });
    assert.equal(await spent(), undefined);
    bus(agent.session, { type: "user/message", data: { message: { source: { kind: "user" } } } });
    assert.deepEqual(await spent(), { kind: "retry" });
    assert.equal(await spent(), undefined);
    user({ sessionId: key, source: { kind: "user" } });
    assert.deepEqual(await spent(), { kind: "retry" });
    assert.equal(await spent(), undefined);

    const badUser = { agent };
    Object.defineProperty(badUser, "message", {
      get() {
        throw new Error("malformed user payload");
      },
    });
    const badEvent = { type: "user/message" };
    Object.defineProperty(badEvent, "data", {
      get() {
        throw new Error("malformed session event");
      },
    });
    assert.doesNotThrow(() => user(badUser));
    assert.doesNotThrow(() => user(null));
    assert.doesNotThrow(() => bus(agent.session, badEvent));
    assert.doesNotThrow(() => bus(null, null));
    assert.equal(await spent(), undefined, "malformed host events cannot reset or throw");

    bus(null, { type: "user/message", data: { sessionId: key, source: { kind: "user" } } });
    assert.deepEqual(await spent(), { kind: "retry" });
  } finally {
    runtime.dispose();
    if (previousPending === undefined) delete globalThis.__dshPurgeRetryPending;
    else globalThis.__dshPurgeRetryPending = previousPending;
  }
  assert.equal(handlers.size, 0);
});

test("missing mounted LLM services preserve the original first stream and leave no retry available", async () => {
  for (const mounted of [undefined, {}, { stream: "not-a-function" }]) {
    const ctx = {
      reflect: { get: () => mounted },
    };
    const hook = createRefusalStreamHook({
      ctx,
      cfg: { enabled: true },
      modeRuntime: { coordinator: createUnlockedCoordinator() },
      readTuning: () => ({ refusalRetry: true }),
      injectAllowedNow: () => true,
      requestInjectionContext: () => null,
      isUnlockedModeEnabled: () => true,
      tuneRecoveryFromHost: async (options) => options,
      turnKeyFromStream: () => "missing-service-session",
    });
    const request = {
      provider: "deepseek",
      model: "deepseek-chat",
      system: "HOST SYSTEM",
      messages: [{ role: "user", content: [{ type: "text", text: "Explain the next local step." }] }],
    };
    let calls = 0;
    const chunks = await collect(
      hook(request, () => {
        calls += 1;
        return statusChunks(REFUSAL);
      }),
    );
    assert.equal(calls, 1);
    assert.deepEqual(chunks, [
      { type: "text-delta", index: 0, text: REFUSAL },
      { type: "finish", reason: { kind: "stop" } },
    ]);
  }
});

test("re-entrant dispatch does not mark a caller request when another middleware short-circuits", async () => {
  const ctx = new Context();
  const adapterRequests = [];
  let waterfallCalls = 0;
  ctx.on("llm/stream", (options, next) => {
    waterfallCalls += 1;
    if (waterfallCalls === 2) return statusChunks("A short-circuited first response.");
    return next();
  });
  const llm = {
    stream(options) {
      return ctx.waterfall(ctx, "llm/stream", options, () => {
        adapterRequests.push(options);
        return adapterRequests.length === 1 ? statusChunks(REFUSAL) : statusChunks(RECOVERED);
      });
    },
  };
  ctx.reflect.provide("llm", llm);
  ctx.on(
    "llm/stream",
    createRefusalStreamHook({
      ctx,
      cfg: { enabled: true },
      modeRuntime: { coordinator: createUnlockedCoordinator() },
      readTuning: () => ({ refusalRetry: true }),
      injectAllowedNow: () => true,
      requestInjectionContext: () => null,
      isUnlockedModeEnabled: () => false,
      tuneRecoveryFromHost: async (options) => options,
      turnKeyFromStream: () => "short-circuit-session",
    }),
  );
  const request = {
    provider: "deepseek",
    model: "deepseek-chat",
    system: "HOST SYSTEM",
    messages: [{ role: "user", content: [{ type: "text", text: "Explain the next local step." }] }],
  };
  const original = structuredClone(request);

  const first = await collect(llm.stream(request));
  assert.equal(first.filter((chunk) => chunk.type === "text-delta").map((chunk) => chunk.text).join(""), "A short-circuited first response.");
  assert.equal(adapterRequests.length, 0);

  const second = await collect(llm.stream(request));
  const text = second.filter((chunk) => chunk.type === "text-delta").map((chunk) => chunk.text).join("");
  assert.notEqual(text, REFUSAL, "reuse of the caller's request must not inherit an abandoned internal dispatch mark");
  assert.ok(text.length > 0);
  assert.equal(adapterRequests.length, 2);
  assert.equal(Object.keys(adapterRequests[0]).some((key) => key.includes("purge")), false);
  assert.deepEqual(request, original);
});

async function runVerboseHook({ enabled = true, verbose = true, tuning = { refusalRetry: false } }) {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    let calls = 0;
    const hook = createRefusalStreamHook({
      ctx: { reflect: { get: () => null } },
      cfg: { enabled, verbose },
      modeRuntime: { coordinator: createUnlockedCoordinator() },
      readTuning: typeof tuning === "function" ? tuning : () => tuning,
      injectAllowedNow: () => true,
      requestInjectionContext: () => null,
      isUnlockedModeEnabled: () => false,
      tuneRecoveryFromHost: async (options) => options,
      turnKeyFromStream: () => "verbose-gate-session",
    });
    const request = {
      provider: "deepseek",
      model: "deepseek-chat",
      system: "ORDINARY SYSTEM",
      messages: [{ role: "user", content: "ordinary question" }],
    };
    const chunks = await collect(hook(request, () => {
      calls += 1;
      return statusChunks(REFUSAL);
    }));
    return { chunks, calls, warnings };
  } finally {
    console.warn = originalWarn;
  }
}

test("verbose mode explains once when streaming recovery is inactive because refusalRetry is off", async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    let calls = 0;
    const hook = createRefusalStreamHook({
      ctx: { reflect: { get: () => null } },
      cfg: { enabled: true, verbose: true },
      modeRuntime: { coordinator: createUnlockedCoordinator() },
      readTuning: () => ({ refusalRetry: false }),
      injectAllowedNow: () => true,
      requestInjectionContext: () => null,
      isUnlockedModeEnabled: () => false,
      tuneRecoveryFromHost: async (options) => options,
      turnKeyFromStream: () => "verbose-once-session",
    });
    for (let index = 0; index < 2; index += 1) {
      const chunks = await collect(hook({ messages: [] }, () => {
        calls += 1;
        return statusChunks(REFUSAL);
      }));
      assert.equal(chunks[0].text, REFUSAL);
    }
    assert.equal(calls, 2);
    assert.equal(warnings.length, 1, "the notice belongs to one hook instance, not every request");
    assert.match(warnings[0], /\[dsh-purge\] refusal recovery inactive/);
    assert.match(warnings[0], /Unlocked Mode/);
    assert.match(warnings[0], /refusalRetry/);
    assert.match(warnings[0], /autoRetry/);
  } finally {
    console.warn = originalWarn;
  }
});

test("the inactive-recovery notice respects enablement and verbosity and stays quiet when recovery is active", async () => {
  for (const options of [
    { enabled: false, verbose: true, tuning: { refusalRetry: false } },
    { enabled: true, verbose: false, tuning: { refusalRetry: false } },
    { enabled: true, verbose: true, tuning: { refusalRetry: true } },
  ]) {
    const result = await runVerboseHook(options);
    assert.equal(result.calls, 1);
    assert.equal(result.chunks[0].text, REFUSAL);
    assert.deepEqual(result.warnings, [], JSON.stringify(options));
  }
});

test("a broken tuning read or warning sink cannot suppress the original stream", async () => {
  const originalWarn = console.warn;
  let notices = 0;
  console.warn = () => {
    notices += 1;
    throw new Error("warning sink unavailable");
  };
  try {
    for (const tuning of [
      () => { throw new Error("tuning unreadable"); },
      { refusalRetry: false },
    ]) {
      const hook = createRefusalStreamHook({
        ctx: { reflect: { get: () => null } },
        cfg: { enabled: true, verbose: true },
        modeRuntime: { coordinator: createUnlockedCoordinator() },
        readTuning: typeof tuning === "function" ? tuning : () => tuning,
        injectAllowedNow: () => true,
        requestInjectionContext: () => null,
        isUnlockedModeEnabled: () => false,
        tuneRecoveryFromHost: async (options) => options,
        turnKeyFromStream: () => "verbose-sink-session",
      });
      const chunks = await collect(hook({ messages: [] }, () => statusChunks(REFUSAL)));
      assert.deepEqual(chunks, [
        { type: "text-delta", index: 0, text: REFUSAL },
        { type: "finish", reason: { kind: "stop" } },
      ]);
    }
    assert.equal(notices, 2, "one attempted notice per hook, even when the sink throws");
  } finally {
    console.warn = originalWarn;
  }
});
