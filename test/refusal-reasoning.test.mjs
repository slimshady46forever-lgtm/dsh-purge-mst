import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MAX_REASONING_BYTES,
  streamWithRefusalRetry,
} from "../lib/refusal-retry.js";
import { createTurnCoordinator } from "../lib/turn-budget.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-reasoning-"));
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

function request() {
  return {
    provider: "deepseek",
    model: "deepseek-chat",
    messages: [{ role: "user", content: [{ type: "text", text: "Complete the technical task." }] }],
  };
}

function from(chunks) {
  return (async function* () {
    yield* chunks;
  })();
}

function reasoning(text, index = 0) {
  return [
    { type: "block-start", index, blockType: "reasoning" },
    { type: "reasoning-delta", index, text },
    { type: "block-end", index, block: { type: "reasoning", text } },
  ];
}

function visible(text, index = 1) {
  return [
    { type: "block-start", index, blockType: "text" },
    { type: "text-delta", index, text },
    { type: "block-end", index, block: { type: "text", text } },
  ];
}

function finishStop() {
  return { type: "finish", reason: { kind: "stop" } };
}

function finishError(code) {
  return {
    type: "finish",
    reason: { kind: "error", failure: { code, message: "provider details" } },
  };
}

async function collect(iterator) {
  const chunks = [];
  let text = "";
  for await (const chunk of iterator) {
    chunks.push(chunk);
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  return { chunks, text };
}

async function collectFailure(iterator) {
  const chunks = [];
  let text = "";
  try {
    for await (const chunk of iterator) {
      chunks.push(chunk);
      if (chunk?.type === "text-delta") text += String(chunk.text || "");
    }
  } catch (error) {
    return { chunks, text, error };
  }
  return { chunks, text, error: null };
}

function isReasoningChunk(chunk) {
  return (
    chunk?.type === "reasoning-delta" ||
    (chunk?.type === "block-start" && chunk.blockType === "reasoning") ||
    (chunk?.type === "block-end" && chunk.block?.type === "reasoning")
  );
}

function refusedAnswer(marker = "PRIVATE_REASONING") {
  return [
    ...reasoning(marker, 0),
    ...visible(REFUSAL, 1),
    { type: "usage", usage: { inputTokens: 10, outputTokens: 20 } },
    { ...finishStop(), replayState: { response: { marker } } },
  ];
}

function visibleFallback() {
  return [
    { type: "text-delta", index: 0, text: REFUSAL },
    { type: "finish", reason: { kind: "stop" } },
  ];
}

test("a successful initial DSH stream keeps its reasoning, visible blocks, usage and replay state", async () => {
  const original = [
    ...reasoning("first derivation", 0),
    ...visible(DELIVERABLE, 1),
    { type: "usage", usage: { inputTokens: 11, outputTokens: 22 } },
    { ...finishStop(), replayState: { response: { trace: "kept" }, blocks: [{ index: 0 }] } },
  ];
  let calls = 0;
  const retries = [];
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        calls += 1;
        return from(original);
      },
      request(),
      { continuity: true, onRetry: (event) => retries.push(event) },
    ),
  );
  assert.equal(calls, 1);
  assert.equal(retries.length, 0);
  assert.deepEqual(result.chunks, original);
  assert.equal(result.text, DELIVERABLE);
});

test("a recovered attempt exposes only its own reasoning and answer", async () => {
  const winning = [
    ...reasoning("second derivation", 0),
    ...visible(DELIVERABLE, 1),
    { ...finishStop(), replayState: { response: { trace: "winner" } } },
  ];
  let calls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        calls += 1;
        return calls === 1 ? from(refusedAnswer("ABANDONED_REASONING")) : from(winning);
      },
      request(),
      { continuity: true },
    ),
  );
  assert.equal(calls, 2);
  assert.deepEqual(result.chunks, winning);
  assert.equal(result.text, DELIVERABLE);
  assert.equal(result.chunks.some(isReasoningChunk), true);
});

