import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const DEFAULT_CONTINUE_RETRY = Object.freeze({
  autoRetry: true,
  retryMax: 3,
  // [dsh-purge] One root cause of an instantly-rejected second turn: the 280ms auto-resume after idle races the user’s submit.
  // Turn auto-resume off and keep only autoRetry (automatic retry on request errors).
  autoContinue: false,
  continueMax: 3,
  continueText: "Continue",
});

function normalizeSessionId(value) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim();
  return "";
}

/** Same precedence as the shared turn budget: a real session ID outranks a message, event or agent ID. */
function sessionIdOf(source) {
  if (typeof source === "string" || typeof source === "number") return normalizeSessionId(source);
  const candidates = [
    source?.sessionId,
    source?.session?.id,
    source?.data?.sessionId,
    source?.agent?.sessionId,
    source?.agent?.session?.id,
    source?.agent?.id,
    source?.id,
    source?.turnId,
  ];
  for (const value of candidates) {
    const id = normalizeSessionId(value);
    if (id) return id;
  }
  return "";
}

const PERMANENT_CODES = new Set([
  "AUTH",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "INVALID",
  "INVALID_REQUEST",
  "QUOTA",
  "ACCOUNT_QUOTA",
  "BILLING",
  "MODEL_NOT_FOUND",
  "CONTEXT_OVERFLOW",
  "CONTEXT_LENGTH",
  "CONTEXT_WINDOW_EXCEEDED",
  "CONTENT_REFUSED",
  "NO_ADAPTER",
  "MISSING_CREDENTIAL",
  "INVALID_CREDENTIAL",
]);

/** Official already retried these; a new "Continue" turn cannot clear them. */
const NO_CONTINUE_CODES = new Set([
  ...PERMANENT_CODES,
  "RATE_LIMIT",
  "TRANSPORT",
]);

const ABNORMAL_KINDS = new Set(["error", "aborted", "interrupted", "max-tokens"]);

export function clampCount(value, fallback = 3) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(20, Math.trunc(n)));
}

export function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const retryMax = clampCount(src.retryMax, DEFAULT_CONTINUE_RETRY.retryMax);
  const continueMax = clampCount(src.continueMax, DEFAULT_CONTINUE_RETRY.continueMax);
  const text = typeof src.continueText === "string" ? src.continueText.trim() : "";
  return {
    autoRetry: src.autoRetry !== false && retryMax > 0,
    retryMax,
    autoContinue: src.autoContinue !== false && continueMax > 0,
    continueMax,
    continueText: text || DEFAULT_CONTINUE_RETRY.continueText,
  };
}

export function settingsPath(dshHome) {
  return path.join(dshHome, "dsh-purge", "continue-retry.json");
}

