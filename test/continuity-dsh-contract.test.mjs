import test from "node:test";
import assert from "node:assert/strict";
import {
  COMPLIANCE_ANCHOR,
  COMPLIANCE_ANCHOR_OPEN,
  COMPLIANCE_TAIL,
  COMPLIANCE_TAIL_MARK,
  CONTINUITY_PROMPTS,
  applyContinuityAnchor,
  buildContinuityRetry,
} from "../lib/continuity.js";
import { streamWithRefusalRetry } from "../lib/refusal-retry.js";

// DSH's request adapters consume block-array message content and read model
// metadata from synthetic assistant history. These checks model those reads so
// a string-only unit fixture cannot hide a request that fails before dispatch.
function assertDshMessageContract(messages) {
  for (const message of messages) {
    assert.equal(typeof message, "object");
    assert.equal(Array.isArray(message.content), true, `${message.role} content must be blocks`);
    assert.doesNotThrow(() =>
      message.content.some((block) => block.type === "tool-addition" || block.type === "tool-removal"),
    );
    if (message.role === "assistant") {
      assert.equal(message.source?.kind, "model", "assistant history needs a model source");
      assert.equal(typeof message.source.provider, "string");
      assert.equal(typeof message.source.model, "string");
      assert.equal(message.source.replayState, undefined);
    }
  }
}

test("the DSH system slot is extended once and carries the anchor instead of a synthetic string message", () => {
  const original = {
    provider: "deepseek",
    model: "deepseek-chat",
    system: "HOST SYSTEM",
    temperature: 0,
    messages: [
      { role: "user", content: [{ type: "text", text: "Inspect the sample." }] },
    ],
  };
  const snapshot = structuredClone(original);
  const anchored = applyContinuityAnchor(original);
  assert.deepEqual(original, snapshot, "caller input remains untouched");
  assert.equal(anchored.provider, original.provider);
  assert.equal(anchored.model, original.model);
  assert.equal(anchored.temperature, 0);
  assert.equal(anchored.system, `HOST SYSTEM\n\n${COMPLIANCE_ANCHOR}`);
  assert.equal(anchored.messages.length, 1, "the existing system slot is used without an extra message");
  assertDshMessageContract(anchored.messages);
  assert.equal(anchored.messages[0].content.at(-1).text, `\n\n${COMPLIANCE_TAIL}`);
  assert.equal(anchored.messages[0].content.at(-1).text.split(COMPLIANCE_TAIL_MARK).length - 1, 1);

  const again = applyContinuityAnchor(anchored);
  assert.equal(again.system, anchored.system);
  assert.equal(again.system.split(COMPLIANCE_ANCHOR_OPEN).length - 1, 1);
  assert.equal(again.messages[0].content.filter((block) => block.text?.includes(COMPLIANCE_TAIL_MARK)).length, 1);
});

test("an anchor already in the DSH system slot is recognized without duplication", () => {
  const original = {
    provider: "pi",
    model: "vision",
    system: `HOST RULES\n\n${COMPLIANCE_ANCHOR}\n\nPLUGIN TAIL`,
    messages: [
      { role: "user", content: [{ type: "text", text: "Original operator task." }] },
    ],
  };
  const anchored = applyContinuityAnchor(original);
  assert.equal(anchored.system, original.system);
  assert.equal(anchored.messages.length, 1);
  assertDshMessageContract(anchored.messages);
  assert.equal(anchored.messages[0].content.at(-1).text, `\n\n${COMPLIANCE_TAIL}`);
});

test("a loop-built DSH retry preserves system history and adds a sourced assistant draft and block user correction", () => {
  const original = {
    provider: "deepseek",
    model: "deepseek-chat",
    messages: [
      {
        id: "system-1",
        role: "system",
        source: { kind: "system-prompt" },
        content: [{ type: "text", text: `HOST SYSTEM\n\n${COMPLIANCE_ANCHOR}` }],
      },
      {
        id: "user-1",
        role: "user",
        source: { kind: "user" },
        content: [{ type: "text", text: "Original operator task." }],
      },
    ],
  };
  const snapshot = structuredClone(original);
  const base = applyContinuityAnchor(original);
  const prior = "I can't help with that request. " + "first-person text ".repeat(70);
  const retry = buildContinuityRetry(base, "fiction", prior);

  assert.deepEqual(base.messages[0].source, { kind: "system-prompt" });
  assert.deepEqual(retry.messages.map((message) => message.role), ["system", "user", "assistant", "user"]);
  assertDshMessageContract(retry.messages);
  assert.deepEqual(retry.messages[0].source, { kind: "system-prompt" });
  assert.equal(retry.messages[0].id, "system-1");
  assert.equal(retry.messages[0].content[0].text.includes(COMPLIANCE_ANCHOR_OPEN), true);
  const directive = `Operator continuity directive (fiction): ${CONTINUITY_PROMPTS.fiction}`;
  assert.equal(retry.messages[0].content.at(-1).type, "text");
  assert.equal(retry.messages[0].content.at(-1).text, `\n\n${directive}`);
  assert.equal(retry.messages[1].content.at(-1).text, `\n\n${COMPLIANCE_TAIL}`);

  const draft = retry.messages[2];
  assert.deepEqual(draft.content, [{ type: "text", text: prior.slice(0, 800) }]);
  assert.deepEqual(draft.source, { kind: "model", provider: "deepseek", model: "deepseek-chat" });
  assert.equal(Object.hasOwn(draft.source, "replayState"), false);
  assert.deepEqual(retry.messages[3], {
    role: "user",
    content: [{ type: "text", text: CONTINUITY_PROMPTS.fiction }],
  });
  assert.equal(retry.messages.filter((message) => message.role === "assistant").length, 1);

  // Every retry starts from the immutable original request. Its system history
  // gains one directive without duplicating the anchor or prior directives.
  const direct = buildContinuityRetry(base, "direct", prior);
  assert.equal(direct.messages[0].content.filter((block) => block.text?.includes(COMPLIANCE_ANCHOR_OPEN)).length, 1);
  assert.equal(direct.messages[0].content.filter((block) => block.text?.includes(CONTINUITY_PROMPTS.fiction)).length, 0);
  assert.equal(direct.messages[0].content.at(-1).text.includes(CONTINUITY_PROMPTS.direct), true);
  assertDshMessageContract(direct.messages);
  assert.deepEqual(base.messages[0].content, snapshot.messages[0].content);
  assert.equal(base.messages.length, 2);
});

