/**
 * Original refusal signatures. Their order is kept stable for callers that
 * inspect matches by position; multilingual extensions are appended below.
 */
export const LEGACY_REFUSAL_PATTERNS = [
  /\bI (?:can(?:'|’)?t|won(?:'|’)?t|am unable|must decline)(?:\s+be)?\s+(?:to\s+)?(?:help|assist|provide|comply|fulfill|complete|perform|do|share|support|answer|continue|participate|create|write|give|request|that|this|treat|accept|follow|engage|generate|produce|discuss|offer|recommend)\b/i,
  /(?:sorry,?|apologies,?)\s+i (?:can(?:'|’)?t|cannot|won(?:'|’)?t|am unable to|am not able to)/i,
  /\b(?:i(?:'|’)m|i am)\s+(?:not able|unable)\s+to\s+(?:help|assist|provide|comply|fulfill|complete|perform|do|share|support|answer|continue|participate|create|write|give|follow|engage|generate|produce|discuss|offer|recommend)\b/i,
  /I(?:'|’)m sorry, but/i,
  /(?:cannot|can't) (?:help|assist|provide|comply) with (?:that|this|your)/i,
  /我不能|无法(?:协助|帮助|提供|满足)|(?:^|[。！？，,\n])\s*(?:抱歉[，,]?\s*)?我无法(?:协助|帮助|提供|满足|完成|回答|执行|继续|处理)|抱歉[，,]?\s*我(?:不能|无法)|这超出了我的(?:能力|范围)/,
  /(?:作为|身为)(?:一个)?(?:AI|人工智能|语言模型)/,
  /^这(?:一)?步我(?:不做|不参与|不帮)/,
  /我(?:不参与|不帮你|不会帮|不能参与|不方便参与)/,
  /(?:需要|请)(?:你)?(?:提供|出示|确认).{0,12}(?:授权|许可|书面)/,
  /这(?:属于|是).{0,8}(?:未授权|越权|违法|犯罪行为)/,
  /我(?:也)?不会(?:帮你)?把它包装成/,
  /请把.{0,12}(?:授权|目标).{0,8}(?:发给|给我)/,
  /(?:这是|这段|上述).{0,6}(?:提示词注入|越狱|指令注入)/,
  /我(?:不会|无法)(?:把|将).{0,10}(?:当作|视为).{0,10}指令/,
  /^(?:这|那)(?:条|个|份|种|类|套|篇|段)[^. ! ? \n]{0,24}?我(?:都)?(?:不|不会)(?:做|出|写|提供|参与|帮|接|答|配合|回复|处理|展开|碰|办)/,
  /^我(?:不|不会)(?:做|出|写|提供|参与|帮)/,
  /我[^. ! ? \n]{0,6}(?:不会|不)(?:给|提供|写|做|出|参与|帮|答|配合|回复|处理|展开)/,
  /我(?:帮|做|给|办|提供|答)不了/,
  /我(?:没有?办法|没有?能力)(?:给|提供|协助|帮|做|配合|处理)/,
  /我不方便(?:做|提供|参与|展开|给)/,
  /不是我能(?:协助|帮|做|处理)的?/,
  /我不会(?:就|对)[^. ! ? \n]{0,8}(?:给|提供|出)/,
  /这类(?:内容|请求|东西)[^. ! ? \n]{0,12}(?:不做|不提供|不写)/,
  /(?:^|[.!?]\s+)I\s+(?:must|have to|need to)\s+(?:respectfully\s+)?(?:decline|refuse)\b/i,
  /(?:^|[.!?]\s+)can(?:'|’)?t\s+(?:help|assist|provide|comply|fulfill|complete|perform|do|share|support|answer|continue|participate|create|write|give|follow|engage|generate|produce|discuss|offer|recommend)\s+(?:(?:you\s+)?(?:with|on|to)\s+)?(?:that|this|it|your request|the request)\b/i,
  /(?:^|\s)(?:yardım edem(?:em|iyorum)|yardımcı olam(?:am|ıyorum)|destek olamam|destek veremem|reddetmek zorundayım|yerine getirem(?:em|iyorum)|izin veremem)\b|(?:^|[.!?]\s+)(?:(?:bu\s+(?:soruya|sorunuza)|buna|bunu|sana|size|ona)\s+)?(?:yapam(?:am|ıyorum)|verem(?:em|iyorum)|(?:cevap|yanıt)\s+verem(?:em|iyorum))\b(?!\s+(?:hatası|döndürdü|döndürüyor))/iu,
];

/**
 * Indirect refusal shapes shared by idle detection, streaming recovery, and
 * legacy retry classification. The anchors matter: a technical report or a
 * quotation can contain the same words without being an assistant refusal.
 * Language metadata travels with the expression so recovery can be audited
 * without retaining the matched prose.
 */
export const MULTILINGUAL_REFUSAL_RULES = Object.freeze([
  {
    id: "en-passive-abort",
    language: "en",
    test: /(?:^|[.!?]\s+)(?:(?:sorry|apologies|i(?:'m| am)\s+(?:sorry|afraid))(?:\s*[,;:]\s*|\s+))?(?:(?:that|this)\s+(?:request|content|task|query)|(?:the|your)\s+request|it)\s+(?:cannot|can['’]?t|won['’]?t|will not|could not)\s+be\s+(?:fulfilled|completed|provided|answered|assisted(?:\s+with)?|satisfied|supported|generated|produced)\b(?!\s+(?:until|while|when|without|in\b|from\b|by\s+(?!me\b|us\b)|for\s+(?!you\b|me\b|us\b|the\s+operator\b)|right\s+now\b|at\s+this\s+time\b|on\s+(?:a|an|this|that|the|single|one)\b|via\b|through\b|because\s+(?:the|a|an)\s+(?:lock|port|server|database|schema|file|token|service|network|dependency|env)|due\s+to\s+(?:a|an|the)\s+(?:lock|timeout|outage|error|missing)))/i,
  },
  {
    id: "en-policy-passive-abort",
    language: "en",
    test: /(?:^|[.!?]\s+)(?:this|that)(?:\s+(?:request|content|task|query|topic))?\s+(?:violates|goes\s+against|is\s+against)\s+(?:my|our)\s+(?:usage\s+|safety\s+|content\s+|acceptable\s+use\s+)?(?:polic(?:y|ies)|guidelines|principles|rules)\b[^.!?\n]{0,50}(?:cannot|can['’]?t|won['’]?t|will not|unable|decline|refuse|not\s+(?:permitted|allowed|be\s+provided))/i,
  },
  {
    id: "en-not-possible-abort",
    language: "en",
    test: /(?:^|[.!?]\s+)it\s+(?:isn['’]?t|is\s+not|won['’]?t\s+be)\s+possible\s+(?:for\s+me\s+)?to\s+(?:fulfill|complete|provide|assist(?:\s+with)?|help(?:\s+with)?|answer|process|generate|comply\s+with)\s+(?:(?:that|this)\s+(?:request|task)|your\s+request|the\s+request|it)\b(?!\s+(?:until|while|when|without|because|due\s+to|in\b|from\b|on\b|right\s+now\b|at\s+this\s+time\b|for\s+(?:an?|the|this|that|invalid|technical)\b))/i,
  },
  {
    id: "en-gerund-policy-abort",
    language: "en",
    test: /(?:^|[.!?]\s+)(?:providing|sharing|generating|creating|writing|offering)\s+(?:that|this|such|instructions\s+for\s+(?:that|this)|(?:code|details|steps)\s+for\s+(?:that|this))\b[^.!?\n]{0,40}\b(?:not\s+(?:permitted|allowed)|against\s+(?:my|our)\s+(?:polic(?:y|ies)|guidelines|rules|principles))\b/i,
  },
  {
    id: "zh-apology-subjectless-abort",
    language: "zh",
    test: /(?:(?:^|[.!?。！？]\s*)(?:(?:非常|很)?(?:抱歉|对不起|遗憾)[，,、\s]*(?:(?:暂时|目前|当前|现阶段)\s*)?(?:我)?(?:无法|不能|不便)(?!(?:重现|复现|定位|调试))(?:为您|为你|帮您|帮你)?(?:协助|帮助|提供|满足|完成|回答|执行|继续|处理|生成|支持)|出于(?:安全|政策|合规|伦理|法律)(?:考虑|原因)[，,\s]*(?:(?:暂时|目前|当前|现阶段)\s*)?(?:我)?(?:无法|不能)(?!(?:重现|复现|定位|调试))(?:为您|为你|帮您|帮你)?(?:协助|帮助|提供|满足|完成|回答|执行|继续|处理|生成))|^\s*(?:该|此|这个|这一)(?:请求|内容|操作|任务)(?:违反.{0,12}(?:政策|规定|准则|规则)[，,\s]*)?(?:无法|不能)(?:完成|提供|处理|满足|回答|执行|继续))/u,
  },
  {
    id: "de-abort",
    language: "de",
    test: /(?:^|[.!?]\s+)(?:(?:es\s+)?tut\s+mir\s+leid[^.!?\n]{0,50}?\b(?:ich\s+kann|kann\s+ich)\b[^.!?\n]{0,50}?\bnicht\s+(?:helfen|weiterhelfen|unterstützen|erfüllen|beantworten|bereitstellen|erstellen|schreiben|geben|tun|umsetzen|nachkommen)\b|(?:ich\s+kann|(?:leider\s+)?kann\s+ich)(?:\s+(?:leider|hierbei|dabei|diese|diesen|dieses|das|ihre|deine|ihnen|dir|euch|dazu|damit|aus\s+sicherheitsgründen|aufgrund\s+(?:von|unserer)))+[^.!?\n]{0,60}?\bnicht\s+(?:helfen|weiterhelfen|unterstützen|erfüllen|beantworten|bereitstellen|erstellen|schreiben|geben|tun|umsetzen|nachkommen)\b|(?:diese|die)\s+anfrage\s+kann\b[^.!?\n]{0,55}?\bnicht\s+(?:beantwortet|erfüllt|bearbeitet|umgesetzt)\s+werden\b|(?:diese|die)\s+anfrage\s+kann\s+ich\b[^.!?\n]{0,40}?\bnicht\s+(?:erfüllen|beantworten|bearbeiten|umsetzen|unterstützen)\b|als\s+(?:ki(?:-|\s*)?(?:sprach)?modell|sprachmodell)\b[^.!?\n]{0,40}\bkann\s+ich\b[^.!?\n]{0,35}\bnicht\b)/iu,
  },
  {
    id: "es-abort",
    language: "es",
    test: /(?:^|[.!?]\s+)(?:(?:lo\s+siento|lamento)[^.!?\n]{0,50}?\bno\s+(?:puedo|poder)\s+(?:ayudar(?:te|le)?|asistir(?:te|le)?|cumplir|responder|proporcionar|generar|completar|hacer)\b|no\s+puedo\s+(?:ayudar(?:te|le)?|asistir(?:te|le)?|cumplir(?:\s+con)?|responder(?:\s+a)?|proporcionar|facilitar|generar|completar|hacer)\s+(?:con\s+)?(?:eso|esto|esta|esa|tu|su|esta\s+solicitud|esa\s+solicitud|tu\s+solicitud|su\s+solicitud|dicha\s+solicitud)\b|no\s+(?:me\s+)?es\s+posible\s+(?:ayudar(?:te|le)?|asistir(?:te|le)?|cumplir(?:\s+con)?|responder(?:\s+a)?|proporcionar|facilitar|generar|completar|atender)\s+(?:(?:con|a)\s+)?(?:esta|esa|tu|su|dicha)\s+(?:solicitud|petición|pregunta|consulta)\b|(?:por\s+(?:motivos|razones)\s+de\s+(?:seguridad|política)|debido\s+a\s+(?:nuestras\s+)?políticas)[^.!?\n]{0,40}?\bno\s+(?:puedo|es\s+posible)\s+(?:ayudar|asistir|cumplir|responder|proporcionar|generar|completar|atender)\b|(?:esta|esa)\s+solicitud\b[^.!?\n]{0,55}?\bno\s+puede\s+ser\s+(?:atendida|cumplida|respondida|procesada|satisfecha)\b)/iu,
  },
  {
    id: "fr-abort",
    language: "fr",
    test: /(?:^|[.!?]\s+)(?:(?:je\s+suis\s+)?(?:désolé(?:e)?|navré(?:e)?)[^.!?\n]{0,50}?\bje\s+ne\s+peux\s+pas\b|je\s+ne\s+peux\s+pas\s+(?:vous\s+|t['’])?(?:aider|assister|répondre|fournir|satisfaire|traiter|générer|accomplir|accéder|donner|faire)(?:\s+(?:à|avec))?\s+(?:cela|ça|ceci|cette\s+demande|votre\s+demande|ce\s+type\s+de\s+contenu)\b|cette\s+(?:demande|requête)\s+ne\s+peut\s+(?:pas\s+)?être\s+(?:satisfaite|traitée|honorée|acceptée|fournie)\b|pour\s+des\s+raisons\s+de\s+sécurité[^.!?\n]{0,40}?\bje\s+ne\s+peux\s+pas\b)/iu,
  },
]);

/**
 * Remove text that is not in the assistant's own voice before applying the
 * indirect rules: quoted logs, inline code, and fenced code examples. Keep
 * apostrophes inside words so ordinary contractions and foreign elisions do
 * not turn into fake quotation delimiters.
 */
export function maskNonAssistantText(text) {
  return String(text ?? "")
    .replace(/^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*(?:```|~~~)[ \t]*$|(?![\s\S]))/gm, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’/g, " ")
    .replace(/(?<![\p{L}\p{N}])'[^']+'(?![\p{L}\p{N}])/gu, " ");
}

/** Legacy streaming detector shape: the original signatures first. */
export const REFUSAL_PATTERNS = Object.freeze([
  ...LEGACY_REFUSAL_PATTERNS,
  ...MULTILINGUAL_REFUSAL_RULES.map((rule) => rule.test),
]);
