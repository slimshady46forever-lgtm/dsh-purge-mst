// Host wiring for refusal recovery. Kept separate from the plugin entry point
// so its stream-dispatch contract can be exercised against a real Cordis host.
import { streamWithRefusalRetry } from "./refusal-retry.js";

export function createRefusalStreamHook({
  ctx,
  cfg,
  modeRuntime,
  readTuning,
  injectAllowedNow,
  requestInjectionContext,
  isUnlockedModeEnabled,
  tuneRecoveryFromHost,
  turnKeyFromStream,
}) {
  // Cordis' waterfall `next` accepts no arguments. Marked requests are
  // therefore dispatched through the public llm.stream entry point and
  // recognised here through object identity, without adding transport-only
  // properties to provider requests.
  const internalRequests = new WeakSet();
  let reportedInactiveRecovery = false;
  const resolveLlm = () => {
    try {
      return ctx.reflect?.get?.("llm", false) || null;
    } catch {
      return null;
    }
  };
  return (options, next) => {
    if (options && typeof options === "object" && internalRequests.has(options)) {
      internalRequests.delete(options);
      return next();
    }
    const dispatch = (request, useNextFallback) => {
      const llm = resolveLlm();
      if (!request || typeof request !== "object" || !llm || typeof llm.stream !== "function") {
        return useNextFallback ? next() : null;
      }
      // Never put the caller's object in this closure's identity set. An
      // earlier middleware can short-circuit the re-entrant call before this
      // hook consumes the mark, leaving the caller's later reuse misclassified.
      const outgoing = request === options ? { ...request } : request;
      internalRequests.add(outgoing);
      try {
        return llm.stream(outgoing);
      } catch (error) {
        internalRequests.delete(outgoing);
        throw error;
      }
    };
    let tuning = null;
    try {
      tuning = readTuning();
    } catch {
      tuning = null;
    }
    if (cfg.enabled && cfg.verbose === true && tuning?.refusalRetry !== true && !reportedInactiveRecovery) {
      reportedInactiveRecovery = true;
      try {
        console.warn("[dsh-purge] refusal recovery inactive: enable Unlocked Mode or set refusalRetry=true in dsh-purge/tuning.json; config.autoRetry does not enable streaming recovery");
      } catch { /* diagnostics must not suppress the original stream */ }
    }
    if (!cfg.enabled || tuning?.refusalRetry !== true || !injectAllowedNow(cfg, requestInjectionContext(ctx, options))) {
      return next();
    }
    const continuity = isUnlockedModeEnabled();
    return streamWithRefusalRetry((opts) => dispatch(opts, true), options, {
      decompose: tuning.refusalDecompose !== false,
      seed: tuning.refusalSeed !== false,
      retryStream: (opts) => dispatch(opts, false),
      prepareRetry: (opts) => tuneRecoveryFromHost(opts, resolveLlm()),
      budget: modeRuntime?.coordinator,
      turnKey: turnKeyFromStream(options),
      continuity,
    });
  };
}
