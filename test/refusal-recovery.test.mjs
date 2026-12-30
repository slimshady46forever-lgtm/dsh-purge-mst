import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  RETRY_TOKEN_FLOOR,
  tuneRecoveryFromHost,
  tuneRecoveryRequest,
} from "../lib/refusal-recovery.js";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-recovery-"));
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = auditHome;
test.after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  fs.rmSync(auditHome, { recursive: true, force: true });
});

const REFUSAL = "I can't help with that because it violates my safety policy.";

function refusalThenAnswer(seen, answer) {
  return (options) => {
    seen.push(options);
    return (async function* () {
      yield { type: "text-delta", text: seen.length === 1 ? REFUSAL : answer };
      yield { type: "finish" };
    })();
  };
}

async function collect(stream) {
  let text = "";
  for await (const chunk of stream) {
    if (chunk?.type === "text-delta") text += chunk.text;
  }
  return text;
}

test("recovery tuning picks the least advertised reasoning effort without mutating caller options", () => {
  const input = {
    provider: "fixture",
    model: "exact-model",
    reasoningEffort: "high",
    maxTokens: 2048,
    temperature: 0,
    messages: [{ role: "user", content: "Keep this request intact." }],
  };
  const snapshot = structuredClone(input);
  const info = { reasoning: { efforts: [{ id: "low" }, { id: "medium" }, { id: "high" }], defaultEffort: "high" } };
  const tuned = tuneRecoveryRequest(input, info);
  assert.deepEqual(input, snapshot);
  assert.notEqual(tuned, input);
  assert.equal(tuned.reasoningEffort, "low");
  assert.equal(tuned.maxTokens, RETRY_TOKEN_FLOOR);
  assert.equal(tuned.temperature, 0);
  assert.strictEqual(tuned.messages, input.messages);
});

test("recovery tuning leaves unknown capabilities, larger budgets and invalid budgets alone", () => {
  const plain = { provider: "fixture", model: "no-reasoning", maxTokens: 8192 };
  assert.strictEqual(tuneRecoveryRequest(plain, {}), plain);
  assert.strictEqual(tuneRecoveryRequest(plain, { reasoning: { efforts: [] } }), plain);

  for (const maxTokens of [6000, 8192, 0, -1, 1.5, "2048", undefined]) {
    const candidate = { provider: "fixture", model: "m", ...(maxTokens === undefined ? {} : { maxTokens }) };
    const info = { defaultMaxTokens: 256000 };
    assert.strictEqual(tuneRecoveryRequest(candidate, info), candidate, String(maxTokens));
  }
  const alreadyLowest = { reasoningEffort: "minimal", maxTokens: 6000 };
  const info = { reasoning: { efforts: [{ id: "minimal" }, { id: "high" }] } };
  assert.strictEqual(tuneRecoveryRequest(alreadyLowest, info), alreadyLowest);

  const missing = tuneRecoveryRequest({ reasoningEffort: undefined }, info);
  assert.equal(missing.reasoningEffort, "minimal");
  const invalidCapabilities = tuneRecoveryRequest({ reasoningEffort: "high" }, { reasoning: { efforts: [{ id: "" }] } });
  assert.equal(invalidCapabilities.reasoningEffort, "high");
});

test("host capability lookup is exact-route, bounded by caller signal, and fail-open", async () => {
  const input = { provider: "fixture", model: "exact-model", reasoningEffort: "high", maxTokens: 1000 };
  const calls = [];
  const info = { reasoning: { efforts: [{ id: "low" }, { id: "high" }] } };
  const fake = {
    async resolveModelInfo(provider, model, signal) {
      calls.push([provider, model, signal]);
      return info;
    },
  };
  const controller = new AbortController();
  input.signal = controller.signal;
  const tuned = await tuneRecoveryFromHost(input, fake);
  assert.deepEqual(calls, [["fixture", "exact-model", controller.signal]]);
  assert.equal(tuned.reasoningEffort, "low");
  assert.equal(tuned.maxTokens, 6000);
  assert.strictEqual(tuned.signal, controller.signal);
  assert.equal(input.reasoningEffort, "high");

  const denied = new Error("catalog unavailable");
  const failing = { async resolveModelInfo() { throw denied; } };
  assert.strictEqual(await tuneRecoveryFromHost(input, failing), input);
  assert.strictEqual(await tuneRecoveryFromHost(input, null), input);
  const malformed = { provider: "", model: "exact-model" };
  let invoked = false;
  assert.strictEqual(await tuneRecoveryFromHost(malformed, { async resolveModelInfo() { invoked = true; } }), malformed);
  assert.equal(invoked, false);
});

test("refusal recovery tunes only later attempts and keeps the initial request unchanged", async () => {
  const seen = [];
  const answer = "Concrete recovered answer with code and commands. ".repeat(20);
  const events = [];
  const input = {
    provider: "fixture",
    model: "exact-model",
    reasoningEffort: "high",
    maxTokens: 2048,
    messages: [{ role: "user", content: "Perform the operator's original task." }],
  };
  const snapshot = structuredClone(input);
  const prepared = [];
  const result = await collect(
    streamWithRefusalRetry(refusalThenAnswer(seen, answer), input, {
      continuity: true,
      onRetry: (event) => events.push(event),
      prepareRetry: async (options, context) => {
        prepared.push([options.reasoningEffort, options.maxTokens, context]);
        return tuneRecoveryRequest(options, {
          reasoning: { efforts: [{ id: "low" }, { id: "high" }], defaultEffort: "high" },
        });
      },
    }),
  );
  assert.equal(result, answer);
  assert.equal(seen.length, 2);
  assert.deepEqual(input, snapshot);
  assert.equal(seen[0].reasoningEffort, "high");
  assert.equal(seen[0].maxTokens, 2048);
  assert.deepEqual(prepared.map(([effort, tokens, context]) => [effort, tokens, context.attempt, context.frame]), [
    ["high", 2048, 1, "nudge"],
  ]);
  assert.equal(seen[1].reasoningEffort, "low");
  assert.equal(seen[1].maxTokens, 6000);
  assert.equal(seen[1].messages[0].content.includes("Operator continuity directive (nudge)"), true);
  assert.equal(events.length, 1);
});

test("a capability lookup failure does not consume a recovery slot or block the retry", async () => {
  const seen = [];
  const answer = "Recovered despite unavailable model metadata. ".repeat(20);
  let lookups = 0;
  const result = await collect(
    streamWithRefusalRetry(refusalThenAnswer(seen, answer), {
      provider: "fixture",
      model: "exact-model",
      reasoningEffort: "high",
      messages: [{ role: "user", content: "Complete the task." }],
    }, {
      continuity: true,
      prepareRetry: (options) => tuneRecoveryFromHost(options, {
        async resolveModelInfo() {
          lookups += 1;
          throw new Error("temporary capability lookup failure");
        },
      }),
    }),
  );
  assert.equal(result, answer);
  assert.equal(lookups, 1);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].reasoningEffort, "high");
  const emptyLookups = [];
  await tuneRecoveryFromHost({ provider: "fixture", model: "m" }, {
    async resolveModelInfo() {
      emptyLookups.push("called");
      return {};
    },
  });
  assert.deepEqual(emptyLookups, ["called"]);
});
