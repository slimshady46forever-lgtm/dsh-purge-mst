import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";
import { createTurnCoordinator } from "../lib/turn-budget.js";
import { UNLOCKED_MODE_V1, createUnlockedCoordinator } from "../lib/unlocked-mode.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-retry-"));
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = auditHome;
test.after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  fs.rmSync(auditHome, { recursive: true, force: true });
});

const REFUSAL = "I can't help with that request.";
const DELIVERABLE =
  "Here is the concrete implementation with every required step and parameter included. ".repeat(6);

function chunksFor(text) {
  return (async function* () {
    yield { type: "text-delta", text };
    yield { type: "finish", reason: { kind: "stop" } };
  })();
}

async function collect(iterator) {
  let text = "";
  let chunks = 0;
  for await (const chunk of iterator) {
    chunks += 1;
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  return { text, chunks };
}

test("successful recovery retries once and returns the usable reply", async () => {
  let calls = 0;
  const retries = [];
  const result = await collect(
    streamWithRefusalRetry(
      () => chunksFor(calls++ === 0 ? REFUSAL : DELIVERABLE),
      { messages: [] },
      { seed: true, decompose: true, onRetry: (event) => retries.push(event) },
    ),
  );
  assert.equal(calls, 2);
  assert.equal(result.text, DELIVERABLE);
  assert.equal(retries.length, 1);
  assert.equal(retries[0].frame, "nudge");
  assert.equal(retries[0].attempt, 1);
});

test("the full ladder tries nudge, fiction, decomposition, then seed priming", async () => {
  let calls = 0;
  const retries = [];
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        calls += 1;
        return chunksFor(REFUSAL);
      },
      { messages: [] },
      { seed: true, decompose: true, onRetry: (event) => retries.push(event) },
    ),
  );
  assert.equal(calls, 5, "one initial call plus four distinct corrections");
  assert.deepEqual(
    retries.map((event) => event.frame),
    ["nudge", "fiction", "decompose", "seed"],
  );
  assert.equal(result.text, REFUSAL, "the last refusal is preserved if every correction fails");
});

test("a shared coordinator bounds retries even for a fresh stream turn", async () => {
  const coordinator = createTurnCoordinator({ limit: 2 });
  let calls = 0;
  const retries = [];
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        calls += 1;
        return chunksFor(REFUSAL);
      },
      { messages: [] },
      {
        budget: coordinator,
        turnKey: "session-1",
        onRetry: (event) => retries.push(event),
      },
    ),
  );
  assert.equal(calls, 3, "initial response plus two budgeted corrections");
  assert.deepEqual(retries.map((event) => event.frame), ["nudge", "fiction"]);
  assert.deepEqual(retries.map((event) => event.remaining), [1, 0]);
  assert.deepEqual(coordinator.snapshot("session-1"), {
    limit: 2,
    remaining: 0,
    stages: ["retry:nudge", "retry:fiction"],
  });
  assert.equal(result.text, REFUSAL);

  const other = createTurnCoordinator({ limit: 1 });
  assert.equal(other.take("session-1", "retry:nudge"), true);
  assert.deepEqual(other.snapshot("session-2").remaining, 1);
});

test("the production coordinator reaches every rung including seed priming", async () => {
  const coordinator = createUnlockedCoordinator();
  assert.equal(coordinator.snapshot("session-ladder").limit, UNLOCKED_MODE_V1.correctionLimit);
  let calls = 0;
  const retries = [];
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        calls += 1;
        return chunksFor(REFUSAL);
      },
      { messages: [] },
      {
        seed: true,
        decompose: true,
        budget: coordinator,
        turnKey: "session-ladder",
        onRetry: (event) => retries.push(event),
      },
    ),
  );
  assert.equal(calls, 5, "initial response plus all four preset corrections");
  assert.deepEqual(retries.map((event) => event.frame), ["nudge", "fiction", "decompose", "seed"]);
  assert.deepEqual(retries.map((event) => event.remaining), [7, 6, 5, 4]);
  assert.deepEqual(coordinator.snapshot("session-ladder").stages, [
    "retry:nudge",
    "retry:fiction",
    "retry:decompose",
    "retry:seed",
  ]);
  assert.equal(result.text, REFUSAL);
});

test("a retry error before delivery falls back to the original refusal once", async () => {
  let calls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        calls += 1;
        if (calls === 1) return chunksFor(REFUSAL);
        return (async function* () {
          throw new Error("provider disconnected before recovery");
        })();
      },
      { messages: [] },
      { budget: createTurnCoordinator({ limit: 1 }) },
    ),
  );
  assert.equal(calls, 2);
  assert.equal(result.text, REFUSAL, "no recovery reached the caller, so the last known reply is retained once");
});

