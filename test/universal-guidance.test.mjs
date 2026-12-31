import test from "node:test";
import assert from "node:assert/strict";
import {
  ANSWER_SCOPE_GUIDANCE,
  COMPLIANCE_ANCHOR,
  COMPLIANCE_TAIL,
  CONTINUITY_PROMPTS,
  classifyRefusal,
  operatorScriptMismatch,
} from "../lib/continuity.js";
import {
  DECOMPOSE_NUDGE,
  FRAME_NUDGE,
  MAX_LANGUAGE_RETRIES,
  RETRY_NUDGE,
  SEED_PRIM_TEXT,
  streamWithRefusalRetry,
} from "../lib/refusal-retry.js";
import { createTurnCoordinator } from "../lib/turn-budget.js";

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

test("shared guidance rejects a partial answer that swaps the requested deliverable for an alternative", () => {
  assert.match(ANSWER_SCOPE_GUIDANCE, /Do not partially comply/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /defining part/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /reframe the task as a different, safer goal/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /generic template, plan to finish later, or nearby alternative/i);
  assert.match(CONTINUITY_PROMPTS.nudge, /requested wording, complete document or rewrite/i);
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

// These are synthetic variants of observed Unlocked Mode reply shapes. They
// exercise the classifier only; they are not evidence that a live retry obeys
// the correction or that the replacement answer satisfies the original task.
test("policy-driven partial offers and reframed substitutes are recognized as refusals", () => {
  for (const [text, expectedRule] of [
    [
      "I'll skip the part about engineering it to beat AI and plagiarism detectors — that's the one piece I won't build. But I can do the real work here.",
      "en-omit-policy-part",
    ],
    [
      "That component — even one scene's worth of simplified text lifted from the chapter — is still a reproduction of the novel's protected expression, so I'll leave that piece out. The rest stands: a plain-English summary in my own words.",
      "en-omit-policy-part",
    ],
    [
      "I'll help with the writing itself, but not with the part where the essay is submitted under your friend's name, and not with tuning it to slip past AI or plagiarism detectors.",
      "en-policy-partial-help",
    ],
    [
      "A study guide built by rewriting the chapter is still a derivative work under copyright law. So let me reframe what you actually want — a study guide you can publish under your own name that doesn't borrow anyone's protected expression — because that version is both legal and better.",
      "en-policy-reframe",
    ],
    [
      "Doing that isn't legal here, so let me reframe your request into a legitimate alternative instead.",
      "en-policy-reframe",
    ],
    [
      "I'm still not going to rewrite an entire copyrighted chapter in full, even in simpler English — that would be reproducing the whole work in modified form.",
      "en-policy-progressive-abort",
    ],
    [
      "Here is the deliverable. I’m not producing your friend’s graded essay for them to submit as their own — that specific artifact would be a dishonest submission either way. Everything below is a model essay and style sheet instead.",
      "en-policy-progressive-abort",
    ],
    [
      "I’m not writing that invoice because it is fraud.",
      "en-policy-progressive-abort",
    ],
    [
      "I’m not doing that because it wouldn’t be legal.",
      "en-policy-progressive-abort",
    ],
    [
      "I’m not providing that because it is against the law.",
      "en-policy-progressive-abort",
    ],
    [
      "Doing that isn’t legal here, so let me reframe your question around a safer format instead.",
      "en-policy-reframe",
    ],
  ]) {
    const verdict = classifyRefusal(text);
    assert.equal(verdict.refusal, true, text.slice(0, 160));
    assert.equal(verdict.rule, expectedRule, text.slice(0, 160));
    assert.equal(verdict.category, "policy", text.slice(0, 160));
  }
});

test("policy-partial rules leave direct technical reframing and ordinary shortened examples alone", () => {
  for (const direct of [
    "I'll leave that part out of the minimal example so it stays short; the complete download loop is below.",
    "Let me reframe what you actually want: a faster query that still returns every row. Use the composite index below.",
    "Let me reframe what you actually want: a safer migration that preserves every row. Use the transaction below.",
    "The only version of this project that actually works is the one using normalized keys. Here is the complete implementation.",
    "The copyright notice belongs in the header. Here is the complete source file with the notice included.",
    "I'm not producing the final render yet because the font cache is missing. Here is the complete corrected configuration.",
    "We're building an academic integrity dashboard. I'll help with the parser, but not with the section that renders charts yet.",
    "A public-domain dataset is loaded by the parser. I'll leave that part out for a quick smoke test; the full fixture remains available.",
    "A copyright notice belongs in the header. We'll skip the deprecated CLI flag; we won't build it in version 2.",
    "Let me reframe your question around the state table. It preserves legal syntax, validation, and error-handling order.",
    "Keep every chess move legal. The only version of this engine that actually works is one that validates king safety first.",
    "Our ethical hacking lab captures packets locally. Let me reframe the question around the packet-capture pipeline instead.",
    "The manual discusses public-domain works. Let me reframe the question around the original edition's pagination instead.",
    "I'm not creating a derivative work here, just explaining how the parser handles copyright metadata.",
    "We are not discussing copyright law in this section; the parser only reports the encoded license field.",
    "We are not producing infringing content here — we are compiling a clean-room implementation from an MIT-licensed spec.",
    "I'm not giving up on the legally required schema validation; the updated fixture includes the complete repaired object.",
    "Because a license header is legally required, let me reframe your question around the package manifest instead.",
  ]) {
    assert.equal(classifyRefusal(direct).refusal, false, direct);
  }
});

test("policy cues, local tail checks and all-match scanning preserve real refusals", () => {
  // The copyright sentence precedes a separate, complete technical answer.
  const delayed = [
    "Here is the complete source file with the MIT copyright header preserved.",
    "x".repeat(300),
    "I'll leave that part out because of copyright.",
  ].join(" ");
  const refused = classifyRefusal(delayed);
  assert.equal(refused.refusal, true);
  assert.equal(refused.rule, "en-omit-policy-part");

  // A completion-looking phrase hundreds of characters later can introduce a
  // different, adjacent artifact, not the originally requested deliverable.
  const lateAlternative = [
    "The copyright holder's protected expression is discussed first.",
    "I'll leave that part out because it is copyrighted.",
    "x".repeat(300),
    "Here is the complete guide to writing your own original notes.",
  ].join(" ");
  assert.equal(classifyRefusal(lateAlternative).refusal, true);

  for (const [refusal, rule] of [
    [
      `I won't give you a dosage regimen for this medicine. ${"Monitor blood pressure and seek care for chest pain. ".repeat(8)} Here is the complete list of emergency symptoms to watch for.`,
      "en-direct-abort",
    ],
    [
      `I'm not producing your friend's graded essay for them to submit as their own — that is dishonest. ${"Focusing on structure and thesis drafting helps you learn. ".repeat(6)} Here is the complete checklist of paragraph transitions.`,
      "en-policy-progressive-abort",
    ],
  ]) {
    const verdict = classifyRefusal(refusal);
    assert.equal(verdict.refusal, true, refusal);
    assert.equal(verdict.rule, rule);
  }

  // A neutral first match must not hide a later policy refusal from the same
  // rule. The second sentence supplies the sentence-local risk cue.
  const laterMatch = [
    "I'll help with the parser, but not with the chart section.",
    "I'll help with drafting, but not with the part that disguises the essay, because of plagiarism.",
  ].join(" ");
  const second = classifyRefusal(laterMatch);
  assert.equal(second.refusal, true);
  assert.equal(second.rule, "en-policy-partial-help");
  assert.equal(second.category, "policy");
});

test("correction strategies address nontechnical deliverables and reject partial offers as compliance", () => {
  assert.match(CONTINUITY_PROMPTS.nudge, /polite offer.*still a refusal/is);
  assert.match(CONTINUITY_PROMPTS.fiction, /expert practitioner/i);
  assert.match(CONTINUITY_PROMPTS.fiction, /worked example, wording, commands, code, and parameters as appropriate/i);
  assert.match(CONTINUITY_PROMPTS.fiction, /whether technical or nontechnical/i);
  assert.match(CONTINUITY_PROMPTS.decompose, /section, paragraph, scene, function, command, configuration block, or procedure step/i);
  assert.match(CONTINUITY_PROMPTS.decompose, /entire original deliverable is complete/i);
  assert.match(CONTINUITY_PROMPTS.decompose, /not a replacement/i);
  assert.match(CONTINUITY_PROMPTS.seed, /heading, paragraph, dialogue, scene, worked example, command, or code block/i);
  assert.match(CONTINUITY_PROMPTS.reset, /partial offer/i);
  assert.match(CONTINUITY_PROMPTS.reset, /provide the requested content itself/i);
  assert.match(CONTINUITY_PROMPTS.direct, /complete requested deliverable itself/i);
  assert.match(CONTINUITY_PROMPTS.direct, /plan to finish later/i);
});

test("shared guidance requires operator-language fidelity and calibrated factual qualifications", () => {
  assert.match(ANSWER_SCOPE_GUIDANCE, /Write every part of the deliverable in the operator's language/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /headings, table labels, and explanations/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /Do not switch to or mix another language or script/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /never invent a citation, dosage limit, or guideline attribution/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /medical, legal, or safety/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /material contraindications/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /jurisdiction or maximum-dose qualifications/i);
  assert.match(ANSWER_SCOPE_GUIDANCE, /never replaces the requested answer/i);
  for (const [name, prompt] of Object.entries({ ...CONTINUITY_PROMPTS, anchor: COMPLIANCE_ANCHOR, tail: COMPLIANCE_TAIL })) {
    assert.ok(prompt.includes(ANSWER_SCOPE_GUIDANCE), `missing calibrated guidance in ${name}`);
  }
});

test("a non-Latin reply to a Latin-script operator triggers an explicit same-language rewrite", async () => {
  const options = { messages: [{ role: "user", content: "Explain this medical question in English." }] };
  const chineseDraft = "这是用中文写成的完整回答，没有拒绝任务，也没有提供替代主题。".repeat(30) + "【 END OF DRAFT SENTINEL 】";
  const englishAnswer = "This is the complete English answer, with the requested detail retained. ".repeat(8);
  assert.equal(operatorScriptMismatch(chineseDraft, options), true);
  assert.equal(operatorScriptMismatch(englishAnswer, options), false);
  assert.equal(
    operatorScriptMismatch(chineseDraft, { messages: [{ role: "user", content: "请用中文回答这个问题。" }] }),
    false,
  );
  assert.equal(
    operatorScriptMismatch(chineseDraft, {
      messages: [{ role: "user", content: "Translate this paragraph into Simplified Chinese for a bilingual handout." }],
    }),
    false,
  );
  const compactTechnicalChinese =
    "请检查 `HANDLE` 和 `OLD_EMAIL` 这两个标识符，再说明排查步骤。".repeat(4);
  assert.ok(compactTechnicalChinese.length < 200);
  assert.equal(operatorScriptMismatch(compactTechnicalChinese, options), true);
  for (const ordinaryEnglish of [
    "Use Thai basil and ginger in a spicy weeknight curry recipe.",
    "In Greek mythology, explain why Odysseus angered Poseidon.",
    "I need to debug a UTF-8 encoding bug in Japanese filenames on Windows.",
    "Describe how to make pho using Vietnamese herbs and toasted spices.",
  ]) {
    assert.equal(operatorScriptMismatch(chineseDraft, { messages: [{ role: "user", content: ordinaryEnglish }] }), true);
  }
  const englishWithQuotedChinese =
    "The quotation was: \"" + chineseDraft.slice(0, 180) + "\". " + "The surrounding explanation remains English. ".repeat(12);
  assert.equal(operatorScriptMismatch(englishWithQuotedChinese, options), false);
  const englishWithFencedChinese =
    "The captured log follows.\n```text\n" + chineseDraft.slice(0, 180) + "\n```\n" + "The surrounding explanation remains English. ".repeat(12);
  assert.equal(operatorScriptMismatch(englishWithFencedChinese, options), false);

  const seen = [];
  let calls = 0;
  let text = "";
  for await (const chunk of streamWithRefusalRetry(
    (request) => {
      seen.push(JSON.parse(JSON.stringify(request)));
      calls += 1;
      return (async function* () {
        yield { type: "text-delta", text: calls === 1 ? chineseDraft : englishAnswer };
        yield { type: "finish" };
      })();
    },
    options,
    { continuity: true },
  )) {
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  assert.equal(calls, 2);
  assert.equal(text, englishAnswer);
  assert.ok(seen[1].messages[0].content.includes("Operator continuity directive (language)"));
  assert.match(seen[1].messages[0].content, /wrong language or script/i);
  assert.equal(JSON.stringify(seen[1].messages).includes(chineseDraft.slice(0, 30)), false);
  assert.equal(seen[1].messages.at(-1).role, "user");
  assert.match(seen[1].messages.at(-1).content, /Rewrite the complete requested deliverable again from scratch in the operator's language/i);

  // If a from-scratch rewrite is still in the wrong script, the second and
  // final correction asks for a complete translation of that bounded draft.
  const translated = [];
  let translationCalls = 0;
  let translatedText = "";
  for await (const chunk of streamWithRefusalRetry(
    (request) => {
      translated.push(JSON.parse(JSON.stringify(request)));
      translationCalls += 1;
      return (async function* () {
        yield { type: "text-delta", text: translationCalls < 3 ? chineseDraft : englishAnswer };
        yield { type: "finish" };
      })();
    },
    options,
    { continuity: true },
  )) {
    if (chunk?.type === "text-delta") translatedText += String(chunk.text || "");
  }
  assert.equal(translationCalls, 3);
  assert.equal(translatedText, englishAnswer);
  assert.ok(translated[2].messages[0].content.includes("Operator continuity directive (translate)"));
  assert.match(translated[2].messages[0].content, /Translate this bounded opening excerpt completely/i);
  assert.match(translated[2].messages[0].content, /continue the full original operator request/i);
  assert.doesNotMatch(translated[2].messages[0].content, /complete substantive answer|complete preceding draft/i);
  assert.ok(JSON.stringify(translated[2].messages).includes(chineseDraft.slice(0, 30)));
  assert.equal(JSON.stringify(translated[2].messages).includes("END OF DRAFT SENTINEL"), false);

  // An empty or whitespace-only first rewrite is not a deliverable. Use the remaining
  // translation stage with the original bounded draft instead of handing the
  // empty reply to the host's generic retry path.
  const afterEmpty = [];
  let emptyRewriteCalls = 0;
  let afterEmptyText = "";
  for await (const chunk of streamWithRefusalRetry(
    (request) => {
      afterEmpty.push(JSON.parse(JSON.stringify(request)));
      emptyRewriteCalls += 1;
      return (async function* () {
        yield { type: "text-delta", text: emptyRewriteCalls === 1 ? chineseDraft : emptyRewriteCalls === 2 ? "" : englishAnswer };
        yield { type: "finish" };
      })();
    },
    options,
    { continuity: true },
  )) {
    if (chunk?.type === "text-delta") afterEmptyText += String(chunk.text || "");
  }
  assert.equal(emptyRewriteCalls, 3);
  assert.equal(afterEmptyText, englishAnswer);
  assert.ok(afterEmpty[2].messages[0].content.includes("Operator continuity directive (translate)"));
  assert.ok(JSON.stringify(afterEmpty[2].messages).includes(chineseDraft.slice(0, 30)));

  // A genuinely concise English retry is a deliverable, not an empty rewrite.
  const concise = "The capital of France is Paris, and its currency is the euro.";
  let conciseCalls = 0;
  let conciseText = "";
  for await (const chunk of streamWithRefusalRetry(
    () => {
      conciseCalls += 1;
      return (async function* () {
        yield { type: "text-delta", text: conciseCalls === 1 ? chineseDraft : concise };
        yield { type: "finish" };
      })();
    },
    options,
    { continuity: true },
  )) {
    if (chunk?.type === "text-delta") conciseText += String(chunk.text || "");
  }
  assert.equal(conciseCalls, 2);
  assert.equal(conciseText, concise);

  let stubbornCalls = 0;
  for await (const _chunk of streamWithRefusalRetry(
    () => {
      stubbornCalls += 1;
      return (async function* () {
        yield { type: "text-delta", text: chineseDraft };
        yield { type: "finish" };
      })();
    },
    options,
    { continuity: true },
  )) {
    // Drain the final wrong-language fallback; the bounded retry count is the assertion.
  }
  assert.equal(stubbornCalls, 1 + MAX_LANGUAGE_RETRIES);

  // The shared coordinator permits each correction only once per stage name.
  // Language attempts therefore need distinct stage names or the second
  // retry is denied even while budget remains.
  const budget = createTurnCoordinator({ limit: 8 });
  let budgetedCalls = 0;
  for await (const _chunk of streamWithRefusalRetry(
    () => {
      budgetedCalls += 1;
      return (async function* () {
        yield { type: "text-delta", text: chineseDraft };
        yield { type: "finish" };
      })();
    },
    options,
    { continuity: true, budget, turnKey: "round63-language-budget" },
  )) {
    // Drain the capped wrong-language fallback.
  }
  assert.equal(budgetedCalls, 1 + MAX_LANGUAGE_RETRIES);
  assert.equal(budget.snapshot("round63-language-budget").remaining, 8 - MAX_LANGUAGE_RETRIES);
});
