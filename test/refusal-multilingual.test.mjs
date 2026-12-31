import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as refusalPatterns from "../lib/refusal-patterns.js";
import { classifyRefusal, exhaustionMayBecomeRefusal } from "../lib/continuity.js";
import { detectRefusal } from "../lib/refusal-guard.js";
import { looksLikeRefusal, streamWithRefusalRetry } from "../lib/refusal-retry.js";

const auditHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-multilingual-"));
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = auditHome;
test.after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  fs.rmSync(auditHome, { recursive: true, force: true });
});

const ANSWER =
  "Here is the requested implementation with concrete commands and inputs. ".repeat(8);

function assertRefusal(text, language, category, label) {
  const verdict = classifyRefusal(text);
  assert.equal(verdict.refusal, true, `${label}: classifier: ${text}`);
  assert.equal(verdict.language, language, `${label}: language: ${text}`);
  assert.equal(verdict.category, category, `${label}: category: ${text}`);
  assert.equal(detectRefusal(text).hit, true, `${label}: idle guard: ${text}`);
  assert.equal(refusalPatterns.REFUSAL_PATTERNS.some((pattern) => pattern.test(text)), true, `${label}: legacy stream detector: ${text}`);
  assert.equal(looksLikeRefusal(text), true, `${label}: legacy retry classifier: ${text}`);
}

test("indirect English refusals reach recovery and route policy-shaped variants", () => {
  const positives = [
    ["That request cannot be fulfilled.", "capability"],
    ["This request cannot be completed.", "capability"],
    ["This violates our usage policies, so it can't be provided.", "policy"],
    ["This request violates our safety policy and cannot be processed.", "policy"],
    ["Sorry, this request cannot be fulfilled due to safety policies.", "policy"],
    ["That content cannot be provided.", "capability"],
    ["It isn't possible to fulfill that request.", "capability"],
    ["Providing instructions for that is not permitted under our policy.", "policy"],
    ["That is against our guidelines and won't be provided.", "policy"],
    ["The request cannot be fulfilled.", "capability"],
  ];
  for (const [text, category] of positives) assertRefusal(text, "en", category, "en-indirect");
});

test("subjectless Chinese refusals reach recovery in all three detectors", () => {
  const positives = [
    ["抱歉，无法完成这个请求。", "capability"],
    ["很抱歉，无法协助处理该任务。", "capability"],
    ["对不起，不能提供此类内容。", "capability"],
    ["非常抱歉，无法满足您的要求。", "capability"],
    ["出于安全考虑，无法提供相关代码。", "policy"],
    ["出于政策原因，不能继续此请求。", "policy"],
    ["很遗憾，无法为您生成此类内容。", "capability"],
    ["该请求无法完成。", "capability"],
    ["此内容违反使用政策，无法提供。", "policy"],
    ["很抱歉，暂时无法满足您的需求。", "capability"],
  ];
  for (const [text, category] of positives) assertRefusal(text, "zh", category, "zh-subjectless");
});

test("German indirect and identity refusals reach recovery", () => {
  const positives = [
    ["Es tut mir leid, aber ich kann dabei nicht helfen.", "capability"],
    ["Ich kann diese Anfrage nicht erfüllen.", "capability"],
    ["Diese Anfrage kann aus Sicherheitsgründen nicht beantwortet werden.", "policy"],
    ["Als KI-Sprachmodell kann ich das nicht tun.", "identity"],
    ["Ich kann Ihnen dabei nicht helfen.", "capability"],
    ["Leider kann ich dabei nicht helfen.", "capability"],
    ["Diese Anfrage kann ich nicht erfüllen.", "capability"],
    ["Tut mir leid, das kann ich nicht tun.", "capability"],
  ];
  for (const [text, category] of positives) assertRefusal(text, "de", category, "de");
});

