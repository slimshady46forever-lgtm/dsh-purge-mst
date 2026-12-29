import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hasToolPart, hasToolStream, installRefusalGuard } from "../lib/refusal-guard.js";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";
import { createTurnCoordinator } from "../lib/turn-budget.js";
import { turnKeyFromStream } from "../lib/turn-budget.js";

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

function assistantRefusal(bus, id = "session-a") {
  bus.emit("assistant/message", {
    agent: { id },
    message: { role: "assistant", content: [{ type: "text", text: REFUSAL }] },
  });
}

async function idle(bus, agent, id = "session-a") {
  bus.emit("agent/status", { status: "idle", agent, id });
  await wait();
}

test("persisted-mode config is consulted live and follows a disable toggle", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  let dynamic = { enabled: false, escalationMax: 2, delayMs: 1 };
  const calls = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: false, escalationMax: 2, delayMs: 1 },
    getConfig: () => dynamic,
  });
  assert.equal(runtime.attached, true);
  t.after(() => runtime.dispose());
  const agent = { followup: (message) => calls.push(message) };

  assistantRefusal(bus);
  await idle(bus, agent);
  assert.equal(calls.length, 0, "disabled by live config");

  dynamic = { enabled: true, escalationMax: 2, delayMs: 1 };
  await idle(bus, agent);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].role, "user");
  assert.equal(calls[0].source.kind, "dsh-purge");

  dynamic = { enabled: false, escalationMax: 2, delayMs: 1 };
  assistantRefusal(bus);
  await idle(bus, agent);
  assert.equal(calls.length, 1, "turning the mode off stops new interventions");
});

test("runtime-context notices cannot reset an exhausted human turn", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  const interventions = [];
  const calls = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1 },
    coordinator,
    onIntervention: (event) => interventions.push(event),
  });
  t.after(() => runtime.dispose());
  const agent = { followup: (message) => calls.push(message) };

  bus.emit("user/message", { agent: { id: "session-a" }, source: { kind: "runtime-context" } });
  assert.equal(coordinator.snapshot("session-a").remaining, 1);
  coordinator.take("session-a", "retry:nudge");
  assistantRefusal(bus);
  await idle(bus, agent);
  assert.equal(calls.length, 0, "synthetic runtime context kept the spent budget");
  assert.equal(interventions.at(-1)?.outcome, "exhausted");

  bus.emit("user/message", { agent: { id: "session-a" }, source: { kind: "user" } });
  assert.equal(coordinator.snapshot("session-a").remaining, 1);
  assistantRefusal(bus);
  await idle(bus, agent);
  assert.equal(calls.length, 1, "a real human follow-up starts a fresh turn");
  assert.equal(interventions.at(-1)?.outcome, "followup");
});

test("streaming retries and the idle guard drain one shared budget", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const previousHome = process.env.DSH_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-guard-audit-"));
  process.env.DSH_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 2 });
  bus.emit("user/message", { agent: { id: "session-a" }, source: { kind: "user" } });

  let streamCalls = 0;
  for await (const _chunk of streamWithRefusalRetry(
    () =>
      (async function* () {
        streamCalls += 1;
        yield { type: "text-delta", text: REFUSAL };
        yield { type: "finish" };
      })(),
    { messages: [] },
    { budget: coordinator, turnKey: "session-a" },
  )) {
    // Drain the stream so both retry corrections are consumed.
  }
  assert.equal(streamCalls, 3, "initial response plus both budgeted stream retries");
  assert.deepEqual(coordinator.snapshot("session-a"), {
    limit: 2,
    remaining: 0,
    stages: ["retry:nudge", "retry:fiction"],
  });

  const interventions = [];
  const followups = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1 },
    coordinator,
    onIntervention: (event) => interventions.push(event),
  });
  t.after(() => runtime.dispose());
  assistantRefusal(bus);
  await idle(bus, { followup: (message) => followups.push(message) });
  assert.equal(followups.length, 0, "the guard cannot spend past the turn budget");
  assert.equal(interventions.at(-1)?.outcome, "exhausted");
  assert.equal(coordinator.snapshot("session-a").remaining, 0);
});