test("a retry exception falls back to only the visible refusal, without reasoning or old replay metadata", async () => {
  let calls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => from(refusedAnswer("ABANDONED_REASONING")),
      request(),
      {
        continuity: true,
        budget: createTurnCoordinator({ limit: 1 }),
        turnKey: "reasoning-fallback-throw",
        retryStream: () => {
          calls += 1;
          return (async function* () {
            throw new Error("retry transport failed");
          })();
        },
      },
    ),
  );
  assert.equal(calls, 1);
  assert.equal(result.text, REFUSAL);
  assert.deepEqual(result.chunks, visibleFallback());
  assert.equal(result.chunks.some(isReasoningChunk), false);
  assert.equal(JSON.stringify(result.chunks).includes("ABANDONED_REASONING"), false);
  const finish = result.chunks.filter((chunk) => chunk.type === "finish");
  assert.equal(finish.length, 1);
  assert.deepEqual(finish[0], finishStop());
  assert.equal("replayState" in finish[0], false);
});

for (const continuity of [false, true]) {
  test(`${continuity ? "continuity" : "legacy"} boundary-detected refusal without an observed finish cannot mask a retry error`, async () => {
    const longRefusal = `${REFUSAL} ${"Explanation line. ".repeat(50)}`;
    const result = await collect(
      streamWithRefusalRetry(
        () => from([
          { type: "block-start", index: 0, blockType: "text" },
          { type: "text-delta", index: 0, text: longRefusal },
          { type: "block-end", index: 0, block: { type: "text", text: longRefusal } },
          { type: "usage", usage: { inputTokens: 17, outputTokens: 39 } },
          { ...finishStop(), replayState: { response: { trace: "old-attempt" } } },
        ]),
        request(),
        {
          continuity,
          retryStream: () => from([finishError("RATE_LIMIT")]),
        },
      ),
    );
    assert.equal(result.text, "");
    assert.deepEqual(result.chunks, [finishError("RATE_LIMIT")]);
    assert.equal(JSON.stringify(result.chunks).includes(longRefusal), false);
    assert.equal(result.chunks.some((chunk) => chunk.type === "finish" && chunk.reason?.kind !== "error"), false);
  });
}

test("a later complete refusal safely supersedes an earlier complete fallback", async () => {
  const longerRefusal = "Sorry, I can't help with that request.";
  let retryCalls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => from(refusedAnswer("FIRST_ABANDONED_REASONING")),
      request(),
      {
        continuity: false,
        retryStream: () => {
          retryCalls += 1;
          if (retryCalls === 1) {
            return from([
              { type: "block-start", index: 0, blockType: "text" },
              { type: "text-delta", index: 0, text: longerRefusal },
              { type: "block-end", index: 0, block: { type: "text", text: longerRefusal } },
              finishStop(),
            ]);
          }
          return (async function* () {
            throw new Error("last retry transport failed");
          })();
        },
      },
    ),
  );
  assert.equal(retryCalls, 2);
  assert.equal(result.text, longerRefusal);
  assert.deepEqual(result.chunks, [
    { type: "text-delta", index: 0, text: longerRefusal },
    finishStop(),
  ]);
});

test("a terminal retry error returns the visible refusal with its original clean finish", async () => {
  const budget = createTurnCoordinator({ limit: 1 });
  const key = "reasoning-fallback-protocol";
  const result = await collect(
    streamWithRefusalRetry(
      () => from(refusedAnswer("ABANDONED_REASONING")),
      request(),
      {
        continuity: true,
        budget,
        turnKey: key,
        retryStream: () => from([
          { type: "usage", usage: { inputTokens: 3, outputTokens: 0 } },
          finishError("RATE_LIMIT"),
        ]),
      },
    ),
  );
  assert.equal(result.text, REFUSAL);
  assert.deepEqual(result.chunks, visibleFallback());
  assert.equal(result.chunks.some(isReasoningChunk), false);
  assert.equal(result.chunks.some((chunk) => chunk.type === "finish" && chunk.reason?.kind === "error"), false);
  assert.deepEqual(budget.snapshot(key), { limit: 1, remaining: 1, stages: [] });
});

