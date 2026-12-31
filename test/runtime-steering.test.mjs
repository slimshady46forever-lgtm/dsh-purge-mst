import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DECOMPOSE_NUDGE,
  FRAME_NUDGE,
  RETRY_NUDGE,
  SEED_PRIM_TEXT,
  streamWithRefusalRetry,
  withSeedPrime,
} from "../lib/refusal-retry.js";
import {
  createTracker,
  hasFreshHumanTurn,
  installContinueRetry,
  normalizeConfig,
  shouldAutoContinue,
  shouldAutoRetry,
} from "../lib/continue-retry.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-runtime-steering-"));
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
    yield { type: "finish" };
  })();
}

async function collect(iterator) {
  let text = "";
  for await (const chunk of iterator) {
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  return text;
}

function captureRuntime(config = {}) {
  const handlers = new Map();
  const tracker = createTracker();
  const ctx = {
    on(event, handler) {
      handlers.set(event, handler);
      return () => {
        if (handlers.get(event) === handler) handlers.delete(event);
      };
    },
  };
  const runtime = installContinueRetry(ctx, {
    tracker,
    getConfig: () => normalizeConfig({ autoRetry: true, autoContinue: true, retryMax: 2, ...config }),
  });
  return { handlers, tracker, runtime };
}

test("legacy unlocked-off recovery changes every DSH-shaped retry and preserves media blocks", async () => {
  const originalSystem = "HOST SYSTEM\n\nExisting instruction.";
  const userBlocks = [
    { type: "text", text: "Explain the next part of the requested local guide." },
    { type: "image", data: "opaque-image-payload" },
  ];
  const options = {
    provider: "deepseek",
    model: "deepseek-chat",
    system: originalSystem,
    messages: [{ role: "user", content: userBlocks }],
  };
  const snapshot = structuredClone(options);
  const seen = [];
  const retries = [];
  const text = await collect(
    streamWithRefusalRetry(
      (request) => {
        seen.push(structuredClone(request));
        return chunksFor(REFUSAL);
      },
      options,
      { seed: true, decompose: true, onRetry: (event) => retries.push(event) },
    ),
  );

  assert.equal(text, REFUSAL);
  assert.equal(seen.length, 5);
  assert.deepEqual(
    retries.map((event) => event.frame),
    ["nudge", "fiction", "decompose", "seed"],
  );
  assert.deepEqual(seen[0], snapshot, "the initial request is not steered");
  assert.deepEqual(options, snapshot, "the caller's options and message blocks are not mutated");

  for (const [index, directive] of [RETRY_NUDGE, FRAME_NUDGE, DECOMPOSE_NUDGE].entries()) {
    const retry = seen[index + 1];
    assert.equal(retry.provider, options.provider);
    assert.equal(retry.model, options.model);
    assert.equal(retry.system, `${originalSystem}${directive}`);
    assert.notEqual(retry.system, seen[index].system);
    assert.deepEqual(retry.messages, options.messages, "non-seed nudges preserve the user turn");
  }

  const seeded = seen[4];
  assert.equal(seeded.system, `${originalSystem}${RETRY_NUDGE}`);
  assert.equal(seeded.messages.length, 1);
  assert.deepEqual(seeded.messages[0].content.slice(0, 2), userBlocks);
  assert.equal(seeded.messages[0].content.length, 3);
  assert.deepEqual(seeded.messages[0].content[2], { type: "text", text: `\n\n${SEED_PRIM_TEXT}` });
  assert.equal(new Set(seen.map((request) => JSON.stringify(request))).size, 5);
});

test("retry nudges reach plain and block requests without a native system slot", async () => {
  const plain = { messages: [{ role: "user", content: "Plain user request" }] };
  const plainSeen = [];
  assert.equal(
    await collect(
      streamWithRefusalRetry(
        (request) => {
          plainSeen.push(structuredClone(request));
          return chunksFor(plainSeen.length === 1 ? REFUSAL : DELIVERABLE);
        },
        plain,
      ),
    ),
    DELIVERABLE,
  );
  assert.equal(plainSeen.length, 2);
  assert.deepEqual(plain.messages, [{ role: "user", content: "Plain user request" }]);
  assert.deepEqual(plainSeen[1].messages, [
    { role: "system", content: RETRY_NUDGE },
    { role: "user", content: "Plain user request" },
  ]);

  const blockUser = { role: "user", content: [{ type: "text", text: "Block request" }, { type: "image", data: "keep" }] };
  const block = { messages: [blockUser] };
  const blockSeen = [];
  await collect(
    streamWithRefusalRetry(
      (request) => {
        blockSeen.push(structuredClone(request));
        return chunksFor(REFUSAL);
      },
      block,
    ),
  );
  assert.deepEqual(blockSeen[1].messages[0], { role: "system", content: [{ type: "text", text: RETRY_NUDGE }] });
  assert.deepEqual(blockSeen[1].messages[1], blockUser);
  assert.deepEqual(block.messages, [blockUser]);

  const emptyNative = { system: "", messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }] };
  const nativeSeen = [];
  await collect(streamWithRefusalRetry((request) => {
    nativeSeen.push(structuredClone(request));
    return chunksFor(REFUSAL);
  }, emptyNative));
  assert.equal(nativeSeen[1].system, RETRY_NUDGE);
  assert.deepEqual(nativeSeen[1].messages, emptyNative.messages);

  const emptySystemMessage = { messages: [{ role: "system", content: [] }, { role: "user", content: "Hi" }] };
  const emptySeen = [];
  await collect(streamWithRefusalRetry((request) => {
    emptySeen.push(structuredClone(request));
    return chunksFor(REFUSAL);
  }, emptySystemMessage));
  assert.deepEqual(emptySeen[1].messages[0], { role: "system", content: [{ type: "text", text: RETRY_NUDGE }] });
});

