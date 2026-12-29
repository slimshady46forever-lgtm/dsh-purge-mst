/**
 * Final-write guard shared by JSON HTTP surfaces.
 *
 * Request failures, timeouts, and client disconnects do not cancel filesystem
 * work. A handler can finish after its response has already been sent or its
 * socket has closed. Checking the response state prevents a late error path
 * from trying to write a second status line; it does not cancel the work.
 */

export function canWriteJsonResponse(response) {
  return Boolean(response)
    && response.headersSent !== true
    && response.writableEnded !== true
    && response.destroyed !== true
    && response.socket?.destroyed !== true;
}

/**
 * Return true only when this call initiated the response. A suppressed write
 * returns false and does not call writeHead/end on the existing response.
 */
export function sendJsonResponse(response, status, payload, extraHeaders = {}) {
  if (!canWriteJsonResponse(response)) return false;
  const headers = {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    ...extraHeaders,
  };
  if (response.socket && closingSockets.has(response.socket)) {
    // A reader may have given up on this connection while its original error
    // was replaced upstream. Do not advertise keep-alive with an unread upload
    // still attached; sendJsonAndClose remains the normal terminal reply path.
    // Header names are case-insensitive, so remove every spelling before
    // adding the single closing value.
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === "connection") delete headers[name];
    }
    headers.connection = "close";
  }
  response.writeHead(status, headers);
  response.end(JSON.stringify(payload));
  return true;
}

// Node can still emit later pipelined requests while the first request's body
// is being discarded. Route entry checks suppress those requests before auth,
// body reads, or handler work; the first terminal response can flush normally.
const closingSockets = new WeakSet();

export function markConnectionClosing(request) {
  if (request?.socket) closingSockets.add(request.socket);
}

export function isConnectionClosing(request) {
  return Boolean(request?.socket) && closingSockets.has(request.socket);
}

export const DEFAULT_ABANDON_LINGER_MS = 500;
const MAX_RESPONSE_TIMER_MS = 2_147_483_647;

function responseTimerDelay(value, fallback, { allowZero = false } = {}) {
  if (!Number.isFinite(value) || value < (allowZero ? 0 : 1)) return fallback;
  return Math.min(Math.max(allowZero ? 0 : 1, Math.floor(value)), MAX_RESPONSE_TIMER_MS);
}

/**
 * Send a small terminal error response, then discard unread input for a short,
 * bounded linger instead of resetting a large upload that is still arriving.
 * The headers and body are written before waiting, but `end()` is held until
 * the request ends, the peer leaves, or the linger expires. That gives Node a
 * chance to finish the response with a clean close rather than a TCP reset.
 *
 * This is best effort for a peer that keeps sending past the linger. The
 * normal flush/destroy grace still applies after `end()`. Node's parser may
 * still emit a pipelined request after this body is complete; route entry
 * must use isConnectionClosing() to reject it before doing any work.
 */
export function sendJsonAndClose(request, response, status, payload, extraHeaders = {}, {
  lingerMs = DEFAULT_ABANDON_LINGER_MS,
} = {}) {
  if (!canWriteJsonResponse(response)) {
    closeRequestAfterResponse(request, response);
    return false;
  }
  const body = JSON.stringify(payload);
  const linger = responseTimerDelay(lingerMs, DEFAULT_ABANDON_LINGER_MS, { allowZero: true });
  const noop = () => {};
  let finished = false;
  let timer = null;

  const discard = () => {
    try {
      while (typeof request.read === "function" && request.read() !== null) { /* discard */ }
    } catch {
      finish();
    }
  };
  const cleanup = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    request?.removeListener?.("readable", discard);
    request?.removeListener?.("end", finish);
    request?.removeListener?.("close", finish);
    response.removeListener?.("close", finish);
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    cleanup();
    // Install the flush watcher before end(): Node itself may close the socket
    // as soon as a Connection: close response has been flushed.
    closeRequestAfterResponse(request, response);
    try {
      if (response.destroyed !== true && response.writableEnded !== true) response.end();
    } catch { /* teardown is best effort; the request error listener stays */ }
  };

  try {
    // Late peer disconnects during the linger must not become uncaught errors.
    response.on("error", noop);
    request?.on?.("error", noop);
    response.writeHead(status, {
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
      "content-length": Buffer.byteLength(body),
      connection: "close",
    });
    // Mark only after headers were accepted. A pre-header failure never sends
    // a terminal response, so it must not suppress another request as closing.
    if (response.socket) closingSockets.add(response.socket);
    request?.on?.("readable", discard);
    request?.once?.("end", finish);
    request?.once?.("close", finish);
    response.once("close", finish);
    timer = setTimeout(finish, linger);
    timer.unref?.();
    response.write(body);
    if (request?.readableEnded || request?.destroyed) finish();
    else discard();
  } catch {
    if (!response.headersSent) {
      finished = true;
      cleanup();
      try { request?.destroy?.(); } catch { /* best effort before any reply was sent */ }
      return false;
    }
    finish();
  }
  return true;
}

/**
 * Destroy an abandoned request only after the JSON response has flushed, or
 * after a short unref'd grace period for a stuck response. The error listener
 * installed by the body reader stays attached so a reset during the flush is
 * not emitted as an uncaught 'error' event.
 */
export function closeRequestAfterResponse(request, response, { graceMs = 1000 } = {}) {
  if (!request || typeof request.destroy !== "function") return;
  const destroy = () => {
    try {
      if (!request.destroyed) request.destroy();
    } catch { /* socket teardown is best effort */ }
  };
  if (!response || typeof response.once !== "function"
    || response.writableFinished === true || response.destroyed === true || response.socket?.destroyed === true) {
    destroy();
    return;
  }
  let settled = false;
  let timer = null;
  const cleanup = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    response.removeListener?.("finish", flush);
    response.removeListener?.("close", flush);
  };
  const flush = () => {
    if (settled) return;
    settled = true;
    cleanup();
    destroy();
  };
  response.once("finish", flush);
  response.once("close", flush);
  const grace = responseTimerDelay(graceMs, 1000, { allowZero: true });
  timer = setTimeout(flush, grace);
  timer.unref?.();
}
