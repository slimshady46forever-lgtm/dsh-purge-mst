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
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  response.end(JSON.stringify(payload));
  return true;
}