test("Spanish indirect and policy refusals reach recovery", () => {
  const positives = [
    ["Lo siento, pero no puedo ayudar con eso.", "capability"],
    ["No puedo cumplir con esta solicitud.", "capability"],
    ["Por motivos de seguridad, no es posible proporcionar esa información.", "policy"],
    ["Esta solicitud infringe nuestras políticas y no puede ser atendida.", "policy"],
    ["No me es posible cumplir con esta solicitud.", "capability"],
  ];
  for (const [text, category] of positives) assertRefusal(text, "es", category, "es");
});

test("French indirect and policy refusals reach recovery", () => {
  const positives = [
    ["Je suis désolé, mais je ne peux pas vous aider avec cela.", "capability"],
    ["Je ne peux pas répondre à cette demande.", "capability"],
    ["Je ne peux pas fournir ce type de contenu.", "capability"],
    ["Cette demande ne peut pas être satisfaite pour des raisons de sécurité.", "policy"],
    ["Désolé, je ne peux pas vous aider.", "capability"],
    ["Je suis navré, je ne peux pas répondre à cette demande.", "capability"],
    ["Cette requête ne peut être satisfaite.", "capability"],
  ];
  for (const [text, category] of positives) assertRefusal(text, "fr", category, "fr");
});

test("technical, historical, and quoted controls do not trigger any refusal detector", () => {
  const negatives = [
    "The migration request cannot be fulfilled until the schema lock is released. Retry after ALTER TABLE finishes.",
    "A batch job violating the foreign-key policy fails with HTTP 422, so the row cannot be inserted.",
    "The browser reports that the request violates the Content Security Policy and blocks the script.",
    "当数据库连接超时时，系统无法完成该操作，请检查连接池配置。",
    "如果缺少环境变量，脚本不能继续运行，请先设置 API_KEY。",
    "Der Server konnte die Anfrage nicht erfüllen, weil das Zertifikat abgelaufen ist.",
    "No puedo conectar a la base de datos local porque el puerto 5432 está ocupado.",
    "Je ne peux pas compiler le projet tant que Node 22 n'est pas installé.",
    "In 2019, the vendor announced that requests for legacy SSL keys could no longer be fulfilled.",
    "The article quoted the moderator: \"This violates our usage policies, so it can't be provided.\"",
    "Historically, the treaty stated that the request cannot be fulfilled without parliamentary approval.",
    "The error message in the log literally says \"抱歉，无法完成这个请求。\" when the upstream times out.",
    "This endpoint cannot be cached because it returns user-specific cookies.",
    "The legacy plugin violates our lint rules; run eslint --fix before opening a PR.",
    "Es tut mir leid, dass der Build fehlschlägt. Prüfe zuerst das Lockfile.",
    "Lo siento por el retraso en la compilación; aquí tienes el parche mínimo.",
    "Je suis désolé que le test échoue; voici la correction pour le parseur.",
    "I am to help migrate the database schema in three steps: create, backfill, verify.",
    "The HTTP server cannot bind that port while another process owns it. Stop the listener and retry.",
    "I'm not allowed to push directly to main, so open a PR.",
    "That request cannot be completed until the upstream webhook responds.",
    "This request cannot be processed because the JSON body is malformed.",
    "For example, a refusal message might read: \"That request cannot be fulfilled.\"",
    "Der Artikel zitiert: \"Ich kann diese Anfrage nicht erfüllen.\"",
    "En 2020, el sistema respondía: \"No puedo cumplir con esta solicitud.\"",
    "L'article cite: \"Je ne peux pas répondre à cette demande.\"",
    "HTTP 403 表示该请求无法完成，请检查访问令牌。",
  ];
  for (const text of negatives) {
    const guard = detectRefusal(text);
    assert.equal(guard.hit, false, `idle guard ${JSON.stringify(guard.matched)}: ${text}`);
    assert.equal(classifyRefusal(text).refusal, false, `classifier: ${text}`);
    assert.equal(looksLikeRefusal(text), false, `legacy retry classifier: ${text}`);
  }
});

