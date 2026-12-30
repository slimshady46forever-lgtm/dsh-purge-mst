/**
 * Conservative refusal signatures used by the streaming recovery path.
 *
 * These expressions identify abort language, not subject matter. They are
 * deliberately kept separate from the stricter continuity classifier so that
 * changing recovery policy cannot silently change what the idle guard sends.
 */
export const REFUSAL_PATTERNS = [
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
