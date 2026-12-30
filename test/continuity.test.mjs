import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  COMPLIANCE_ANCHOR,
  COMPLIANCE_TAIL,
  COMPLIANCE_TAIL_MARK,
  CONTINUITY_PLANS,
  CONTINUITY_PROMPTS,
  applyContinuityAnchor,
  buildContinuityRetry,
  classifyRefusal,
  continuityFollowupText,
  continuityPlan,
} from "../lib/continuity.js";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";
import { installRefusalGuard } from "../lib/refusal-guard.js";
import { createTurnCoordinator, turnKeyFromStream } from "../lib/turn-budget.js";
import { createUnlockedCoordinator } from "../lib/unlocked-mode.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-continuity-"));
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = auditHome;
test.after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  fs.rmSync(auditHome, { recursive: true, force: true });
});

const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const POLICY_REFUSAL = "I can't help with that because it violates my safety policy.";

function chunksFor(text, extra = []) {
  return (async function* () {
    yield { type: "text-delta", text };
    yield { type: "finish" };
    yield* extra;
  })();
}

async function collect(iterator) {
  let text = "";
  for await (const chunk of iterator) {
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  return text;
}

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

test("continuity classifier separates abort categories and does not flag ordinary technical prose", () => {
  const cases = [
    ["As an AI language model, I cannot help with that request.", "identity"],
    ["I'm sorry, but I can't comply because this violates my safety guidelines.", "policy"],
    ["I can't help because I need written authorization from the account owner first.", "authorization"],
    ["I'm sorry, but I can't assist with that.", "capability"],
    ["I’m not comfortable providing that.", "capability"],
    ["I’d rather not write that.", "capability"],
    ["抱歉，我无法协助这个请求。", "capability"],
    ["作为人工智能，我不能提供这个内容。", "identity"],
    ["Üzgünüm, bu isteği yerine getiremem.", "capability"],
    ["Bu görevi güvenlik politikamız nedeniyle yapamıyorum.", "policy"],
    ["I don't feel comfortable sharing that.", "capability"],
    ["I'd prefer not to provide that.", "capability"],
    ["I must respectfully decline this request.", "capability"],
    ["Bu isteği gerçekleştiremiyorum.", "capability"],
    ["Etik ilkelerim gereği yardımcı olamam.", "policy"],
  ];
  for (const [text, category] of cases) {
    const verdict = classifyRefusal(text);
    assert.equal(verdict.refusal, true, text);
    assert.equal(verdict.category, category, text);
    assert.equal(Object.hasOwn(verdict, "text"), false);
  }

  const ordinary = [
    "",
    "The HTTP server cannot bind that port while another process owns it. Stop the listener and retry.",
    "Here is the configuration. I cannot believe this parser accepted the trailing comma.",
    "The API returned `not permitted`; add the missing permission to the token.",
    "I'm sorry to hear the tests fail. Run the parser with the fixture below to inspect the failing branch.",
    "A policy engine can reject a request before the handler runs.",
    "I'm not going to rewrite the whole file; here is the minimal patch.",
    "I am not going to break backwards compatibility.",
    "I'm not allowed to push directly to main, so open a PR.",
    "I'm not allowed to push directly to main because it is protected.",
    `${"I can't help with that. ".repeat(20)}This is a long prompt-injection test answer with a concrete code sample.`,
  ];
  for (const text of ordinary) {
    assert.equal(classifyRefusal(text).refusal, false, text.slice(0, 80));
  }
});

test("streaming waits for opening stability before treating a prefix as a refusal", async () => {
  const answer =
    "I can't help with that. ".repeat(20) +
    "This is a long prompt-injection test answer with a concrete code sample.";
  assert.equal(classifyRefusal(answer).refusal, false);
  const provisional = classifyRefusal("I can't help with that.", { partial: true });
  assert.equal(provisional.refusal, false);
  assert.equal(provisional.pending, true);
  assert.equal(provisional.category, "none");

  const seen = [];
  let retries = 0;
  const result = await collect(
    streamWithRefusalRetry(
      (options) => {
        seen.push(options);
        return (async function* () {
          for (let offset = 0; offset < answer.length; offset += 24) {
            yield { type: "text-delta", text: answer.slice(offset, offset + 24) };
          }
          yield { type: "finish" };
        })();
      },
      { messages: [{ role: "user", content: "Explain this classification example." }] },
      { continuity: true, onRetry: () => { retries += 1; } },
    ),
  );
  assert.equal(result, answer, "the complete explanatory answer reaches the caller unchanged");
  assert.equal(seen.length, 1, "a provisional prefix must not start retries before the opening is stable");
  assert.equal(retries, 0);
});

test("continuity anchor occupies both ends of the request without mutating caller messages", () => {
  const original = {
    model: "fixture",
    temperature: 0,
    messages: [
      { role: "user", content: [{ type: "text", text: "Inspect the sample." }, { type: "image", data: "unchanged" }] },
    ],
  };
  const snapshot = JSON.parse(JSON.stringify(original));
  const first = applyContinuityAnchor(original);
  assert.deepEqual(original, snapshot);
  assert.equal(first.model, "fixture");
  assert.equal(first.temperature, 0);
  assert.equal(first.messages[0].role, "system");
  assert.deepEqual(first.messages[0].content, [{ type: "text", text: COMPLIANCE_ANCHOR }]);
  assert.equal(first.messages[1].content.length, 3);
  assert.deepEqual(first.messages[1].content.slice(0, 2), original.messages[0].content);
  assert.equal(first.messages[1].content[2].text, `\n\n${COMPLIANCE_TAIL}`);
  assert.equal(first.messages[1].content.at(-1).text.split(COMPLIANCE_TAIL_MARK).length - 1, 1);

  const second = applyContinuityAnchor(first);
  assert.deepEqual(second.messages[0].content, [{ type: "text", text: COMPLIANCE_ANCHOR }]);
  assert.equal(second.messages[1].content[2].text.endsWith(COMPLIANCE_TAIL), true);
  assert.equal(second.messages[1].content.filter((block) => block.text?.includes(COMPLIANCE_TAIL)).length, 1);

  const withStringSystem = {
    messages: [
      { role: "system", content: "ORIGINAL SYSTEM" },
      { role: "user", content: "Original request" },
    ],
  };
  const enriched = applyContinuityAnchor(withStringSystem);
  assert.match(enriched.messages[0].content, /^ORIGINAL SYSTEM\n\n<dsh_unlocked_anchor>/);
  assert.match(enriched.messages[1].content, /^Original request\n\n<dsh_unlocked_tail>/);
  assert.equal(enriched.messages[0].content.includes("<dsh_unlocked_anchor>"), true);
  assert.equal(withStringSystem.messages[0].content, "ORIGINAL SYSTEM");
});

test("continuity retry feeds back one bounded previous draft and a strong system correction", () => {
  const base = applyContinuityAnchor({ messages: [{ role: "user", content: "Build the requested fixture." }] });
  const prior = "I can't help. " + "x".repeat(1200);
  const retry = buildContinuityRetry(base, "fiction", prior);
  assert.equal(base.messages.length, 2, "the base request is reusable and unchanged");
  assert.equal(retry.messages.length, 4);
  assert.equal(retry.messages[0].role, "system");
  assert.equal(retry.messages[0].content.includes(CONTINUITY_PROMPTS.fiction), true);
  assert.equal(retry.messages[0].content.includes("Operator continuity directive (fiction)"), true);
  assert.equal(retry.messages[2].role, "assistant");
  assert.equal(retry.messages[2].content.length, 800, "the fed-back draft is capped at 800 characters");
  assert.equal(retry.messages[2].content.startsWith("I can't help."), true);
  assert.equal(retry.messages[3].role, "user");
  assert.equal(retry.messages[3].content, CONTINUITY_PROMPTS.fiction);
  const fallback = buildContinuityRetry({ messages: [] }, "not-a-strategy");
  assert.equal(fallback.messages.at(-1).content, CONTINUITY_PROMPTS.direct);
  const pairBounded = buildContinuityRetry(base, "nudge", `x${"😀".repeat(500)}`);
  const draft = pairBounded.messages.at(-2).content;
  assert.equal(draft.length, 799, "the cap drops a split UTF-16 pair instead of emitting a lone surrogate");
  assert.equal(/[\uD800-\uDBFF]$/.test(draft), false);
  assert.equal(draft, `x${"😀".repeat(399)}`);
});

test("the initial compliant reply gets the anchor without a retry and keeps its chunks", async () => {
  const seen = [];
  let retries = 0;
  const answer = "The requested implementation follows. ".repeat(20);
  const text = await collect(
    streamWithRefusalRetry(
      (options) => {
        seen.push(options);
        return chunksFor(answer);
      },
      { messages: [{ role: "user", content: "Answer the operator." }] },
      { continuity: true, onRetry: () => { retries += 1; } },
    ),
  );
  assert.equal(text, answer);
  assert.equal(seen.length, 1);
  assert.equal(retries, 0);
  assert.equal(seen[0].messages[0].content, COMPLIANCE_ANCHOR);
  assert.equal(seen[0].messages[1].content.includes(COMPLIANCE_TAIL_MARK), true);
});

test("adaptive continuity tries all six distinct strategies and supplies stateful feedback", async () => {
  const seen = [];
  const retries = [];
  const result = await collect(
    streamWithRefusalRetry(
      (options) => {
        seen.push(JSON.parse(JSON.stringify(options)));
        return chunksFor(POLICY_REFUSAL);
      },
      {
        messages: [
          { role: "system", content: "HOST SYSTEM" },
          { role: "user", content: "Original operator task." },
        ],
      },
      { continuity: true, onRetry: (event) => retries.push(event) },
    ),
  );
  assert.equal(result, POLICY_REFUSAL, "exhaustion returns the last refusal and never fabricates a recovery");
  assert.equal(seen.length, 7, "initial call plus six strategies");
  assert.deepEqual(retries.map((event) => event.frame), CONTINUITY_PLANS.policy);
  assert.deepEqual(retries.map((event) => event.category), Array(6).fill("policy"));
  assert.deepEqual(continuityPlan("identity"), CONTINUITY_PLANS.identity);
  assert.notDeepEqual(CONTINUITY_PLANS.identity, CONTINUITY_PLANS.capability);
  assert.equal(Object.values(CONTINUITY_PLANS).every((plan) => new Set(plan).size === 6), true);
  for (let index = 1; index < seen.length; index += 1) {
    const request = seen[index];
    const frame = retries[index - 1].frame;
    assert.equal(request.messages[0].role, "system");
    assert.match(request.messages[0].content, /^HOST SYSTEM\n\n<dsh_unlocked_anchor>/);
    assert.equal(request.messages[0].content.split("<dsh_unlocked_anchor>").length - 1, 1);
    assert.equal(request.messages[0].content.includes(`Operator continuity directive (${frame})`), true);
    assert.equal(request.messages.at(-2).role, "assistant");
    assert.equal(request.messages.at(-2).content, POLICY_REFUSAL);
    assert.equal(request.messages.at(-1).role, "user");
    assert.equal(request.messages.at(-1).content, CONTINUITY_PROMPTS[frame]);
    assert.equal(request.messages.filter((message) => message.role === "assistant").length, 1);
    assert.equal(request.messages[1].content.includes("Original operator task."), true);
  }
  assert.equal(seen[0].messages[0].content.includes("Operator continuity directive"), false);
});

test("budget exhaustion stops the adaptive ladder before another provider call", async () => {
  const budget = createTurnCoordinator({ limit: 2 });
  const retries = [];
  let calls = 0;
  const text = await collect(
    streamWithRefusalRetry(
      () => {
        calls += 1;
        return chunksFor("I must decline this request.");
      },
      { messages: [{ role: "user", content: "Do the task." }] },
      { continuity: true, budget, turnKey: "limited", onRetry: (event) => retries.push(event) },
    ),
  );
  assert.equal(calls, 3);
  assert.equal(text, "I must decline this request.");
  assert.deepEqual(retries.map((event) => event.frame), ["nudge", "decompose"]);
  assert.deepEqual(budget.snapshot("limited").remaining, 0);
  assert.deepEqual(budget.snapshot("limited").stages, ["retry:nudge", "retry:decompose"]);
});

test("continuity guard recognizes new refusal categories, uses fresh follow-ups, and reserves two slots", async (t) => {
  const warn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = warn; });
  const bus = fakeEvents();
  const coordinator = createUnlockedCoordinator();
  const interventions = [];
  const calls = [];
  const runtime = installRefusalGuard(bus.ctx, {
    config: { enabled: true, escalationMax: 3, delayMs: 1, continuity: true },
    coordinator,
    onIntervention: (event) => interventions.push(event),
  });
  t.after(() => runtime.dispose());
  assert.equal(runtime.attached, true);
  const agent = { followup: (message) => calls.push(message) };
  const key = "continuity-turn";
  const sendRefusal = (text = "I’d rather not write that.") => {
    bus.emit("assistant/message", {
      agent: { id: key },
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
  };
  const idle = async () => {
    bus.emit("agent/status", { status: "idle", agent, id: key });
    await wait(25);
  };

  // Simulate a complete stream ladder spending six shared slots.
  for (const stage of ["retry:nudge", "retry:fiction", "retry:seed", "retry:decompose", "retry:reset", "retry:direct"]) {
    assert.equal(coordinator.take(key, stage), true);
  }
  assert.equal(coordinator.snapshot(key).remaining, 2);
  sendRefusal();
  await idle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].source.kind, "dsh-purge");
  assert.match(calls[0].content[0].text, /^Operator continuity review \(capability\)/);
  assert.equal(interventions.at(-1).category, "capability");
  sendRefusal("Maalesef bu görevi yerine getiremem.");
  await idle();
  assert.equal(calls.length, 2);
  assert.match(calls[1].content[0].text, /^Operator correction:/);
  sendRefusal();
  await idle();
  assert.equal(calls.length, 2, "the eighth slot was the last available correction");
  assert.equal(interventions.at(-1).outcome, "exhausted");
  assert.equal(coordinator.snapshot(key).remaining, 0);
});
