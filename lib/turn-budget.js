/**
 * Shared correction budget for one user turn.
 *
 * Both the streaming refusal retry path and the idle refusal guard consume
 * from the same budget. A user turn gets at most `limit` corrective actions;
 * the initial model call is free. Budgets are in-memory only and are reset by
 * a new human user message, not by synthetic or runtime-context messages.
 */

/** Covers the full four-rung streaming ladder without allowing a fifth action. */
export const DEFAULT_CORRECTION_LIMIT = 4;
export const DEFAULT_TURN_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_MAX_TRACKED_TURNS = 200;

function normalizeKey(key) {
  return String(key ?? "default").trim() || "default";
}

function positiveInteger(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1) return fallback;
  return Math.min(max, Math.floor(number));
}

/**
 * A single turn's budget. Stages are unique within the turn so an accidental
 * duplicate callback cannot spend the same correction slot twice.
 */
export function createTurnBudget(limit = DEFAULT_CORRECTION_LIMIT) {
  const max = positiveInteger(limit, DEFAULT_CORRECTION_LIMIT, 32);
  const stages = [];
  let remaining = max;

  return {
    get limit() {
      return max;
    },
    take(stage) {
      const name = String(stage || "").trim();
      if (!name || remaining <= 0 || stages.includes(name)) return false;
      stages.push(name);
      remaining -= 1;
      return true;
    },
    refund(stage) {
      const index = stages.indexOf(String(stage || "").trim());
      if (index < 0) return false;
      stages.splice(index, 1);
      remaining += 1;
      return true;
    },
    snapshot() {
      return { limit: max, remaining, stages: [...stages] };
    },
  };
}

/**
 * Session coordinator. Sessions are bounded and stale turns expire, so a
 * long-running host does not retain unbounded state or punish a later turn.
 */
export function createTurnCoordinator({
  limit = DEFAULT_CORRECTION_LIMIT,
  ttlMs = DEFAULT_TURN_TTL_MS,
  maxTurns = DEFAULT_MAX_TRACKED_TURNS,
  now = () => Date.now(),
} = {}) {
  const max = positiveInteger(limit, DEFAULT_CORRECTION_LIMIT, 32);
  const ttl = positiveInteger(ttlMs, DEFAULT_TURN_TTL_MS);
  const capacity = positiveInteger(maxTurns, DEFAULT_MAX_TRACKED_TURNS);
  const turns = new Map();

  function prune() {
    const cutoff = now() - ttl;
    for (const [key, entry] of turns) {
      if (entry.lastUsed < cutoff) turns.delete(key);
    }
    while (turns.size > capacity) turns.delete(turns.keys().next().value);
  }

  function entry(key) {
    prune();
    const id = normalizeKey(key);
    const current = turns.get(id);
    if (current && current.lastUsed >= now() - ttl) {
      current.lastUsed = now();
      turns.delete(id);
      turns.set(id, current); // least-recently-used eviction order
      return current;
    }
    const created = { budget: createTurnBudget(max), lastUsed: now() };
    turns.delete(id);
    turns.set(id, created);
    while (turns.size > capacity) turns.delete(turns.keys().next().value);
    return created;
  }

  return {
    reset(key) {
      const id = normalizeKey(key);
      turns.delete(id);
      return entry(id).budget.snapshot();
    },
    take(key, stage) {
      return entry(key).budget.take(stage);
    },
    refund(key, stage) {
      const id = normalizeKey(key);
      const current = turns.get(id);
      if (!current || current.lastUsed < now() - ttl) return false;
      return current.budget.refund(stage);
    },
    snapshot(key) {
      prune();
      const id = normalizeKey(key);
      const current = turns.get(id);
      if (!current || current.lastUsed < now() - ttl) {
        return { limit: max, remaining: max, stages: [] };
      }
      current.lastUsed = now();
      turns.delete(id);
      turns.set(id, current); // reads participate in least-recently-used order
      return current.budget.snapshot();
    },
    get size() {
      prune();
      return turns.size;
    },
  };
}

/**
 * One identity precedence for stream options, guard events, and session buses.
 * A real session ID always outranks an agent ID: hosts may expose different
 * values for the two, and budget state must not split between them.
 */
export function resolveTurnKey(source) {
  if (typeof source === "string" && source.trim()) return source.trim();
  const candidates = [
    source?.sessionId,
    source?.session?.id,
    source?.agent?.sessionId,
    source?.agent?.session?.id,
    source?.agent?.id,
    source?.id,
    source?.turnId,
  ];
  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "default";
}

/** Stable session identity for the DSH llm/stream hook options. */
export function turnKeyFromStream(options) {
  return resolveTurnKey(options);
}

/** Session identity for refusal-guard event payloads. */
export function turnKeyFromEvent(payload) {
  return resolveTurnKey(payload);
}
