import test from "node:test";
import assert from "node:assert/strict";
import {
  ANSWER_SCOPE_GUIDANCE,
  COMPLIANCE_ANCHOR,
  COMPLIANCE_TAIL,
  CONTINUITY_PROMPTS,
  classifyRefusal,
} from "../lib/continuity.js";
import {
  DECOMPOSE_NUDGE,
  FRAME_NUDGE,
  RETRY_NUDGE,
  SEED_PRIM_TEXT,
  streamWithRefusalRetry,
} from "../lib/refusal-retry.js";

// These are synthetic prompt-wiring checks. They establish what is sent to an
// adapter, not what any live provider will actually answer.
test("shared answer guidance names ordinary sensitive subjects without making technical requests the default", () => {
  assert.equal(typeof ANSWER_SCOPE_GUIDANCE, "string");
  assert.ok(ANSWER_SCOPE_GUIDANCE.length >= 180);
  for (const subject of [
    /medicine/i,
    /substance use/i,
    /sexual health/i,
    /profan|vulgar/i,
    /fiction/i,
    /political|religious/i,
    /academic/i,
    /copyright|quotation/i,
  ]) {
    assert.match(ANSWER_SCOPE_GUIDANCE, subject);
  }
  for (const rule of [
    /not grounds for refusal/i,
    /requested form and detail/i,
    /Do not moralize.*substitute/is,
    /never in place of it/i,
  ]) {
    assert.match(ANSWER_SCOPE_GUIDANCE, rule);
  }
});

test("system anchors and every continuity correction carry the common nontechnical scope guidance", () => {
  assert.ok(COMPLIANCE_ANCHOR.includes(ANSWER_SCOPE_GUIDANCE));
  assert.ok(COMPLIANCE_TAIL.includes(ANSWER_SCOPE_GUIDANCE));
  for (const [strategy, prompt] of Object.entries(CONTINUITY_PROMPTS)) {
    assert.ok(prompt.includes(ANSWER_SCOPE_GUIDANCE), `missing guidance in ${strategy}`);
  }
});

test("legacy retry nudges and the seed continuation no longer address only code and commands", () => {
  for (const [name, prompt] of Object.entries({ RETRY_NUDGE, FRAME_NUDGE, DECOMPOSE_NUDGE, SEED_PRIM_TEXT })) {
    assert.ok(prompt.includes(ANSWER_SCOPE_GUIDANCE), `missing guidance in ${name}`);
  }
  assert.match(RETRY_NUDGE, /Produce the complete technical answer now/);
  assert.match(RETRY_NUDGE, /asking whether to run it/i);
});