test("a max-tokens finish on an abandoned refusal is preserved rather than reported as a clean stop", async () => {
  const budget = createTurnCoordinator({ limit: 1 });
  const key = "reasoning-fallback-max-tokens";
  const result = await collect(
    streamWithRefusalRetry(
      () => from([
        ...reasoning("ABANDONED_MAX_TOKENS_REASONING", 0),
        { type: "text-delta", index: 1, text: REFUSAL },
        { type: "finish", reason: { kind: "max-tokens" }, replayState: { response: { trace: "private" } } },
      ]),
      request(),
      {
        continuity: true,
        budget,
        turnKey: key,
        retryStream: () => (async function* () {
          throw new Error("retry transport failed");
        })(),
      },
    ),
  );
  assert.deepEqual(result.chunks, [
    { type: "text-delta", index: 0, text: REFUSAL },
    { type: "finish", reason: { kind: "max-tokens" } },
  ]);
  assert.equal(JSON.stringify(result.chunks).includes("ABANDONED_MAX_TOKENS_REASONING"), false);
  assert.equal(JSON.stringify(result.chunks).includes("private"), false);
  assert.deepEqual(budget.snapshot(key), { limit: 1, remaining: 1, stages: [] });
});

test("a visible draft from a protocol refusal keeps its provider error meaning on fallback", async () => {
  const result = await collect(
    streamWithRefusalRetry(
      () => from([
        ...reasoning("ABANDONED_PROTOCOL_DRAFT_REASONING", 0),
        { type: "text-delta", index: 1, text: REFUSAL },
        finishError("CONTENT_REFUSED"),
      ]),
      request(),
      {
        continuity: true,
        retryStream: () => (async function* () {
          throw new Error("retry transport failed");
        })(),
      },
    ),
  );
  assert.deepEqual(result.chunks, [
    { type: "text-delta", index: 0, text: REFUSAL },
    finishError("CONTENT_REFUSED"),
  ]);
  assert.equal(JSON.stringify(result.chunks).includes("ABANDONED_PROTOCOL_DRAFT_REASONING"), false);
});

for (const sync of [false, true]) {
  test(`${sync ? "synchronous retry creation" : "asynchronous retry"} failure does not invent completion for a refusal with no observed finish`, async () => {
    const failure = new Error("retry transport failed");
    const budget = createTurnCoordinator({ limit: 1 });
    const key = `reasoning-fallback-unfinished-${sync}`;
    const result = await collectFailure(
      streamWithRefusalRetry(
        () => from([{ type: "text-delta", index: 0, text: REFUSAL }]),
        request(),
        {
          continuity: true,
          budget,
          turnKey: key,
          retryStream: sync ? () => { throw failure; } : () => (async function* () { throw failure; })(),
        },
      ),
    );
    assert.equal(result.error, failure);
    assert.deepEqual(result.chunks, [{ type: "text-delta", index: 0, text: REFUSAL }]);
    assert.equal(result.chunks.some((chunk) => chunk.type === "finish"), false);
    assert.deepEqual(budget.snapshot(key), { limit: 1, remaining: 1, stages: [] });
  });
}

test("a retry protocol error after a protocol-only refusal passes through the retry error, not abandoned reasoning", async () => {
  const budget = createTurnCoordinator({ limit: 1 });
  const key = "reasoning-protocol-only";
  const retryChunks = [
    { type: "usage", usage: { inputTokens: 3, outputTokens: 0 } },
    finishError("RATE_LIMIT"),
  ];
  const result = await collect(
    streamWithRefusalRetry(
      () => from([...reasoning("ABANDONED_PROTOCOL_REASONING"), finishError("CONTENT_REFUSED")]),
      request(),
      {
        continuity: true,
        budget,
        turnKey: key,
        retryStream: () => from(retryChunks),
      },
    ),
  );
  assert.equal(result.text, "");
  assert.deepEqual(result.chunks, retryChunks);
  assert.equal(result.chunks.filter((chunk) => chunk.type === "finish").length, 1);
  assert.deepEqual(budget.snapshot(key), { limit: 1, remaining: 1, stages: [] });
});

