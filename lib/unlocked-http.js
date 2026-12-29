/**
 * HTTP contract for Unlocked Mode.
 *
 * The host route wrapper owns authentication and trusted-origin admission.
 * This module owns only request validation, mode transitions, and safe JSON
 * responses. Keeping it independent makes the wire contract testable without
 * mounting a plugin into a live profile.
 */
import * as defaultMode from "./unlocked-mode.js";
import { sendJsonAndClose, sendJsonResponse as sendJson } from "./http-response.js";
import { readBoundedRequestBody } from "./http-body.js";

export const UNLOCKED_BODY_LIMIT_BYTES = 1024;

function mediaType(request) {
  const value = request.headers?.["content-type"];
  if (typeof value !== "string") return "";
  return value.split(";", 1)[0].trim().toLowerCase();
}

function safeDiagnostic(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (/^[A-Za-z0-9_.-]{1,64}$/.test(code)) return code;
  const name = typeof error?.name === "string" ? error.name : "";
  return /^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : "Error";
}

async function readBoundedBody(request, limit, maxOverflowDrainBytes, overflowDrainTimeoutMs, bodyTimeoutMs) {
  const outcome = await readBoundedRequestBody(request, {
    limit,
    maxOverflowDrainBytes,
    overflowDrainTimeoutMs,
    bodyTimeoutMs,
  });
  if (!outcome.ok) {
    if (outcome.reason === "too_large") {
      return { ok: false, code: "payload_too_large", closeConnection: outcome.closeConnection };
    }
    if (outcome.reason === "timeout") {
      return { ok: false, code: "request_timeout", closeConnection: outcome.closeConnection === true };
    }
    return { ok: false, code: "invalid_body" };
  }
  try {
    const raw = outcome.buffer.toString("utf8").trim();
    if (!raw) return { ok: false, code: "invalid_body" };
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.enabled !== "boolean") {
      return { ok: false, code: "invalid_body" };
    }
    if (!Object.prototype.hasOwnProperty.call(value, "expectedRevision")) {
      return { ok: false, code: "revision_required" };
    }
    if (!defaultMode.isUnlockedModeRevision(value.expectedRevision)) {
      return { ok: false, code: "invalid_revision" };
    }
    return { ok: true, enabled: value.enabled, expectedRevision: value.expectedRevision };
  } catch {
    return { ok: false, code: "invalid_body" };
  }
}

/**
 * Create the unauthenticated request handler used behind the host's protected
 * plugin-route wrapper. `resolveHome` is read for every request so a profile
 * change does not pin the previous DSH home.
 */
export function createUnlockedRequestHandler({
  resolveHome,
  runtime = undefined,
  mode = defaultMode,
  maxBodyBytes = UNLOCKED_BODY_LIMIT_BYTES,
  maxOverflowDrainBytes = undefined,
  overflowDrainTimeoutMs = undefined,
  bodyTimeoutMs = undefined,
  onDiagnostic = () => {},
} = {}) {
  if (typeof resolveHome !== "function") throw new TypeError("resolveHome must be a function");
  const limit = Number.isInteger(maxBodyBytes) && maxBodyBytes > 0
    ? maxBodyBytes
    : UNLOCKED_BODY_LIMIT_BYTES;

  return async function handleUnlockedRequest(request, response) {
    const method = typeof request.method === "string" ? request.method.toUpperCase() : "";
    if (method === "GET") {
      try {
        const home = await resolveHome();
        const status = mode.evaluateUnlockedMode(home, runtime || undefined);
        sendJson(response, 200, { ok: true, ...status });
      } catch (error) {
        onDiagnostic(error?.code === "UNLOCKED_MODE_UNREADABLE" ? "unlocked_mode_unreadable" : safeDiagnostic(error));
        sendJson(response, 500, {
          ok: false,
          code: "unlocked_mode_error",
          error: "Unlocked Mode state could not be read.",
        });
      }
      return;
    }

    if (method === "POST") {
      if (mediaType(request) !== "application/json") {
        sendJson(response, 415, {
          ok: false,
          code: "unsupported_media_type",
          error: "Content-Type must be application/json.",
        });
        return;
      }
      const body = await readBoundedBody(request, limit, maxOverflowDrainBytes, overflowDrainTimeoutMs, bodyTimeoutMs);
      if (!body.ok && body.code === "payload_too_large") {
        const payload = {
          ok: false,
          code: "payload_too_large",
          error: `Request body must not exceed ${limit} bytes.`,
        };
        if (body.closeConnection) sendJsonAndClose(request, response, 413, payload);
        else sendJson(response, 413, payload);
        return;
      }
      if (!body.ok && body.code === "request_timeout") {
        const payload = {
          ok: false,
          code: "request_timeout",
          error: "Request body timed out before it finished. Nothing was changed.",
        };
        if (body.closeConnection) sendJsonAndClose(request, response, 408, payload);
        else sendJson(response, 408, payload);
        return;
      }
      if (!body.ok && body.code === "revision_required") {
        sendJson(response, 428, {
          ok: false,
          code: "revision_required",
          error: "Read Unlocked Mode first and send its revision as expectedRevision.",
        });
        return;
      }
      if (!body.ok && body.code === "invalid_revision") {
        sendJson(response, 400, {
          ok: false,
          code: "invalid_revision",
          error: "expectedRevision must be an opaque revision from GET /dsh-purge/unlocked.",
        });
        return;
      }
      if (!body.ok) {
        sendJson(response, 400, {
          ok: false,
          code: "invalid_body",
          error: "Body must be JSON with boolean 'enabled'.",
        });
        return;
      }
      try {
        const home = await resolveHome();
        const options = { expectedRevision: body.expectedRevision };
        const status = body.enabled
          ? mode.activateUnlockedMode(home, runtime || undefined, options)
          : mode.deactivateUnlockedMode(home, runtime || undefined, options);
        sendJson(response, 200, { ok: true, ...status });
      } catch (error) {
        // A stale token is an expected optimistic-concurrency outcome, not an
        // operational warning. Keep it out of the diagnostic channel.
        if (error?.code !== "REVISION_MISMATCH") {
          onDiagnostic(error?.code === "UNLOCKED_MODE_UNREADABLE" ? "unlocked_mode_unreadable" : safeDiagnostic(error));
        }
        if (error?.code === "REVISION_MISMATCH") {
          const current = error.current && typeof error.current === "object"
            ? error.current
            : { revision: error.revision };
          sendJson(response, 409, {
            ok: false,
            code: "stale_revision",
            error: "State changed since it was last read. Refresh and retry.",
            ...current,
          });
          return;
        }
        if (["MAINTENANCE_BUSY", "LOCK_LOST", "LOCK_UNREADABLE"].includes(error?.code)) {
          sendJson(response, 503, {
            ok: false,
            code: "state_busy",
            error: "Unlocked Mode is busy. Nothing was changed; retry shortly.",
          }, { "retry-after": "1" });
          return;
        }
        sendJson(response, 500, {
          ok: false,
          code: "unlocked_mode_error",
          error: "Unlocked Mode state could not be updated.",
        });
      }
      return;
    }

    sendJson(response, 405, {
      ok: false,
      code: "method_not_allowed",
      error: "Use GET or POST.",
    }, { allow: "GET, POST" });
  };
}
