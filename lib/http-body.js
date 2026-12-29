/**
 * Byte-bounded request collection for small owner-authenticated JSON APIs.
 *
 * Bodies within the limit are retained. Once the limit is crossed, the input is
 * discarded, and only a bounded drain is allowed so a same-origin client can
 * read the 413 response on a reusable HTTP/1.1 connection. If that drain
 * exceeds its byte or time budget, the caller should use sendJsonAndClose() to
 * send Connection: close and tear down only after the response has flushed.
 *
 * One monotonic deadline bounds collection from the first read, including
 * requests that stall or trickle below the byte limit. Overflow tightens that
 * same deadline; it never extends it. This does not cancel filesystem work
 * already in progress after a complete body was accepted.
 */
import { performance } from "node:perf_hooks";
import { markConnectionClosing } from "./http-response.js";

export const DEFAULT_MAX_OVERFLOW_DRAIN_BYTES = 2 * 1024 * 1024;
export const DEFAULT_BODY_TIMEOUT_MS = 10_000;
export const DEFAULT_OVERFLOW_DRAIN_TIMEOUT_MS = 2000;
const MAX_TIMER_MS = 2_147_483_647;

const ABANDONED = Symbol("dshPurgeAbandonedRequest");

function byteBudget(value, fallback) {
  return Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER)
    : fallback;
}

function positiveTimeout(value, fallback) {
  return Number.isFinite(value) && value > 0
    ? Math.min(Math.max(1, Math.floor(value)), MAX_TIMER_MS)
    : fallback;
}

function chunksize(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk.length;
  if (typeof chunk === "string") return Buffer.byteLength(chunk);
  if (ArrayBuffer.isView(chunk)) return chunk.byteLength;
  return 0;
}

function protectAbandonedRequest(request) {
  try { request.pause?.(); } catch { /* a mock or already-closed stream */ }
  if (request[ABANDONED]) return;
  try {
    if (typeof request.on === "function") request.on("error", () => {});
    Object.defineProperty(request, ABANDONED, { value: true });
  } catch {
    // A frozen/non-EventEmitter test double has no asynchronous error channel.
  }
}

/**
 * Return the bounded collection outcome without throwing stream or parse
 * errors. `closeConnection` means this reader stopped before EOF and the
 * caller must send Connection: close through sendJsonAndClose().
 */
export async function readBoundedRequestBody(request, {
  limit = 512 * 1024,
  maxOverflowDrainBytes = DEFAULT_MAX_OVERFLOW_DRAIN_BYTES,
  bodyTimeoutMs = DEFAULT_BODY_TIMEOUT_MS,
  overflowDrainTimeoutMs = DEFAULT_OVERFLOW_DRAIN_TIMEOUT_MS,
} = {}) {
  const allowed = Number.isFinite(limit) && limit > 0
    ? Math.min(Math.max(1, Math.floor(limit)), Number.MAX_SAFE_INTEGER)
    : 512 * 1024;
  const extraBudget = byteBudget(maxOverflowDrainBytes, DEFAULT_MAX_OVERFLOW_DRAIN_BYTES);
  const totalMs = positiveTimeout(bodyTimeoutMs, DEFAULT_BODY_TIMEOUT_MS);
  const drainMs = positiveTimeout(overflowDrainTimeoutMs, DEFAULT_OVERFLOW_DRAIN_TIMEOUT_MS);
  if (!request || typeof request[Symbol.asyncIterator] !== "function") {
    return { ok: false, reason: "read_error", closeConnection: false };
  }

  const iterator = request[Symbol.asyncIterator]();
  const deadlineAt = performance.now() + totalMs;
  const deadlinePassed = () => {
    if (expired || performance.now() >= deadlineAt) {
      expired = true;
      return true;
    }
    return false;
  };
  const chunks = [];
  let retained = 0;
  let extraDrained = 0;
  let tooLarge = false;
  let readFailed = false;
  let closeConnection = false;
  let timer = null;
  let expired = false;
  let wake = null;
  const nextStep = () => new Promise((resolve) => {
    wake = resolve;
    // Keep a rejection handler on the pending iterator.next() promise. Once
    // resolved, only the current iteration retains its value: no shared
    // pending deadline collects reactions (and discarded chunks) from every
    // prior iteration.
    Promise.resolve(iterator.next()).then(
      (value) => resolve({ value }),
      () => resolve({ failed: true }),
    );
  });

  const armTimer = (ms) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      expired = true;
      wake?.({ expired: true });
    }, ms);
    timer.unref?.();
  };
  const abandon = () => {
    if (closeConnection) return;
    closeConnection = true;
    // Gate pipelined requests as soon as this reader gives up, before any
    // asynchronous boundary between returning the outcome and staging a reply.
    markConnectionClosing(request);
    protectAbandonedRequest(request);
  };

  armTimer(totalMs);
  try {
    while (true) {
      // The timer may have fired between iterations while no waiter was
      // installed. Check first: nextStep() sets `wake` synchronously before
      // control can return to the event loop.
      if (deadlinePassed()) {
        chunks.length = 0;
        abandon();
        break;
      }
      const step = await nextStep();
      wake = null;
      if (deadlinePassed() || step.expired) {
        // A deadline that won the read race takes precedence over a late
        // value, EOF, or rejection. Any bytes previously retained are dropped.
        chunks.length = 0;
        abandon();
        break;
      }
      if (step.failed) {
        readFailed = true;
        break;
      }
      if (step.value.done) break;
      const chunk = step.value.value;
      if (tooLarge) {
        // Post-overflow chunks are never coerced, retained, or parsed.
        extraDrained += chunksize(chunk);
        if (extraDrained > extraBudget) {
          abandon();
          break;
        }
        continue;
      }

      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      retained += buffer.length;
      if (retained > allowed) {
        tooLarge = true;
        chunks.length = 0;
        // Bytes in the crossing chunk beyond the allowed limit are already
        // discarded extra input, so they consume the same drain budget.
        extraDrained = retained - allowed;
        if (extraDrained > extraBudget) {
          abandon();
          break;
        }
        // Crossing the limit tightens the original deadline. Overflow may
        // shorten the remaining read window, but it can never extend it.
        const remaining = deadlineAt - performance.now();
        if (expired || remaining <= 0) {
          abandon();
          break;
        }
        if (remaining > drainMs) armTimer(drainMs);
      } else {
        chunks.push(buffer);
      }
    }
  } catch {
    readFailed = true;
  } finally {
    if (timer) clearTimeout(timer);
    wake = null;
  }

  if (tooLarge) return { ok: false, reason: "too_large", closeConnection };
  if (expired) return { ok: false, reason: "timeout", closeConnection: true };
  if (readFailed) return { ok: false, reason: "read_error", closeConnection: false };
  return { ok: true, buffer: Buffer.concat(chunks, retained) };
}
