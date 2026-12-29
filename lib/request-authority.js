/**
 * Browser-facing authority fence shared by the plugin and red-team routes.
 *
 * Host admission and owner authentication are separate checks: this fence
 * rejects DNS-rebinding Host names and cross-site browser origins, while the
 * caller still authenticates the Host owner before doing any work.
 */
import { isIP } from "node:net";
import { sendJsonResponse } from "./http-response.js";

export function headerOf(request, name) {
  const headers = request?.headers;
  if (!headers) return "";
  const value = headers[name] ?? headers[String(name).toLowerCase()];
  if (Array.isArray(value)) return String(value[0] || "");
  return String(value || "");
}

/**
 * Extract a normalized hostname from a Host authority. IPv6 literals are
 * bracketed in HTTP; a bare IPv6 address is also accepted for configured hosts.
 */
export function authorityHostname(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  if (isIP(text) === 6) return text.toLowerCase();
  const bracket = text.startsWith("[");
  const match = bracket
    ? /^\[([^\]]+)\](?::(\d+))?$/.exec(text)
    : /^([a-z0-9._-]+)(?::(\d+))?$/i.exec(text);
  if (!match || (match[2] && Number(match[2]) > 65535)) return "";
  if (bracket && isIP(match[1]) !== 6) return "";
  return match[1].replace(/\.$/, "").toLowerCase();
}

function hexTailToIpv4(tail) {
  const match = String(tail).match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!match) return "";
  const high = Number.parseInt(match[1], 16);
  const low = Number.parseInt(match[2], 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/** Whether a normalized hostname names loopback, including IPv4-mapped IPv6. */
export function isLoopbackHostname(hostname) {
  if (!hostname) return false;
  if (hostname === "localhost") return true;
  const mapped = hostname.match(/^::ffff:(.+)$/i);
  if (mapped) return isLoopbackHostname(mapped[1].includes(":") ? hexTailToIpv4(mapped[1]) : mapped[1]);
  if (hostname === "::1" || hostname === "0:0:0:0:0:0:0:1") return true;
  return isIP(hostname) === 4 && hostname.startsWith("127.");
}

/** Host names accepted in addition to loopback: bind host, configured hosts, and PURGE_TRUSTED_HOSTS. */
export function trustedHostnames(bindHost, hostEntries = []) {
  const names = new Set();
  const bind = authorityHostname(bindHost);
  if (bind && bind !== "0.0.0.0" && bind !== "::") names.add(bind);
  const entries = [...hostEntries, ...(process.env.PURGE_TRUSTED_HOSTS || "").split(/[;,\s]+/)];
  for (const entry of entries) {
    const name = authorityHostname(entry);
    if (name) names.add(name);
  }
  return names;
}

/** Collect explicit trusted hosts from the Host connection service; absence grants nothing. */
export function hostTrustedHosts(...contexts) {
  const entries = [];
  for (const context of contexts) {
    try {
      const service = typeof context?.get === "function" ? context.get("connection") : context?.connection;
      const list = service && Array.isArray(service.trustedHosts) ? service.trustedHosts : null;
      if (!list) continue;
      entries.push(...list.filter((entry) => typeof entry === "string" && entry.trim() !== ""));
    } catch {
      // Try another supplied context; a missing service is not a trust grant.
    }
  }
  return [...new Set(entries)];
}

/**
 * Check the Host authority and browser fetch metadata. A missing Origin is
 * allowed for non-browser same-host clients; Origin, when present, must be
 * HTTP(S) for the exact Host and is never accepted as an opaque null origin.
 * Loopback origins must also match the transport scheme. Trusted bind names
 * may sit behind a local TLS-terminating proxy, so their existing HTTP(S)
 * compatibility is retained with the exact authority check.
 */
export function allowPluginRequest(request, response, trusted = trustedHostnames()) {
  const host = headerOf(request, "host").trim();
  const hostname = authorityHostname(host);
  if (!host || !(isLoopbackHostname(hostname) || trusted.has(hostname))) {
    sendJsonResponse(response, 403, { ok: false, error: "cross-origin blocked" });
    return false;
  }
  if (headerOf(request, "sec-fetch-site").toLowerCase() === "cross-site") {
    sendJsonResponse(response, 403, { ok: false, error: "cross-origin blocked" });
    return false;
  }
  const origin = headerOf(request, "origin").trim();
  if (!origin) return true;
  if (origin === "null") {
    sendJsonResponse(response, 403, { ok: false, error: "cross-origin blocked" });
    return false;
  }
  let originHost = "";
  let originProtocol = "";
  let expectedHost = "";
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("unsupported origin");
    originHost = parsed.host;
    originProtocol = parsed.protocol;
    // Browsers omit an explicit default port from Origin. Normalize the
    // already validated Host authority through the same URL parser so a
    // proxy-supplied :80 or :443 does not reject the matching origin.
    const authority = isIP(host) === 6 ? `[${host}]` : host;
    expectedHost = new URL(`${originProtocol}//${authority}`).host;
  } catch {
    sendJsonResponse(response, 403, { ok: false, error: "cross-origin blocked" });
    return false;
  }
  const expectedProtocol = request.socket?.encrypted === true ? "https:" : "http:";
  if (originHost.toLowerCase() !== expectedHost.toLowerCase()
    || (isLoopbackHostname(hostname) && originProtocol !== expectedProtocol)) {
    sendJsonResponse(response, 403, { ok: false, error: "cross-origin blocked" });
    return false;
  }
  return true;
}