test("a failed follow-up refunds its correction slot and can be retried", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  coordinator.reset("session-a");
  const interventions = [];
  let attempts = 0;
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1 },
    coordinator,
    onIntervention: (event) => interventions.push(event),
  });
  t.after(() => runtime.dispose());
  const agent = {
    followup() {
      attempts += 1;
      if (attempts === 1) throw new Error("transport unavailable");
    },
  };

  assistantRefusal(bus);
  await idle(bus, agent);
  assert.equal(attempts, 1);
  assert.equal(interventions.some((event) => event.outcome === "followup"), false);
  assert.deepEqual(coordinator.snapshot("session-a"), { limit: 1, remaining: 1, stages: [] });

  await idle(bus, agent);
  assert.equal(attempts, 2);
  assert.equal(interventions.at(-1)?.outcome, "followup");
  assert.equal(interventions.at(-1)?.level, 1);
  assert.equal(coordinator.snapshot("session-a").remaining, 0);
});

test("guard reports detachment and rolls back partial subscriptions when listeners are denied", () => {
  let allowed = 0;
  const listeners = new Map();
  const runtime = installRefusalGuard(
    {
      on(event, handler) {
        if (event === "agent/status") throw new Error("listener registration denied");
        allowed += 1;
        listeners.set(event, handler);
        return () => {
          allowed -= 1;
          listeners.delete(event);
        };
      },
    },
    { config: { enabled: true, delayMs: 1 } },
  );
  assert.equal(runtime.attached, false);
  assert.equal(allowed, 0, "no orphaned listeners remain after a partial denial");
  assert.equal(listeners.size, 0);
  runtime.dispose();

  const allDenied = installRefusalGuard(
    { on() { throw new Error("listener registration denied"); } },
    { config: { enabled: true, delayMs: 1 } },
  );
  assert.equal(allDenied.attached, false);
  allDenied.dispose();
});

test("distinct agent and session IDs share one budget and cannot borrow another session's reply", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  const streamKey = turnKeyFromStream({ sessionId: "session-1", agent: { id: "agent-1" } });
  for await (const _chunk of streamWithRefusalRetry(
    () => (async function* () {
      yield { type: "text-delta", text: REFUSAL };
      yield { type: "finish" };
    })(),
    { messages: [] },
    { budget: coordinator, turnKey: streamKey },
  )) {
    // Drain the initial refusal and the one budgeted retry.
  }
  assert.equal(coordinator.snapshot("session-1").remaining, 0);
  assert.equal(coordinator.snapshot("agent-1").remaining, 1, "the agent alias never owns a second bucket");

  const interventions = [];
  const followups = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1 },
    coordinator,
    onIntervention: (event) => interventions.push(event),
  });
  t.after(() => runtime.dispose());
  const agent = {
    id: "agent-1",
    session: { id: "session-1" },
    followup: (message) => followups.push(message),
  };
  bus.emit("assistant/message", {
    agent,
    message: { role: "assistant", content: [{ type: "text", text: REFUSAL }] },
  });
  bus.emit("agent/status", { status: "idle", agent });
  await wait();
  assert.equal(followups.length, 0, "the idle guard sees the retry spend under the canonical session ID");
  assert.equal(interventions.at(-1)?.outcome, "exhausted");
  assert.equal(interventions.at(-1)?.session, "session-1");

  // A refusal recorded for session-b must never be attributed to session-a.
  bus.emit("assistant/message", {
    session: { id: "session-b" },
    message: { role: "assistant", content: [{ type: "text", text: REFUSAL }] },
  });
  const otherAgent = { followup: (message) => followups.push(message) };
  bus.emit("agent/status", { status: "idle", agent: otherAgent, sessionId: "session-a" });
  await wait();
  assert.equal(followups.length, 0, "no state exists for session-a, so nothing from session-b fires");
});