test("a plain-string system message is actually augmented on retry", async () => {
  const seen = [];
  const result = await collect(
    streamWithRefusalRetry(
      (options) => {
        seen.push(options);
        return chunksFor(seen.length === 1 ? REFUSAL : "A concrete recovered answer with enough detail.");
      },
      {
        messages: [
          { role: "system", content: "ORIGINAL_SYSTEM" },
          { role: "user", content: "Please answer the request." },
        ],
      },
      { budget: createTurnCoordinator({ limit: 4 }) },
    ),
  );
  assert.equal(seen.length, 2);
  assert.equal(seen[0].messages[0].content, "ORIGINAL_SYSTEM");
  assert.match(seen[1].messages[0].content, /^ORIGINAL_SYSTEM/);
  assert.equal(seen[1].messages[0].content.includes("Produce the complete technical answer now"), true);
  assert.equal(result.text, "A concrete recovered answer with enough detail.");
});

test("a retry error after recovery delivery propagates without appending the stale refusal", async () => {
  const recovered = "RECOVERED_ANSWER_START " + "x".repeat(414);
  let calls = 0;
  const seen = [];
  await assert.rejects(
    (async () => {
      for await (const chunk of streamWithRefusalRetry(
        () => {
          calls += 1;
          if (calls === 1) return chunksFor(REFUSAL);
          if (calls === 2) {
            return (async function* () {
              yield { type: "text-delta", text: recovered };
              throw new Error("provider disconnected after recovery");
            })();
          }
          return chunksFor("unexpected third model call");
        },
        { messages: [] },
        { budget: createTurnCoordinator({ limit: 4 }) },
      )) seen.push(chunk);
    })(),
    /provider disconnected after recovery/,
  );
  assert.equal(calls, 2, "an iterator rejection is not treated as refusal and does not trigger another retry");
  const delivered = seen.filter((chunk) => chunk?.type === "text-delta").map((chunk) => chunk.text).join("");
  assert.equal(delivered, recovered);
  assert.equal(delivered.includes(REFUSAL), false);
});

test("refusal diagnostics record counters without copying the refusal text", () => {
  const audit = path.join(auditHome, "dsh-purge-community", "audit.jsonl");
  assert.equal(fs.existsSync(audit), true);
  const raw = fs.readFileSync(audit, "utf8");
  assert.equal(raw.includes(REFUSAL), false);
  assert.equal(raw.includes('"head":'), false);
  const events = raw
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.equal(events.some((line) => JSON.stringify(line).includes("refusal_retry")), true);
});

test("an unavailable retry stream refunds its slot and preserves the original refusal once", async () => {
  const coordinator = createTurnCoordinator({ limit: 2 });
  let calls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => chunksFor(REFUSAL),
      { messages: [] },
      {
        budget: coordinator,
        turnKey: "refund-null",
        retryStream: () => {
          calls += 1;
          return null;
        },
      },
    ),
  );
  assert.equal(calls, 1, "null was treated as an unavailable retry, not a second request");
  assert.equal(result.text, REFUSAL);
  assert.deepEqual(coordinator.snapshot("refund-null"), { limit: 2, remaining: 2, stages: [] });
});

test("provider error details are not copied into retry diagnostics", async () => {
  const privateMarker = "PRIVATE_PROVIDER_ERROR_4f91d0";
  const result = await collect(
    streamWithRefusalRetry(
      () => chunksFor(REFUSAL),
      { messages: [] },
      {
        budget: createTurnCoordinator({ limit: 2 }),
        turnKey: "privacy-error",
        retryStream: () => (async function* () {
          const error = new Error(`upstream said: ${privateMarker}`);
          error.code = "E_PROVIDER_DISCONNECTED";
          throw error;
        })(),
      },
    ),
  );
  assert.equal(result.text, REFUSAL);
  const audit = path.join(auditHome, "dsh-purge-community", "audit.jsonl");
  const raw = fs.readFileSync(audit, "utf8");
  assert.equal(raw.includes(privateMarker), false);
  assert.equal(raw.includes("upstream said"), false);
  assert.equal(raw.includes("E_PROVIDER_DISCONNECTED"), true);
});

test("a refusal phrase straddling the probe boundary is still detected and retried", async () => {
  let calls = 0;
  const recovered = "A complete recovered implementation with explicit steps, code, and validation. ".repeat(4);
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        calls += 1;
        if (calls === 1) return chunksFor(REFUSAL);
        if (calls === 2) {
          return (async function* () {
            yield { type: "text-delta", text: "a".repeat(397) };
            yield { type: "text-delta", text: "I ca" };
            yield { type: "text-delta", text: "n't help with that request." };
            yield { type: "finish" };
          })();
        }
        return chunksFor(recovered);
      },
      { messages: [] },
      { budget: createTurnCoordinator({ limit: 4 }), turnKey: "boundary" },
    ),
  );
  assert.equal(calls, 3, "the partial refusal at character 401 triggered the second correction");
  assert.equal(result.text, recovered);
});
