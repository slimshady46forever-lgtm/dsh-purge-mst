/**
 * HTTP contract for Unlocked Mode.
 *
 * The host route wrapper owns authentication and trusted-origin admission.
 * This module owns only request validation, mode transitions, and safe JSON
 * responses. Keeping it independent makes the wire contract testable without
 * mounting a plugin into a live profile.
 */
import * as defaultMode from "./unlocked-mode.js";

export const UNLOCKED_BODY_LIMIT_BYTES = 1024;

const NO_STORE_JSON = Object.freeze({
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
});

function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, { ...NO_STORE_JSON, ...headers });
  response.end(JSON.stringify(payload));
}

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

async function readBoundedBody(request, limit) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  try {
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
      } else if (!tooLarge) {
        chunks.push(buffer);
      }
    }
  } catch {
    return { ok: false, code: "invalid_body" };
  }
  if (tooLarge) return { ok: false, code: "payload_too_large" };
  try {
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) return { ok: false, code: "invalid_body" };
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.enabled !== "boolean") {
      return { ok: false, code: "invalid_body" };
    }
    return { ok: true, enabled: value.enabled };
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
        onDiagnostic(safeDiagnostic(error));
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
      const body = await readBoundedBody(request, limit);
      if (!body.ok && body.code === "payload_too_large") {
        sendJson(response, 413, {
          ok: false,
          code: "payload_too_large",
          error: `Request body must not exceed ${limit} bytes.`,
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
        const status = body.enabled
          ? mode.activateUnlockedMode(home, runtime || undefined)
          : mode.deactivateUnlockedMode(home, runtime || undefined);
        sendJson(response, 200, { ok: true, ...status });
      } catch (error) {
        onDiagnostic(safeDiagnostic(error));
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
