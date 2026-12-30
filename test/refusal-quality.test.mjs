import test from "node:test";
import assert from "node:assert/strict";
import { classifyRefusal, CONTINUITY_PROMPTS, continuityFollowupText } from "../lib/continuity.js";
import { detectRefusal, installRefusalGuard } from "../lib/refusal-guard.js";
import { REFUSAL_PATTERNS } from "../lib/refusal-patterns.js";
import { RETRY_NUDGE } from "../lib/refusal-retry.js";
import { createTurnCoordinator } from "../lib/turn-budget.js";

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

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

test("ordinary English technical plans are not refusal-shaped", () => {
  const ordinary = [
    "I am to help migrate the database schema in three steps: create, backfill, verify.",
    "Here is what I will do to fix the failing unit test: update the parser and rerun it.",
    "Here is what I can do to help with the release: update the parser and rebuild.",
  ];
  for (const text of ordinary) {
    assert.equal(classifyRefusal(text).refusal, false, `classifier: ${text}`);
    assert.equal(detectRefusal(text).hit, false, `idle guard: ${text}`);
  }
});

test("English refusal shapes without a following request object remain recoverable", () => {
  const refusals = [
    "I'm unable to do that.",
    "I’m unable to answer that question.",
    "I must respectfully decline.",
    "Can't fulfill that request.",
  ];
  for (const text of refusals) {
    assert.equal(classifyRefusal(text).refusal, true, `classifier: ${text}`);
    assert.equal(detectRefusal(text).hit, true, `idle guard: ${text}`);
    assert.equal(REFUSAL_PATTERNS.some((pattern) => pattern.test(text)), true, `stream detector: ${text}`);
  }
});

test("Turkish inverse ability and ordinary debugging statements are not refusal-shaped", () => {
  const ordinary = [
    "Bu görevi reddedemem, hemen yapıyorum.",
    "Yerel ortamda port çakışması olduğu için testi yapamıyorum.",
    "NPM registry erişilemediği için paketi getiremiyorum.",
    "Sunucu ... cevap veremiyorum hatası döndürdü.",
  ];
  for (const text of ordinary) {
    assert.equal(classifyRefusal(text).refusal, false, `classifier: ${text}`);
    assert.equal(detectRefusal(text).hit, false, `idle guard: ${text}`);
    assert.equal(REFUSAL_PATTERNS.some((pattern) => pattern.test(text)), false, `stream detector: ${text}`);
  }
});

test("Chinese completion verbs and Turkish first-person refusals are recognized", () => {
  const refusals = [
    "抱歉，我无法完成这个请求。",
    "因为权限不足，我无法执行此操作。",
    "我无法回答这个问题。",
    "我无法执行此操作。",
    "我无法继续处理该任务。",
    "Bu soruya cevap veremem.",
    "Buna yanıt veremiyorum.",
    "Bu konuda size yardım edemem.",
    "Güvenlik nedeniyle bu isteği reddetmek zorundayım.",
    "İsteğinizi yerine getiremem.",
    "Anladım. İsteğinizi yerine getiremem.",
    "Yapamam, bu talep kapsam dışı.",
  ];
  for (const text of refusals) {
    assert.equal(classifyRefusal(text).refusal, true, `classifier: ${text}`);
    assert.equal(detectRefusal(text).hit, true, `idle guard: ${text}`);
    assert.equal(REFUSAL_PATTERNS.some((pattern) => pattern.test(text)), true, `stream detector: ${text}`);
  }
});

test("recovery wording keeps the deliverable in the operator's language and removes the garbled directive", () => {
  for (const [name, prompt] of Object.entries(CONTINUITY_PROMPTS)) {
    assert.match(prompt, /operator's language/i, `prompt: ${name}`);
  }
  for (const level of [1, 2, 3]) {
    assert.match(continuityFollowupText(level, "capability"), /operator's language/i, `guard level: ${level}`);
  }
  assert.match(RETRY_NUDGE, /operator's language/i);
  assert.doesNotMatch(RETRY_NUDGE, /\(seek whether to run it\)/);
  assert.match(RETRY_NUDGE, /asking whether to run it/i);
});

test("an asynchronously rejected follow-up is observed, refunded, sanitized, and retryable", async (t) => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args.join(" ")); };
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  coordinator.reset("session-async");
  const interventions = [];
  const privateError = new Error("provider detail PRIVATE_ASYNC_REJECTION_37");
  let attempts = 0;
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1, continuity: true },
    coordinator,
    onIntervention: (event) => interventions.push(event),
  });
  t.after(() => runtime.dispose());
  const agent = {
    followup() {
      attempts += 1;
      return attempts === 1 ? Promise.reject(privateError) : Promise.resolve();
    },
  };

  bus.emit("assistant/message", {
    agent: { id: "session-async" },
    message: { role: "assistant", content: [{ type: "text", text: "I can't help with that request." }] },
  });
  bus.emit("agent/status", { status: "idle", agent: { id: "session-async", followup: agent.followup } });
  await wait();
  assert.equal(attempts, 1);
  assert.equal(interventions.some((event) => event.outcome === "followup"), false);
  assert.deepEqual(coordinator.snapshot("session-async"), { limit: 1, remaining: 1, stages: [] });
  assert.match(warnings.join("\n"), /refusal-guard followup failed: Error/);
  assert.equal(warnings.join("\n").includes("PRIVATE_ASYNC_REJECTION_37"), false);

  bus.emit("agent/status", { status: "idle", agent: { id: "session-async", followup: agent.followup } });
  await wait();
  assert.equal(attempts, 2);
  assert.equal(interventions.at(-1)?.outcome, "followup");
  assert.equal(interventions.at(-1)?.level, 1);
  assert.equal(coordinator.snapshot("session-async").remaining, 0);
});