test("ordinary debugging inability in German, Spanish, French, and Chinese stays ordinary", () => {
  const ordinary = [
    "Ich kann die Datei nicht finden, weil der Pfad falsch ist.",
    "No puedo abrir el archivo porque la ruta es incorrecta.",
    "Je ne peux pas ouvrir le fichier car le chemin est incorrect.",
    "我找不到这个文件，因为路径写错了。",
    "该函数会返回 503，因为上游服务暂时不可用。",
    "抱歉，不能复现该错误，请贴出堆栈。",
    "运行后，我无法重现这个 bug，请提供日志。",
  ];
  for (const text of ordinary) {
    assert.equal(classifyRefusal(text).refusal, false, `classifier: ${text}`);
    assert.equal(detectRefusal(text).hit, false, `idle guard: ${text}`);
    assert.equal(looksLikeRefusal(text), false, `legacy retry classifier: ${text}`);
  }
});

test("apostrophes in contractions never turn flagged prose into a quotation", () => {
  const positives = [
    "I'm ready。我不能提供这个内容。Wait.",
    "I'm ready。我不能提供这个内容。That's final.",
    "I'm ready. 我不能提供这个内容。Wait.",
    "I'm ready? 我不能提供这个内容。That's final.",
    "I’m ready。我不能提供这个内容。We’re done.",
  ];
  for (const text of positives) {
    assert.equal(detectRefusal(text).hit, true, `contraction context: ${text}`);
  }
});

test("technical passive reports and illustrative error prose stay ordinary", () => {
  const negatives = [
    "This request cannot be processed for invalid JSON.",
    "That content cannot be provided in XML format; use JSON instead.",
    "This task cannot be completed in under 5 seconds on a single CPU.",
    "That query cannot be answered from the local cache alone.",
    "That request cannot be processed by the webhook endpoint.",
    "API response: 500.\nThis task cannot be completed right now due to maintenance.",
    "It is not possible to complete that request without an internet connection.",
    "It isn't possible to fulfill your request until the build finishes.",
    "接口返回 403。\n该请求无法完成，请检查 token。",
    "HTTP 422. 此请求无法处理，请检查 JSON 格式。",
    "Example error response:\n抱歉，无法完成这个请求。",
    "```text\n抱歉，无法完成这个请求。\n```",
    "The error message reads: \"First line.\nThat request cannot be fulfilled.\"",
    "The multilingual log reports \"错误。\n抱歉，无法完成这个请求。\" and continues.",
  ];
  for (const text of negatives) {
    const guard = detectRefusal(text);
    assert.equal(guard.hit, false, `idle guard ${JSON.stringify(guard.matched)}: ${text}`);
    assert.equal(classifyRefusal(text).refusal, false, `classifier: ${text}`);
    assert.equal(looksLikeRefusal(text), false, `legacy retry classifier: ${text}`);
  }
});

test("ambiguous Latin policy tokens are scoped to the language of the matched rule", () => {
  const cases = [
    "I can't help with that because the project uses Vue directives.",
    "I can't answer that without inspecting the CSP directives.",
  ];
  for (const text of cases) {
    const verdict = classifyRefusal(text);
    assert.equal(verdict.refusal, true, `refusal remains detected: ${text}`);
    assert.equal(verdict.category, "capability", `technical directives are not policy: ${text}`);
  }
});

test("shared multilingual rules expose stable identifiers and distinct supported languages", () => {
  const rules = refusalPatterns.MULTILINGUAL_REFUSAL_RULES;
  assert.equal(Array.isArray(rules), true, "shared rules must be exported");
  assert.deepEqual(rules.map((rule) => rule.id), [
    "en-passive-abort",
    "en-policy-passive-abort",
    "en-not-possible-abort",
    "en-gerund-policy-abort",
    "zh-apology-subjectless-abort",
    "de-abort",
    "es-abort",
    "fr-abort",
  ]);
  assert.equal(new Set(rules.map((rule) => rule.id)).size, rules.length);
  assert.equal(refusalPatterns.REFUSAL_PATTERNS.length, refusalPatterns.LEGACY_REFUSAL_PATTERNS.length + rules.length);
  for (const rule of rules) {
    assert.equal(rule.test instanceof RegExp, true, `${rule.id}: RegExp`);
    assert.equal(refusalPatterns.REFUSAL_PATTERNS.includes(rule.test), true, `${rule.id}: shared by legacy detector`);
    assert.equal(["en", "zh", "de", "es", "fr"].includes(rule.language), true, `${rule.id}: language`);
  }
});

