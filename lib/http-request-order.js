import { isConnectionClosing } from "./http-response.js";

/*
 * Node can emit several pipelined HTTP/1.1 requests before the first response
 * finishes. A plugin handler must wait until its own response owns the socket,
 * not merely until another plugin handler has finished. Otherwise even a valid
 * terminal 413 can still cut off an earlier host-owned response. Separate
 * sockets remain independent, and no handler is cancelled or timed out here.
 */
const MAX_WAITING = 16;
const states = new WeakMap();
const admitted = new WeakSet();

// True once this response owns the socket; false if the connection closed while
// queued. Node sets ServerResponse.socket to null until earlier replies finish.
function responseTurn(response, socket) {
  if (socket.destroyed) return Promise.resolve(false);
  if (response.socket !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (value) => {
      response.removeListener("socket", onSocket);
      socket.removeListener("close", onClose);
      resolve(value);
    };
    const onSocket = () => done(true);
    const onClose = () => done(false);
    response.once("socket", onSocket);
    socket.once("close", onClose);
  });
}

// Subscribe before the handler runs, so "finish" cannot be missed. A closed
// socket also releases the next request on Node versions with different event
// ordering for responses that never started flushing.
function responseSettled(response, socket) {
  return new Promise((resolve) => {
    const done = () => {
      response.removeListener("finish", done);
      response.removeListener("close", done);
      socket.removeListener("close", done);
      resolve();
    };
    response.once("finish", done);
    response.once("close", done);
    socket.once("close", done);
  });
}

/**
 * Serialize plugin-owned handler work on one real HTTP/1.1 socket.
 *
 * The queue is capped so clients that pipeline without reading cannot retain an
 * unbounded number of pending requests. Exceeding the cap drops that connection.
 * The handler's own result or rejection is delivered immediately; only the
 * following queued request waits for this response to settle. Fake responses
 * without EventEmitter hooks and already-admitted nested calls bypass the queue.
 */
export async function runInRequestOrder(request, response, run) {
  const socket = request?.socket;
  if (!socket || typeof socket.once !== "function" || typeof response?.once !== "function"
    || request.httpVersionMajor >= 2 || admitted.has(request)) return run();
  let state = states.get(socket);
  if (!state) states.set(socket, state = { tail: Promise.resolve(), waiting: 0 });
  if (state.waiting >= MAX_WAITING) {
    socket.destroy();
    return;
  }
  state.waiting += 1;
  const previous = state.tail;
  let release;
  state.tail = new Promise((resolve) => { release = resolve; });
  let ready = false;
  try {
    await previous;
    ready = await responseTurn(response, socket);
  } finally {
    state.waiting -= 1;
    if (!ready) release();
  }
  if (!ready || socket.destroyed || isConnectionClosing(request)) {
    release();
    return;
  }
  admitted.add(request);
  void responseSettled(response, socket).then(release);
  return run();
}