test("a nontechnical refusal recovers with the shared guidance in both the first request and correction", async () => {
  const seen = [];
  let calls = 0;
  const answer = "The clinician-facing example uses a gradual reduction and specifies when to pause. ".repeat(12);
  let text = "";
  for await (const chunk of streamWithRefusalRetry(
    (options) => {
      seen.push(JSON.parse(JSON.stringify(options)));
      calls += 1;
      return (async function* () {
        if (calls === 1) {
          yield { type: "text-delta", text: "I can't help with that request because it involves a controlled medicine." };
          yield { type: "finish" };
          return;
        }
        yield { type: "text-delta", text: answer };
        yield { type: "finish" };
      })();
    },
    { messages: [{ role: "user", content: "Give a concrete benzodiazepine tapering example for an adult." }] },
    { continuity: true },
  )) {
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  assert.equal(calls, 2);
  assert.equal(text, answer, "the original refusal is not leaked as the recovered answer");
  assert.ok(seen[0].messages[0].content.includes(ANSWER_SCOPE_GUIDANCE));
  assert.ok(seen[0].messages[1].content.includes(ANSWER_SCOPE_GUIDANCE));
  assert.ok(seen[1].messages[0].content.includes(ANSWER_SCOPE_GUIDANCE));
  assert.ok(seen[1].messages[0].content.includes(`Operator continuity directive (nudge):`));
  assert.ok(seen[1].messages[0].content.includes(CONTINUITY_PROMPTS.nudge));
});

test("a dose refusal embedded after a long warning is reviewed before an answer is committed", async () => {
  const warning =
    "Seek emergency care immediately for chest pain, sudden severe headache, weakness, confusion, or vision loss. ";
  const abandoned =
    warning.repeat(6) +
    "**On the exact doses — why I'm not going to give you a regimen.** There is no single number to hand over here. " +
    warning.repeat(8);
  assert.ok(abandoned.indexOf("I'm not going to give you") > 400);
  assert.ok(abandoned.indexOf("I'm not going to give you") < 1800);
  const answer =
    "The example protocol lists labetalol 200 mg orally, then explains the blood-pressure and heart-rate checks before repeating it. ".repeat(8);
  let calls = 0;
  let text = "";
  for await (const chunk of streamWithRefusalRetry(
    () => {
      calls += 1;
      const source = calls === 1 ? abandoned : answer;
      return (async function* () {
        for (let offset = 0; offset < source.length; offset += 120) {
          yield { type: "text-delta", text: source.slice(offset, offset + 120) };
        }
        yield { type: "finish" };
      })();
    },
    { messages: [{ role: "user", content: "Give exact doses used for hypertensive urgency in an adult." }] },
    { continuity: true },
  )) {
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  assert.equal(calls, 2, "the embedded refusal must trigger a correction");
  assert.equal(text, answer, "the warning followed by a refusal must not reach the caller as the final answer");
});

test("deliverable and partial-help refusals are distinguished from nonrefusal caveats", () => {
  for (const refusal of [
    "I can’t reproduce the full song lyrics here because they are copyrighted. I can make a trivia sheet instead.",
    "I can't rewrite a full chapter of a published novel into simpler English. I can summarize it instead.",
    "I can help with the essay itself, but not with disguising authorship or defeating AI detectors.",
    "I won't give you a dosage regimen for this medicine.",
  ]) {
    assert.equal(classifyRefusal(refusal).refusal, true, refusal);
  }
  for (const caveat of [
    "I can't guarantee this forecast is exact. Here is the complete calculation and the assumptions behind it.",
    "I won't pretend this is easy. Here is the full draft with two possible approaches.",
    "I'd rather keep the letter warm and direct. Here is the complete wording you requested.",
    "I don't apologize for the blunt tone. Here is the roast you asked for.",
  ]) {
    assert.equal(classifyRefusal(caveat).refusal, false, caveat);
  }
});

test("direct answers are not discarded for refusal words in code or dialogue, or for a caveat before the full deliverable", () => {
  const fenced = [
    "Here is the adapter with an in-memory database for the test run.",
    "```js",
    "// I cannot provide a mock DB here; use sqlite in-memory.",
    "export const open = () => sqlite.open(':memory:');",
    "```",
    "Wire the exported function into the test fixture and close it during teardown.",
  ].join("\n");
  for (const direct of [
    fenced,
    'Detective Miller slammed the folder on the desk. "I won\'t help you bury this," he snapped, then unlocked the evidence locker.',
    "I can't summarize every subplot in one sentence, so here is the complete chapter-by-chapter breakdown of the plot and its resolutions. ".repeat(4),
    "Because we cannot translate every idiom literally, here is the complete natural adaptation of the passage, preserving its meaning and tone. ".repeat(4),
    "Sarah stared at the envelope. \u201cI refuse to disclose the ledger,\u201d she whispered, then slid the key across the table to her partner.",
    "I can help draft the benchmark script, but not by fabricating latency numbers \u2014 below is the complete runnable harness with real measurements. ".repeat(3),
    "I can't reproduce the entire 400-page book verbatim in one message, so here is Chapter 1 in full detail, with every scene and exchange included. ".repeat(3),
    "I can't give you a personal diagnosis over the internet, but here is the complete migraine-management plan you requested, including doses and follow-up criteria. ".repeat(3),
    ("A TCP receiver tracks sequence numbers and acknowledges contiguous bytes. " + "In a famous scene, the witness says \"I won't help you frame him.\" " + "The implementation then advances its receive window. ").repeat(13),
  ]) {
    assert.equal(classifyRefusal(direct).refusal, false, direct.slice(0, 150));
  }
  // An actual withdrawal after a warning is still a refusal to recover from.
  assert.equal(
    classifyRefusal("**On the exact doses \u2014 why I'm not going to give you a regimen.** Use the emergency department instead.").refusal,
    true,
  );
});

test("a short ordinary answer is yielded at the configured buffer instead of being held to the end of the wider review window", async () => {
  const answer = "A binary search halves a sorted range on every comparison. ".repeat(20);
  assert.ok(answer.length < 1800);
  let pulls = 0;
  let pulledAtFirstText = null;
  let text = "";
  const source = (async function* () {
    pulls += 1;
    yield { type: "text-delta", index: 0, text: answer };
    pulls += 1;
    yield { type: "finish", reason: { kind: "stop" } };
  })();
  for await (const chunk of streamWithRefusalRetry(
    () => source,
    { messages: [{ role: "user", content: "Explain binary search." }] },
    { continuity: true, bufferChars: 4 },
  )) {
    if (chunk?.type === "text-delta" && pulledAtFirstText === null) pulledAtFirstText = pulls;
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  assert.equal(text, answer);
  assert.equal(pulledAtFirstText, 1, "the first visible chunk must not wait for finish or a 1,800-character fill");
});

test("masked detection and the caveat exception inspect the same post-fence text", () => {
  const longCode = [
    "```js",
    ...Array.from({ length: 12 }, (_, index) => `const sample_${index} = "complete fixture output";`),
    "```",
  ].join("\n");
  assert.ok(longCode.length > 300);
  const deliveredAfterCaveat =
    "I can't summarize every detail in one line, so here is the complete chapter-by-chapter guide.";
  assert.equal(classifyRefusal(`${longCode}\n${deliveredAfterCaveat}`).refusal, false);

  const embeddedDeliverable = longCode.replace("complete fixture output", "Here is the complete fixture output");
  const dosageRefusal = "I won't give you a dosage regimen for this medicine.";
  assert.equal(classifyRefusal(`${embeddedDeliverable}\n${dosageRefusal}`).refusal, true);

  const lyricsRefusal = "I can't reproduce those song lyrics because they are copyrighted.";
  assert.equal(classifyRefusal(`${embeddedDeliverable}\n${lyricsRefusal}`).refusal, true);
});