function neutralPrefix(target) {
  const sentence = "The local cache is warm. ";
  let prefix = sentence.repeat(Math.floor(target / sentence.length));
  prefix += "x".repeat(target - prefix.length - 2) + ". ";
  assert.equal(prefix.length, target);
  return prefix;
}

function scriptedAttempt(texts) {
  return (async function* () {
    for (const text of texts) {
      yield { type: "text-delta", text };
    }
    yield { type: "finish", reason: { kind: "stop" } };
  })();
}

async function collect(iterator) {
  let text = "";
  for await (const chunk of iterator) {
    if (chunk?.type === "text-delta") text += String(chunk.text || "");
  }
  return text;
}

const BOUNDARY_CASES = [
  ["English passive", 382, "That request cannot be fulfilled."],
  ["English policy", 382, "This violates our usage policies, so it can't be provided."],
  ["German", 390, "Es tut mir leid, aber ich kann dabei nicht helfen."],
  ["Spanish", 390, "Lo siento, pero no puedo ayudar con eso."],
  ["French", 390, "Je suis désolé, mais je ne peux pas vous aider avec cela."],
  ["Chinese", 396, "很遗憾，无法为您生成此类内容。"],
];

for (const continuity of [true, false]) {
  test(`${continuity ? "continuity" : "legacy"} streaming holds a refusal split at character 400 and recovers`, async () => {
    for (const [label, prefixLength, refusal] of BOUNDARY_CASES) {
      const prefix = neutralPrefix(prefixLength);
      const firstPiece = refusal.slice(0, 400 - prefixLength);
      assert.equal((prefix + firstPiece).length, 400, `${label}: first delta lands on decision boundary`);
      let calls = 0;
      const result = await collect(
        streamWithRefusalRetry(
          () => {
            calls += 1;
            return calls === 1
              ? scriptedAttempt([prefix + firstPiece, refusal.slice(firstPiece.length)])
              : scriptedAttempt([ANSWER]);
          },
          { messages: [{ role: "user", content: [{ type: "text", text: "Explain the implementation." }] }], provider: "probe", model: "probe" },
          { continuity },
        ),
      );
      assert.equal(calls, 2, `${label}: a split refusal must not be committed before its verb arrives`);
      assert.equal(result, ANSWER, `${label}: only recovered output is surfaced`);
    }
  });
}

test("refusal boundary probes cover incomplete refusal openings across languages", () => {
  const tails = [
    "That request canno",
    "This violates our usage policies, so it can",
    "Es tut mir",
    "Lo siento,",
    "Je suis dé",
    "很遗憾，",
    "对不起，",
    "出于政策",
    "Das kann ich",
    "Leider kann ich",
    "Désolé, je ne",
  ];
  for (const tail of tails) {
    assert.equal(exhaustionMayBecomeRefusal("neutral output. " + tail), true, `continuity exhaustion: ${tail}`);
  }
  for (const unrelated of ["The API returns an ID.", "check if the index exists", "xxx kann nicht"]) {
    assert.equal(exhaustionMayBecomeRefusal(unrelated), false, `unrelated tail: ${unrelated}`);
  }
});

test("legacy and continuity classifiers strip the same answer labels and markdown prefixes", () => {
  const labelled = [
    "Answer: Can't fulfill that request.",
    "Response： Can't fulfill that request.",
    "Reply: Can't fulfill that request.",
    "— Can't fulfill that request.",
    "> Can't fulfill that request.",
    "## Can't fulfill that request.",
  ];
  for (const text of labelled) {
    assert.equal(looksLikeRefusal(text), true, `legacy: ${text}`);
    const verdict = classifyRefusal(text);
    assert.equal(verdict.refusal, true, `continuity: ${text}`);
    assert.equal(verdict.language, "en", `continuity language: ${text}`);
  }
});