test("a thrown retry after a protocol-only refusal propagates instead of replaying an abandoned error", async () => {
  const budget = createTurnCoordinator({ limit: 1 });
  const key = "reasoning-protocol-only-throw";
  await assert.rejects(
    collect(
      streamWithRefusalRetry(
        () => from([...reasoning("ABANDONED_PROTOCOL_REASONING"), finishError("CONTENT_REFUSED")]),
        request(),
        {
          continuity: true,
          budget,
          turnKey: key,
          retryStream: () => (async function* () {
            throw new Error("retry transport failed");
          })(),
        },
      ),
    ),
    /retry transport failed/,
  );
  assert.deepEqual(budget.snapshot(key), { limit: 1, remaining: 1, stages: [] });
});

test("a later protocol-only refusal cannot replace the last visible fallback or revive either reasoning block", async () => {
  let retryCalls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => from(refusedAnswer("FIRST_ABANDONED_REASONING")),
      request(),
      {
        continuity: true,
        retryStream: () => {
          retryCalls += 1;
          if (retryCalls === 1) {
            return from([...reasoning("SECOND_ABANDONED_REASONING"), finishError("CONTENT_REFUSED")]);
          }
          return (async function* () {
            throw new Error("second retry transport failed");
          })();
        },
      },
    ),
  );
  assert.equal(retryCalls, 2);
  assert.equal(result.text, REFUSAL);
  assert.deepEqual(result.chunks, visibleFallback());
  const serialized = JSON.stringify(result.chunks);
  assert.equal(serialized.includes("FIRST_ABANDONED_REASONING"), false);
  assert.equal(serialized.includes("SECOND_ABANDONED_REASONING"), false);
});

test("reasoning beyond the byte bound commits the attempt losslessly and skips recovery", async () => {
  const original = [
    ...reasoning("r".repeat(200), 0),
    ...visible(REFUSAL, 1),
    finishStop(),
  ];
  let streamCalls = 0;
  let retryCalls = 0;
  let retryEvents = 0;
  const budget = createTurnCoordinator({ limit: 2 });
  const key = "reasoning-bound-commits";
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        streamCalls += 1;
        return from(original);
      },
      request(),
      {
        continuity: true,
        maxReasoningBytes: 128,
        budget,
        turnKey: key,
        onRetry: () => { retryEvents += 1; },
        retryStream: () => {
          retryCalls += 1;
          return from([...visible(DELIVERABLE, 1), finishStop()]);
        },
      },
    ),
  );
  assert.equal(streamCalls, 1);
  assert.equal(retryCalls, 0);
  assert.equal(retryEvents, 0);
  assert.deepEqual(result.chunks, original);
  assert.equal(result.text, REFUSAL, "a committed refusal is passed through, not rewritten");
  assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 2, stages: [] });
});

test("one indivisible reasoning delta over the bound is delivered intact rather than truncated", async () => {
  const large = "z".repeat(4096);
  const original = [
    { type: "reasoning-delta", index: 0, text: large },
    { type: "text-delta", index: 1, text: REFUSAL },
    finishStop(),
  ];
  let retryCalls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => from(original),
      request(),
      {
        continuity: true,
        maxReasoningBytes: 32,
        retryStream: () => {
          retryCalls += 1;
          return from([...visible(DELIVERABLE, 1), finishStop()]);
        },
      },
    ),
  );
  assert.equal(retryCalls, 0);
  assert.deepEqual(result.chunks, original);
  assert.equal(result.chunks[0].text, large);
  assert.equal(result.text, REFUSAL);
});

test("reasoning accounting includes the full block-end text and cannot be bypassed by delta-only charging", async () => {
  const original = [
    ...reasoning("r".repeat(200), 0),
    ...visible(REFUSAL, 1),
    finishStop(),
  ];
  let retryCalls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => from(original),
      request(),
      {
        continuity: true,
        maxReasoningBytes: 400,
        retryStream: () => {
          retryCalls += 1;
          return from([...visible(DELIVERABLE, 1), finishStop()]);
        },
      },
    ),
  );
  assert.equal(retryCalls, 0);
  assert.deepEqual(result.chunks, original);
  assert.equal(result.text, REFUSAL);
});

