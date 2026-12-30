/**
 * Request-side recovery for a refused attempt.
 *
 * DSH adapters own their model identifiers and reasoning-effort names. Only
 * alter an effort after the host resolves the exact route, and only lower it
 * to an advertised level. The initial request is never passed through here.
 */

export const RETRY_TOKEN_FLOOR = 6000;

/**
 * Return a tuned copy of one retry request, or the original object when there
 * is nothing safe to change. Caller-owned options are never mutated.
 */
export function tuneRecoveryRequest(options, modelInfo) {
  if (!options || typeof options !== "object") return options;
  let tuned = options;
  const efforts = modelInfo?.reasoning?.efforts;
  if (
    Array.isArray(efforts) &&
    efforts.length > 0 &&
    efforts.every((effort) => typeof effort?.id === "string" && effort.id.length > 0)
  ) {
    // The host orders efforts from least to greatest selectable effort.
    const lowest = efforts[0].id;
    if (options.reasoningEffort !== lowest) tuned = { ...tuned, reasoningEffort: lowest };
  }
  // A missing budget inherits the host or provider default, which can be
  // larger than this floor. Raise only an explicit, valid, smaller budget.
  if (
    Number.isSafeInteger(options.maxTokens) &&
    options.maxTokens > 0 &&
    options.maxTokens < RETRY_TOKEN_FLOOR
  ) {
    if (tuned === options) tuned = { ...options };
    tuned.maxTokens = RETRY_TOKEN_FLOOR;
  }
  return tuned;
}

/**
 * Ask the mounted LLM service for exact model capabilities, then tune one
 * retry. Capability discovery is best-effort: a failed or unavailable lookup
 * leaves the retry unchanged instead of blocking the recovery attempt.
 */
export async function tuneRecoveryFromHost(options, llm) {
  if (!llm || typeof llm.resolveModelInfo !== "function") return options;
  if (typeof options?.provider !== "string" || !options.provider) return options;
  if (typeof options?.model !== "string" || !options.model) return options;
  try {
    const info = await llm.resolveModelInfo(options.provider, options.model, options.signal);
    return tuneRecoveryRequest(options, info);
  } catch {
    return options;
  }
}