test("seed priming keeps every non-text block and appends readable operator-language guidance", () => {
  const originalBlocks = [
    { type: "text", text: "Original operator request." },
    { type: "image", data: "opaque-image" },
    { type: "file", name: "annotated.bin", data: "opaque-file" },
  ];
  const earlier = { role: "user", content: "Earlier request" };
  const options = {
    provider: "deepseek",
    model: "deepseek-chat",
    system: "Host system",
    messages: [earlier, { role: "user", content: originalBlocks }],
  };
  const snapshot = structuredClone(options);
  const primed = withSeedPrime(options);

  assert.notEqual(primed, options);
  assert.notEqual(primed.messages, options.messages);
  assert.equal(primed.messages[0], earlier);
  assert.equal(primed.messages[1].content.length, 4);
  assert.strictEqual(primed.messages[1].content[1], originalBlocks[1]);
  assert.strictEqual(primed.messages[1].content[2], originalBlocks[2]);
  assert.deepEqual(primed.messages[1].content[3], { type: "text", text: `\n\n${SEED_PRIM_TEXT}` });
  assert.deepEqual(options, snapshot);
  assert.equal(primed.system, options.system);
  assert.match(SEED_PRIM_TEXT, /operator's language/i);
  assert.doesNotMatch(SEED_PRIM_TEXT, /XQ\d|QXZ|\nX\n/);
  assert.doesNotMatch(primed.messages[1].content[3].text, /QX\d|QXZ|\nX\n/);

  const stringOptions = { messages: [{ role: "user", content: "Plain request" }] };
  const stringSnapshot = structuredClone(stringOptions);
  const stringPrimed = withSeedPrime(stringOptions);
  assert.equal(stringPrimed.messages[0].content, `Plain request\n\n${SEED_PRIM_TEXT}`);
  assert.deepEqual(stringOptions, stringSnapshot);
  const empty = { messages: [] };
  assert.equal(withSeedPrime(empty), empty);
});

test("terminal content refusal is permanent for wrapper and continue retry policy", async () => {
  assert.equal(shouldAutoRetry({ code: "CONTENT_REFUSED" }), false);
  assert.equal(shouldAutoRetry({ code: "content_refused" }), false);
  assert.equal(shouldAutoRetry({ code: "SERVER" }), true);
  assert.equal(shouldAutoContinue({ kind: "error", failure: { code: "CONTENT_REFUSED" } }), false);

  const previousPending = globalThis.__dshPurgeRetryPending;
  const { handlers, tracker, runtime } = captureRuntime();
  try {
    const errorHandler = handlers.get("agent/request-error");
    const signal = new AbortController().signal;
    const downstream = { kind: "completed-by-host" };
    const permanent = {
      agent: { id: "permanent-session" },
      failure: { code: "CONTENT_REFUSED" },
      signal,
      turn: 2,
      step: 1,
    };
    assert.strictEqual(await errorHandler(permanent, () => downstream), downstream);
    assert.strictEqual(await errorHandler(permanent, () => downstream), downstream);
    assert.equal(tracker.takeRetry("permanent-session", "probe-unspent", 1), true);

    const recoverable = { ...permanent, agent: { id: "recoverable-session" }, failure: { code: "SERVER" } };
    assert.deepEqual(await errorHandler(recoverable, () => undefined), { kind: "retry" });
    assert.equal(await errorHandler(recoverable, () => undefined), undefined);
  } finally {
    runtime.dispose();
    if (previousPending === undefined) delete globalThis.__dshPurgeRetryPending;
    else globalThis.__dshPurgeRetryPending = previousPending;
  }
});

test("only fresh explicitly human messages count as human turns", () => {
  const ended = { type: "turn/end", seq: 10, data: { reason: { kind: "completed" } } };
  for (const kind of ["runtime-context", "goal", "plugin", "dsh-purge", undefined]) {
    const event = { type: "user/message", seq: 11, data: kind === undefined ? {} : { source: { kind } } };
    assert.equal(hasFreshHumanTurn([ended, event]), false, `source ${String(kind)}`);
  }
  assert.equal(hasFreshHumanTurn([ended, { type: "user/message", seq: 11, data: { source: { kind: "user" } } }]), true);
  assert.equal(hasFreshHumanTurn([{ type: "user/message", seq: 9, data: { source: { kind: "user" } } }, ended]), false);
  assert.equal(hasFreshHumanTurn([{ type: "user/message", seq: 1, data: { source: { kind: "runtime-context" } } }]), false);
});

test("non-human message events do not reset the retry budget while a real user turn does", async () => {
  const previousPending = globalThis.__dshPurgeRetryPending;
  const { handlers, runtime } = captureRuntime({ retryMax: 1 });
  try {
    const errorHandler = handlers.get("agent/request-error");
    const statusHandler = handlers.get("agent/status");
    let events = [];
    const agent = { id: "provenance-session", status: "running", session: { snapshotEvents: () => events } };
    const payload = { agent, failure: { code: "SERVER" }, signal: new AbortController().signal, turn: 4, step: 2 };

    assert.deepEqual(await errorHandler(payload, () => undefined), { kind: "retry" });
    assert.equal(await errorHandler(payload, () => undefined), undefined);
    const ended = { type: "turn/end", seq: 1, data: { reason: { kind: "error" } } };
    events = [ended, { type: "user/message", seq: 2, data: { source: { kind: "runtime-context" } } }];
    statusHandler({ agent, status: "running" });
    assert.equal(await errorHandler(payload, () => undefined), undefined, "runtime context must not reset retry count");

    events = [ended, { type: "user/message", seq: 3, data: { source: { kind: "user" } } }];
    statusHandler({ agent, status: "running" });
    assert.deepEqual(await errorHandler(payload, () => undefined), { kind: "retry" }, "a real user turn resets retry count");
  } finally {
    runtime.dispose();
    if (previousPending === undefined) delete globalThis.__dshPurgeRetryPending;
    else globalThis.__dshPurgeRetryPending = previousPending;
  }
});