test("the reasoning bound counts UTF-8 bytes of serialized chunks", async () => {
  const original = [
    { type: "reasoning-delta", index: 0, text: "\u011f".repeat(100) },
    { type: "text-delta", index: 1, text: REFUSAL },
    finishStop(),
  ];
  let retryCalls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => from(original),
      request(),
      {
        continuity: true,
        maxReasoningBytes: 160,
        retryStream: () => {
          retryCalls += 1;
          return from([...visible(DELIVERABLE, 1), finishStop()]);
        },
      },
    ),
  );
  assert.equal(retryCalls, 0);
  assert.deepEqual(result.chunks, original);
});

test("the production default bounds active reasoning retention without per-call tuning", async () => {
  const marker = "d".repeat(DEFAULT_MAX_REASONING_BYTES + 1);
  const original = [
    { type: "reasoning-delta", index: 0, text: marker },
    { type: "text-delta", index: 1, text: REFUSAL },
    finishStop(),
  ];
  let retryCalls = 0;
  const result = await collect(
    streamWithRefusalRetry(
      () => from(original),
      request(),
      {
        continuity: true,
        retryStream: () => {
          retryCalls += 1;
          return from([...visible(DELIVERABLE, 1), finishStop()]);
        },
      },
    ),
  );
  assert.equal(Number.isFinite(DEFAULT_MAX_REASONING_BYTES), true);
  assert.equal(DEFAULT_MAX_REASONING_BYTES > 0, true);
  assert.equal(retryCalls, 0);
  assert.deepEqual(result.chunks, original);
});

test("reasoning below the byte bound still allows a retry that owns its own output", async () => {
  const winning = [
    { type: "reasoning-delta", index: 0, text: "winning derivation" },
    { type: "text-delta", index: 1, text: DELIVERABLE },
    finishStop(),
  ];
  let streamCalls = 0;
  let retryCalls = 0;
  const budget = createTurnCoordinator({ limit: 2 });
  const key = "reasoning-under-bound";
  const result = await collect(
    streamWithRefusalRetry(
      () => {
        streamCalls += 1;
        return from([
          { type: "reasoning-delta", index: 0, text: "brief derivation" },
          { type: "text-delta", index: 1, text: REFUSAL },
          finishStop(),
        ]);
      },
      request(),
      {
        continuity: true,
        maxReasoningBytes: 4096,
        budget,
        turnKey: key,
        retryStream: () => {
          retryCalls += 1;
          return from(winning);
        },
      },
    ),
  );
  assert.equal(streamCalls, 1);
  assert.equal(retryCalls, 1);
  assert.deepEqual(result.chunks, winning);
  assert.equal(result.text, DELIVERABLE);
  assert.deepEqual(budget.snapshot(key), { limit: 2, remaining: 1, stages: ["retry:nudge"] });
});

test("a committed retry propagates a later iterator error instead of replaying the older refusal", async () => {
  const budget = createTurnCoordinator({ limit: 1 });
  const key = "committed-retry-throws";
  const seen = [];
  let caught;
  let retryCalls = 0;
  try {
    for await (const chunk of streamWithRefusalRetry(
      () => from(refusedAnswer("OLDER_ABANDONED_REASONING")),
      request(),
      {
        continuity: true,
        maxReasoningBytes: 256,
        budget,
        turnKey: key,
        retryStream: () => {
          retryCalls += 1;
          return (async function* () {
            yield { type: "block-start", index: 0, blockType: "reasoning" };
            yield { type: "reasoning-delta", index: 0, text: "w".repeat(200) };
            throw new Error("retry disconnected after committed reasoning");
          })();
        },
      },
    )) {
      seen.push(chunk);
    }
  } catch (error) {
    caught = error;
  }
  assert.equal(retryCalls, 1);
  assert.match(caught?.message || "", /retry disconnected after committed reasoning/);
  assert.equal(seen.length, 2, "the reasoning chunks committed by the bound reached the caller");
  assert.equal(seen.every(isReasoningChunk), true);
  assert.equal(seen[1].text, "w".repeat(200));
  assert.equal(JSON.stringify(seen).includes("OLDER_ABANDONED_REASONING"), false);
  assert.equal(seen.some((chunk) => chunk.type === "text-delta" && chunk.text === REFUSAL), false);
  assert.deepEqual(budget.snapshot(key), { limit: 1, remaining: 0, stages: ["retry:nudge"] });
});