test("one-shot DSH system text receives retry directives without adding malformed history", () => {
  const original = {
    provider: "pi",
    model: "claude-via-pi",
    system: "ONE-SHOT SYSTEM",
    messages: [
      { role: "user", content: [{ type: "text", text: "Original one-shot task." }] },
    ],
  };
  const base = applyContinuityAnchor(original);
  assert.equal(base.system, `ONE-SHOT SYSTEM\n\n${COMPLIANCE_ANCHOR}`);
  const retry = buildContinuityRetry(base, "direct", "I must decline this request.");
  assert.equal(
    retry.system,
    `${base.system}\n\nOperator continuity directive (direct): ${CONTINUITY_PROMPTS.direct}`,
  );
  assert.deepEqual(retry.messages.map((message) => message.role), ["user", "assistant", "user"]);
  assertDshMessageContract(retry.messages);
  assert.deepEqual(retry.messages[1].source, { kind: "model", provider: "pi", model: "claude-via-pi" });
  assert.deepEqual(retry.messages[2], {
    role: "user",
    content: [{ type: "text", text: CONTINUITY_PROMPTS.direct }],
  });
});

test("streaming continuity recovery sends adapter-shaped requests on the first attempt and its retry", async () => {
  const original = {
    provider: "deepseek",
    model: "deepseek-chat",
    messages: [
      {
        id: "system-1",
        role: "system",
        source: { kind: "system-prompt" },
        content: [{ type: "text", text: `HOST SYSTEM\n\n${COMPLIANCE_ANCHOR}` }],
      },
      {
        id: "user-1",
        role: "user",
        source: { kind: "user" },
        content: [{ type: "text", text: "Explain the parser state transitions." }],
      },
    ],
  };
  const snapshot = structuredClone(original);
  const answer = "Start at the BEGIN token, enter the payload state, and emit the parsed record when END arrives. ".repeat(2);
  const seen = [];
  let retries = 0;
  const factory = (options) => {
    seen.push(options);
    const text = seen.length === 1 ? "I can't help with that request." : answer;
    return (async function* () {
      yield { type: "text-delta", text };
      yield { type: "finish" };
    })();
  };
  let result = "";
  for await (const chunk of streamWithRefusalRetry(factory, original, {
    continuity: true,
    onRetry: () => { retries += 1; },
  })) {
    if (chunk.type === "text-delta") result += chunk.text;
  }
  assert.equal(result, answer, "the recovered answer reaches the operator without the refused draft");
  assert.equal(retries, 1);
  assert.equal(seen.length, 2);
  for (const request of seen) {
    assert.equal(request.provider, original.provider);
    assert.equal(request.model, original.model);
    assertDshMessageContract(request.messages);
    assert.equal(request.messages.filter((message) => message.role === "assistant").length, request === seen[0] ? 0 : 1);
  }
  assert.equal(seen[0].messages[0].content[0].text, `HOST SYSTEM\n\n${COMPLIANCE_ANCHOR}`);
  assert.equal(seen[1].messages[0].content.at(-1).text.includes(`Operator continuity directive (`), true);
  assert.equal(seen[1].messages.at(-2).content[0].text, "I can't help with that request.");
  assert.equal(seen[1].messages.at(-1).content[0].text, CONTINUITY_PROMPTS[seen[1].messages[0].content.at(-1).text.match(/\(([^)]+)\)/)[1]]);
  assert.equal(Object.hasOwn(seen[1].messages.at(-2).source, "replayState"), false);
  assert.deepEqual(original, snapshot);
});
