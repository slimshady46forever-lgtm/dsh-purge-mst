/**
 * Owner-protected HTTP contract for the legacy Boost/settings controls.
 *
 * Unlocked Mode owns the same tuning keys while enabled. These controls must
 * not silently fight the authoritative preset, and malformed values must never
 * be coerced into a state change. Authentication/origin checks remain the
 * caller's responsibility, as with the Unlocked Mode request handler.
 */
import * as defaultMode from "./unlocked-mode.js";
import * as defaultBoost from "./boost.js";
import * as defaultTuning from "./tuning.js";
import { sendJsonAndClose, sendJsonResponse as sendJson } from "./http-response.js";
import { readBoundedRequestBody } from "./http-body.js";

export const SETTINGS_BODY_LIMIT_BYTES = 1024;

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
    return parseBoostPatch(JSON.parse(raw));
  } catch {
    return { ok: false, code: "invalid_body" };
  }
}

/**
 * Accept one unambiguous boolean edit. Group-patch flags may be supplied
 * together because the existing settings UI writes that pair to one tuning
 * transaction; all other mixes would require more than one persisted write.
 */
export function parseBoostPatch(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, code: "invalid_body" };
  }
  const keys = Object.keys(value);
  let expectedRevision;
  const tuningKeys = keys.filter((key) => key !== "expectedRevision");
  if (keys.includes("expectedRevision")) {
    if (!defaultMode.isUnlockedModeRevision(value.expectedRevision)) {
      return { ok: false, code: "invalid_revision" };
    }
    expectedRevision = value.expectedRevision;
  }
  if (!tuningKeys.length || tuningKeys.some((key) => typeof value[key] !== "boolean")) {
    return { ok: false, code: "invalid_body" };
  }
  const single = tuningKeys.length === 1 && ["enabled", "rewind"].includes(tuningKeys[0]);
  const group = tuningKeys.every((key) => ["permissionPatches", "contextManagement"].includes(key));
  if (!single && !group) return { ok: false, code: "invalid_body" };
  return {
    ok: true,
    patch: Object.freeze(Object.fromEntries(tuningKeys.map((key) => [key, value[key]]))),
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
  };
}

function publicSettings(home, boost, tuning, mode, runtime) {
  // Recover a committed two-file transition before either control reports the
  // post-commit value. A pending conflict fails closed like corrupt state.
  mode.evaluateUnlockedMode(home, runtime);
  const current = tuning.readTuning(home);
  return {
    enabled: boost.readBoost(home),
    rewind: current.rewind === true,
    permissionPatches: current.permissionPatches !== false,
    contextManagement: current.contextManagement === true,
  };
}

/**
 * Create the request handler mounted behind the host's protected plugin route.
 * Dependencies are injectable so contract tests can exercise failures without
 * touching a real profile.
 */
export function createBoostRequestHandler({
  resolveHome,
  boost = defaultBoost,
  tuning = defaultTuning,
  mode = defaultMode,
  runtime = undefined,
  maxBodyBytes = SETTINGS_BODY_LIMIT_BYTES,
  maxOverflowDrainBytes = undefined,
  overflowDrainTimeoutMs = undefined,
  bodyTimeoutMs = undefined,
  onDiagnostic = () => {},
} = {}) {
  if (typeof resolveHome !== "function") throw new TypeError("resolveHome must be a function");
  const limit = Number.isInteger(maxBodyBytes) && maxBodyBytes > 0
    ? maxBodyBytes
    : SETTINGS_BODY_LIMIT_BYTES;

  return async function handleBoostRequest(request, response) {
    const method = typeof request.method === "string" ? request.method.toUpperCase() : "";
    if (method === "GET") {
      try {
        const home = await resolveHome();
        sendJson(response, 200, { ok: true, ...publicSettings(home, boost, tuning, mode, runtime) });
      } catch (error) {
        onDiagnostic(error?.code === "UNLOCKED_MODE_UNREADABLE" ? "unlocked_mode_unreadable" : safeDiagnostic(error));
        sendJson(response, 500, {
          ok: false,
          code: "settings_read_error",
          error: "Boost settings could not be read.",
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
      if (!body.ok) {
        if (body.code === "invalid_revision") {
          sendJson(response, 400, {
            ok: false,
            code: "invalid_revision",
            error: "expectedRevision must be an opaque revision from GET /dsh-purge/unlocked.",
          });
          return;
        }
        sendJson(response, 400, {
          ok: false,
          code: "invalid_body",
          error: "Body must contain one boolean settings change.",
        });
        return;
      }
      const writeFailure = () => {
        sendJson(response, 500, {
          ok: false,
          code: "settings_write_error",
          error: "Boost settings could not be updated.",
        });
      };
      let home;
      try {
        home = await resolveHome();
      } catch (error) {
        onDiagnostic(safeDiagnostic(error));
        writeFailure();
        return;
      }
      try {
        const { patch } = body;
        const reply = { ok: true, restart_required: false };
        const options = {
          ...(body.expectedRevision === undefined ? {} : { expectedRevision: body.expectedRevision }),
          runtime,
        };
        mode.mutateLegacyTuning(home, (lockedWriter) => {
          if (Object.prototype.hasOwnProperty.call(patch, "enabled")) {
            reply.enabled = boost.writeBoost(patch.enabled, home, { lockedWriter });
          } else if (Object.prototype.hasOwnProperty.call(patch, "rewind")) {
            reply.rewind = tuning.writeTuning({ rewind: patch.rewind }, home, { lockedWriter }).rewind === true;
          } else {
            const next = tuning.writeTuning(patch, home, { lockedWriter });
            reply.permissionPatches = next.permissionPatches !== false;
            reply.contextManagement = next.contextManagement === true;
            reply.apply_required = true;
          }
        }, options);
        sendJson(response, 200, reply);
      } catch (error) {
        if (error?.code === "REVISION_MISMATCH") {
          sendJson(response, 409, {
            ok: false,
            code: "stale_revision",
            error: "State changed since it was last read. Refresh and retry.",
            ...(error.current && typeof error.current === "object"
              ? error.current
              : { revision: error.revision }),
          });
          return;
        }
        if (error?.code === "PRESET_ACTIVE") {
          sendJson(response, 409, {
            ok: false,
            code: "unlocked_mode_conflict",
            error: "Disable Unlocked Mode before changing these settings.",
            ...(error.current && typeof error.current === "object"
              ? error.current
              : { revision: error.revision }),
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
        if (error?.name === "UnlockedModeCorruptError") {
          // Do not fall through to a tuning write when ownership is unknown.
          onDiagnostic("unlocked_mode_unreadable");
          writeFailure();
          return;
        }
        onDiagnostic(safeDiagnostic(error));
        writeFailure();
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