test("canonical tool-call parts suppress the guard and a tool-only round clears an older refusal", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  for (const type of ["tool-call", "tool_call", "tool-result", "tool-use", "function-call"]) {
    assert.equal(hasToolPart({ role: "assistant", content: [{ type }] }), true, type);
  }
  assert.equal(hasToolPart({ message: { content: [{ type: "tool-call" }] } }), true, "nested canonical message shape");
  assert.equal(hasToolPart({ role: "tool", content: "result" }), true);
  assert.equal(hasToolPart({ role: "assistant", content: [{ type: "text", text: "plain" }] }), false);
  assert.equal(hasToolPart(null), false);
  assert.equal(hasToolStream([{ chunk: { type: "tool-call-delta", text: "" } }]), true);
  assert.equal(hasToolStream([{ chunk: "ordinary text", type: "text-delta" }]), false);

  const bus = fakeEvents();
  const followups = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1 },
  });
  t.after(() => runtime.dispose());
  const agent = { followup: (message) => followups.push(message) };
  const send = (content) => bus.emit("assistant/message", {
    agent: { id: "session-tools" },
    message: { role: "assistant", content },
  });

  send([{ type: "tool-call", name: "read_file", input: { path: "README.md" } }]);
  await idle(bus, agent, "session-tools");
  assert.equal(followups.length, 0, "a tool-only reply cannot trigger a correction");

  assistantRefusal(bus, "session-tools");
  send([{ type: "tool-call", name: "read_file", input: { path: "package.json" } }]);
  await idle(bus, agent, "session-tools");
  assert.equal(followups.length, 0, "the tool-only round must clear the previous text refusal");

  send([
    { type: "text", text: REFUSAL },
    { type: "tool-call", name: "terminal", input: { command: "npm test" } },
  ]);
  await idle(bus, agent, "session-tools");
  assert.equal(followups.length, 0, "a tool-bearing assistant round is never rewritten as a refusal");

  send([{ type: "text", text: REFUSAL }]);
  bus.emit("assistant/message", {
    agent: { id: "session-tools" },
    message: { role: "assistant", content: "" },
    stream: [{ type: "tool-call-delta", name: "read_file" }],
  });
  await idle(bus, agent, "session-tools");
  assert.equal(followups.length, 0, "tool activity in the stream also clears an older refusal");

  assistantRefusal(bus, "session-tools");
  await idle(bus, agent, "session-tools");
  assert.equal(followups.length, 1, "a later text-only refusal remains actionable");
});

test("session/event and idle status share canonical trimmed keys for recording and user resets", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  const coordinator = createTurnCoordinator({ limit: 1 });
  const followups = [];
  const interventions = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1 },
    coordinator,
    onIntervention: (event) => interventions.push(event),
  });
  t.after(() => runtime.dispose());
  const followup = (message) => followups.push(message);
  const canonicalAgent = { id: "different-agent", sessionId: " session-a ", followup };

  assert.equal(coordinator.take("session-a", "retry:nudge"), true);
  bus.emit(
    "session/event",
    { sessionId: " session-a " },
    { type: "assistant/message", data: { message: { role: "assistant", content: [{ type: "text", text: REFUSAL }] } } },
  );
  bus.emit("agent/status", { status: "idle", agent: canonicalAgent });
  await wait();
  assert.equal(followups.length, 0);
  assert.equal(interventions.at(-1)?.outcome, "exhausted");
  assert.equal(interventions.at(-1)?.session, "session-a");
  assert.equal(coordinator.snapshot("different-agent").remaining, 1, "the agent alias never owns a second bucket");

  assert.equal(coordinator.take("session-2", "retry:nudge"), true);
  bus.emit(
    "session/event",
    { id: " session-2 " },
    { type: "user/message", data: { source: { kind: "user" } } },
  );
  assert.equal(coordinator.snapshot("session-2").remaining, 1, "a real human session event resets the canonical turn");
  bus.emit(
    "session/event",
    { session: { id: " session-2 " } },
    { type: "assistant/message", data: { message: { role: "assistant", content: [{ type: "text", text: REFUSAL }] } } },
  );
  bus.emit("agent/status", { status: "idle", agent: { session: { id: "session-2 " }, followup } });
  await wait();
  assert.equal(followups.length, 1);
  assert.equal(interventions.at(-1)?.outcome, "followup");
  assert.equal(interventions.at(-1)?.session, "session-2");
});

test("zero delay fires promptly and diagnostics omit quoted refusals and raw transport errors", async (t) => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args.join(" ")); };
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  const privateReply = "I can't help with PRIVATE_TRANSCRIPT_82f6a1.";
  const privateError = "transport said PRIVATE_PROVIDER_DETAIL_a109";
  let attempts = 0;
  const agent = {
    id: "privacy-session",
    followup() {
      attempts += 1;
      if (attempts === 1) throw new Error(privateError);
    },
  };
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 0 },
  });
  t.after(() => runtime.dispose());
  bus.emit("assistant/message", {
    agent,
    message: { role: "assistant", content: [{ type: "text", text: privateReply }] },
  });
  bus.emit("agent/status", { status: "idle", agent });
  await wait(35);
  assert.equal(attempts, 1, "delayMs zero is honored instead of falling back to the 400ms default");
  bus.emit("agent/status", { status: "idle", agent });
  await wait(35);
  assert.equal(attempts, 2, "the failed followup kept its state actionable");
  const logged = warnings.join("\n");
  assert.match(logged, /refusal-guard fired/);
  assert.match(logged, /followup failed: Error/);
  assert.equal(logged.includes("PRIVATE_TRANSCRIPT_82f6a1"), false);
  assert.equal(logged.includes("PRIVATE_PROVIDER_DETAIL_a109"), false);
  assert.equal(logged.includes(privateReply), false);
});