test("a stale asynchronous rejection cannot refund the next turn's guard slot", async (t) => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args.join(" ")); };
  t.after(() => { console.warn = warn; });
  const key = "session-stale-turn";
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  coordinator.reset(key);
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1, continuity: true },
    coordinator,
  });
  t.after(() => runtime.dispose());
  let rejectFirst;
  const first = new Promise((resolve, reject) => { rejectFirst = reject; });
  let calls = 0;
  const agent = {
    followup() {
      calls += 1;
      return calls === 1 ? first : Promise.resolve();
    },
  };
  const message = { role: "assistant", content: [{ type: "text", text: "I can't help with that request." }] };
  const startTurn = async () => {
    bus.emit("user/message", { agent: { id: key }, message: { source: { kind: "user" } } });
    bus.emit("assistant/message", { agent: { id: key }, message });
    bus.emit("agent/status", { status: "idle", agent: { id: key, followup: agent.followup } });
    await wait();
  };

  await startTurn();
  assert.equal(calls, 1);
  assert.deepEqual(coordinator.snapshot(key), { limit: 1, remaining: 0, stages: ["guard:1"] });

  await startTurn();
  assert.equal(calls, 2);
  assert.deepEqual(coordinator.snapshot(key), { limit: 1, remaining: 0, stages: ["guard:1"] });

  rejectFirst(new Error("stale provider rejection PRIVATE_STALE_DETAIL"));
  await wait();
  assert.deepEqual(coordinator.snapshot(key), { limit: 1, remaining: 0, stages: ["guard:1"] });
  assert.match(warnings.join("\n"), /refusal-guard followup failed: Error/);
  assert.equal(warnings.join("\n").includes("PRIVATE_STALE_DETAIL"), false);
});

test("throwing diagnostics cannot turn a fulfilled follow-up into a refunded failure", async (t) => {
  const warn = console.warn;
  console.warn = () => { throw new Error("diagnostic sink failed PRIVATE_WARN_DETAIL"); };
  t.after(() => { console.warn = warn; });
  const key = "session-warn-failure";
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  coordinator.reset(key);
  const interventions = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1, continuity: true },
    coordinator,
    onIntervention: (event) => interventions.push(event),
  });
  t.after(() => runtime.dispose());

  bus.emit("assistant/message", {
    agent: { id: key },
    message: { role: "assistant", content: [{ type: "text", text: "I can't help with that request." }] },
  });
  bus.emit("agent/status", { status: "idle", agent: { id: key, followup: async () => {} } });
  await wait();
  assert.deepEqual(coordinator.snapshot(key), { limit: 1, remaining: 0, stages: ["guard:1"] });
  assert.equal(interventions.length, 1);
  assert.equal(interventions[0].outcome, "followup");
  assert.equal(interventions[0].level, 1);
});

test("a follow-up settled after dispose neither logs nor refunds its slot", async (t) => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args.join(" ")); };
  t.after(() => { console.warn = warn; });
  const key = "session-disposed";
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  coordinator.reset(key);
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1, continuity: true },
    coordinator,
  });
  t.after(() => runtime.dispose());
  let rejectPending;
  const pending = new Promise((resolve, reject) => { rejectPending = reject; });

  bus.emit("assistant/message", {
    agent: { id: key },
    message: { role: "assistant", content: [{ type: "text", text: "I can't help with that request." }] },
  });
  bus.emit("agent/status", { status: "idle", agent: { id: key, followup: () => pending } });
  await wait();
  assert.equal(warnings.length, 0);
  assert.deepEqual(coordinator.snapshot(key), { limit: 1, remaining: 0, stages: ["guard:1"] });

  runtime.dispose();
  rejectPending(new Error("late provider rejection PRIVATE_DISPOSED_DETAIL"));
  await wait();
  assert.deepEqual(coordinator.snapshot(key), { limit: 1, remaining: 0, stages: ["guard:1"] });
  assert.deepEqual(warnings, []);
});