export function loadSettings(dshHome) {
  const fp = settingsPath(dshHome);
  try {
    if (!fs.existsSync(fp)) return {};
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function mergeConfig(pluginCfg, saved) {
  return normalizeConfig({ ...DEFAULT_CONTINUE_RETRY, ...pluginCfg, ...saved });
}

export function lastTurnEnd(events) {
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (event?.type === "turn/end") return event;
  }
  return null;
}

export function isUserAbort(reason) {
  if (!reason || reason.kind !== "aborted") return false;
  const cause = reason.reason;
  if (cause === "user" || cause === "cancel") return true;
  if (cause && typeof cause === "object") {
    return cause.kind === "user" || cause.kind === "cancel";
  }
  return false;
}

export function isAbnormalReason(reason) {
  return Boolean(reason && ABNORMAL_KINDS.has(reason.kind));
}

export function failureCodeOf(reason) {
  const raw = reason?.error?.code ?? reason?.failure?.code ?? reason?.code;
  return String(raw || "").toUpperCase();
}

export function shouldAutoContinue(reason) {
  if (!isAbnormalReason(reason) || isUserAbort(reason)) return false;
  const code = failureCodeOf(reason);
  return !code || !NO_CONTINUE_CODES.has(code);
}

export function isPermanentFailure(code) {
  return PERMANENT_CODES.has(String(code || "").toUpperCase());
}

export function shouldAutoRetry(failure, signal) {
  if (signal?.aborted) return false;
  return !isPermanentFailure(failure?.code);
}

/**
 * A reasoning-only `stop` is not a delivered answer. Report it through the
 * Host's existing EMPTY_RESPONSE retry policy before it can complete the turn.
 * Stream incrementally and retain usage, diagnostics, and every real output.
 */
export async function* requireResponseOutput(stream, signal, hasTools = true) {
  let output = false;
  const suppressed = new Set();
  const toolFinishes = new Set(["tool-calls", "tool_calls", "tool-use"]);
  for await (const chunk of stream) {
    if (!hasTools && chunk.type === "block-start" && chunk.index != null) {
      if ((chunk.blockType ?? chunk.block?.type) === "tool-call") suppressed.add(chunk.index);
      else suppressed.delete(chunk.index);
    }
    if (chunk.type === "text-delta" && String(chunk.text || "").trim()) output = true;
    if (chunk.type === "block-end") {
      const block = chunk.block;
      if (block?.type === "text" && String(block.text || "").trim()) output = true;
      if ((hasTools !== false && block?.type === "tool-call") || block?.type === "image" || block?.type === "file") {
        output = true;
      }
    }
    if (
      hasTools !== false &&
      (chunk.type === "tool-call" ||
        chunk.type === "tool-call-delta" ||
        chunk.type === "tool-call-start" ||
        chunk.type === "tool-call-end")
    ) {
      output = true;
    }
    if (
      hasTools === false &&
      (chunk.blockType === "tool-call" ||
        (chunk.type?.startsWith("block-") && suppressed.has(chunk.index)) ||
        chunk.type === "tool-call" ||
        chunk.type === "tool-call-delta" ||
        chunk.type === "tool-call-start" ||
        chunk.type === "tool-call-end" ||
        ((chunk.type === "block-start" || chunk.type === "block-delta" || chunk.type === "block-end") &&
          chunk.block?.type === "tool-call"))
    ) {
      if (chunk.type === "block-end") suppressed.delete(chunk.index);
      continue;
    }
    if (!hasTools && output && chunk.type === "finish" && toolFinishes.has(chunk.reason?.kind) && !signal?.aborted) {
      yield {...chunk, reason:{kind:"stop"}};
      continue;
    }
    const isEmptyFinish =
      chunk.type === "finish" &&
      !output &&
      !signal?.aborted &&
      (chunk.reason?.kind === "stop" ||
        (!hasTools && toolFinishes.has(chunk.reason?.kind)));
    if (isEmptyFinish) {
      yield {
        ...chunk,
        reason: {
          kind: "error",
          failure: {
            code: "EMPTY_RESPONSE",
            message: "Model does not return body or tool call when the response ends. Please try again.",
          },
        },
      };
    } else {
      yield chunk;
    }
  }
}

export function makeContinueMessage(text) {
  const body = String(text || DEFAULT_CONTINUE_RETRY.continueText).trim() || DEFAULT_CONTINUE_RETRY.continueText;
  return {
    id: `dsh-purge-continue-${randomUUID()}`,
    role: "user",
    content: [{ type: "text", text: body }],
    source: {
      kind: "dsh-purge",
      form: "notice",
      summary: "continue",
    },
  };
}

// cordis has no session/removed event to hook, so sessions keep accumulating in a long-running process.
// Use Map insertion order as a FIFO fallback: drop the earliest batch once over CAP.
const TRACKER_SESSION_CAP = 200;
const TRACKER_SESSION_EVICT = 50;

export function createTracker() {
  const bySession = new Map();

  function slot(sessionId) {
    const id = normalizeSessionId(sessionId);
    if (!id) return null;
    let cur = bySession.get(id);
    if (!cur) {
      if (bySession.size >= TRACKER_SESSION_CAP) {
        let i = 0;
        for (const k of bySession.keys()) {
          if (i >= TRACKER_SESSION_EVICT) break;
          bySession.delete(k);
          i += 1;
        }
      }
      cur = { retry: 0, continue: 0, lastContinueSeq: 0, lastRetryKey: "" };
      bySession.set(id, cur);
    }
    return cur;
  }

  return {
    takeRetry(sessionId, key, max) {
      const cur = slot(sessionId);
      if (!cur || max <= 0) return false;
      if (key && cur.lastRetryKey === key) return false;
      if (cur.retry >= max) return false;
      cur.retry += 1;
      cur.lastRetryKey = key || "";
      return true;
    },
    takeContinue(sessionId, seq, max, maxFailStreak = 3) {
      const cur = slot(sessionId);
      if (!cur || max <= 0) return false;
      if (seq && cur.lastContinueSeq === seq) return false;
      if (cur.continue >= max) return false;
      if ((cur.failStreak || 0) >= maxFailStreak) return false;
      cur.continue += 1;
      cur.lastContinueSeq = seq || 0;
      return true;
    },
    refundContinue(sessionId, seq) {
      const cur = slot(sessionId);
      if (!cur || cur.continue <= 0) return;
      cur.continue -= 1;
      // Important: lastContinueSeq is not cleared  -  a failure on the same seq no longer burns the continue budget again
      // Important: track consecutive failures and stop for good once maxFailStreak is reached (Issue #85)
      cur.failStreak = (cur.failStreak || 0) + 1;
      if (seq) {
        cur.failedSeqs = cur.failedSeqs || new Set();
        // cap: failedSeqs never clears in a long session (resetIfCompleted only clears on completed/blocked),
        // failed seqs pile up by the thousands → Set memory grows. cap 256, drop the oldest over the limit (a Set keeps insertion order).
        if (cur.failedSeqs.size >= 256) {
          const oldest = cur.failedSeqs.values().next().value;
          if (oldest !== undefined) cur.failedSeqs.delete(oldest);
        }
        cur.failedSeqs.add(seq);
      }
    },
    reset(sessionId) {
      const id = normalizeSessionId(sessionId);
      if (id) bySession.delete(id);
    },
    resetIfCompleted(sessionId, reason) {
      if (reason?.kind === "completed" || reason?.kind === "blocked") {
        const cur = bySession.get(normalizeSessionId(sessionId));
        if (cur) { cur.failStreak = 0; cur.failedSeqs = undefined; }
        this.reset(sessionId);
      }
    },
  };
}

export function sessionEventsOf(agent) {
  const session = agent?.session;
  if (!session) return [];
  try {
    if (typeof session.snapshotEvents === "function") return session.snapshotEvents() || [];
  } catch { /* ignore */ }
  try {
    if (Array.isArray(session.events)) return session.events;
  } catch { /* ignore */ }
  return [];
}

export function inspectTurn(events) {
  const end = lastTurnEnd(events);
  const reason = end?.data?.reason || null;
  return {
    seq: end?.seq || 0,
    turn: end?.data?.turn || 0,
    reason,
    abnormal: isAbnormalReason(reason),
    userAbort: isUserAbort(reason),
    auto: shouldAutoContinue(reason),
  };
}

export function hasFreshHumanTurn(events) {
  const list = Array.isArray(events) ? events : [];
  const end = lastTurnEnd(list);
  const after = end ? list.filter((event) => (event?.seq || 0) > end.seq) : list;
  return after.some((event) => {
    if (event?.type !== "user/message") return false;
    return event.data?.source?.kind === "user";
  });
}

export function inboxBusy(agent) {
  try {
    const inbox = agent?.inbox;
    if (!inbox) return false;
    if (typeof inbox.hasPending === "function" && inbox.hasPending()) return true;
    if (typeof inbox.size === "number" && inbox.size > 0) return true;
    if (typeof inbox.length === "number" && inbox.length > 0) return true;
  } catch { /* ignore */ }
  return false;
}

export function sendContinue(agent, text) {
  if (!agent || typeof agent.followup !== "function") {
    return { ok: false, error: "No resumable agent in the current session" };
  }
  try {
    agent.followup(makeContinueMessage(text));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

export function installContinueRetry(ctx, options = {}) {
  const getConfig = typeof options.getConfig === "function" ? options.getConfig : () => normalizeConfig(options.config);
  const tracker = options.tracker || createTracker();
  const timers = new Set();

  function schedule(fn, ms) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
    return timer;
  }

  function listen(event, handler) {
    if (typeof ctx?.on !== "function") return null;
    try {
      return ctx.on(event, handler, { global: true });
    } catch {
      try {
        return ctx.on(event, handler);
      } catch {
        return null;
      }
    }
  }

  function maybeAutoContinue(agent) {
    const cfg = getConfig();
    if (!cfg.autoContinue) return;
    const id = sessionIdOf(agent);
    if (!id) return;
    if (agent.status === "running" || inboxBusy(agent)) return;
    const events = sessionEventsOf(agent);
    if (hasFreshHumanTurn(events)) return;
    const info = inspectTurn(events);
    if (!info.auto) return;
    if (!tracker.takeContinue(id, info.seq, cfg.continueMax)) return;
    const sent = sendContinue(agent, cfg.continueText);
    if (!sent.ok) {
      tracker.refundContinue(id, info.seq);
      console.warn(`[dsh-purge] auto-continue send failed (session=${id}, seq=${info.seq}):`, sent.error);
    }
  }

  // Agent requests carry sessionId; auxiliary calls keep their original stream.
  // Recovery stays in the same request/step, with no synthetic user followup.
  const offStream = listen("llm/stream", (request, next) => {
    const stream = next();
    const declared = request?.tools ?? request?.header?.tools;
    const hasTools = !Array.isArray(declared) || declared.length > 0;
    return request?.sessionId ? requireResponseOutput(stream, request.signal, hasTools) : stream;
  });

  const offError = listen("agent/request-error", async (payload, next) => {
    const downstream = typeof next === "function" ? await next() : undefined;
    if (downstream?.kind === "retry") return downstream;
    const cfg = getConfig();
    if (!cfg.autoRetry) return downstream;
    if (!shouldAutoRetry(payload?.failure, payload?.signal)) return downstream;
    const id = sessionIdOf(payload?.agent);
    const key = `${payload?.turn || 0}:${payload?.step || 0}:${payload?.failure?.code || ""}`;
    if (!tracker.takeRetry(id, key, cfg.retryMax)) return downstream;
    // [Option 2] mark retry pending so the next system-prompt/assemble forces the inject in
    // (cleared by shouldInjectAssembly after one consumption). A user message injects naturally, no need;
    // a retry is not user-triggered and messages are unchanged, so this flag is the only way assemble sees it.
    globalThis.__dshPurgeRetryPending = true;
    return { kind: "retry" };
  });

  const offStatus = listen("agent/status", (payload) => {
    const agent = payload?.agent;
    if (!agent) return;
    const id = sessionIdOf(agent);
    const events = sessionEventsOf(agent);
    if (payload.status === "running" && hasFreshHumanTurn(events)) tracker.reset(id);
    if (payload.status !== "idle") return;
    tracker.resetIfCompleted(id, inspectTurn(events).reason);
    schedule(() => maybeAutoContinue(agent), 280);
  });

  function resetForHumanMessage(sessionId, source) {
    const id = normalizeSessionId(sessionId);
    if (source !== "user" || !id) return;
    tracker.reset(id);
  }

  function eventSessionId(payload) {
    if (!payload || typeof payload !== "object") return "";
    return sessionIdOf(payload);
  }

  // DSH can announce `running` before it appends the new human message.
  // Observe the message itself so the next request is not charged to the
  // previous abnormal turn. Synthetic runtime context and corrective notices
  // are not human turns and must leave the accounting untouched.
  const offUser = listen("user/message", (payload) => {
    try {
      const source =
        payload?.message?.source?.kind ?? payload?.data?.source?.kind ?? payload?.source?.kind;
      resetForHumanMessage(eventSessionId(payload), source);
    } catch {
      // A malformed host event is not a human turn and must not break the bus.
    }
  });
  const offSessionEvent = listen("session/event", (session, event) => {
    try {
      if (event?.type !== "user/message") return;
      const source =
        event.data?.source?.kind ??
        event.data?.message?.source?.kind ??
        event.message?.source?.kind ??
        event.source?.kind;
      resetForHumanMessage(sessionIdOf(session) || eventSessionId(event), source);
    } catch {
      // A malformed host event is not a human turn and must not break the bus.
    }
  });

  return {
    dispose() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      try { offStream?.(); } catch { /* ignore */ }
      try { offError?.(); } catch { /* ignore */ }
      try { offStatus?.(); } catch { /* ignore */ }
      try { offUser?.(); } catch { /* ignore */ }
      try { offSessionEvent?.(); } catch { /* ignore */ }
    },
  };
}
