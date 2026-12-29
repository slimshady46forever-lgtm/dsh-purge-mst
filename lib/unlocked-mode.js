/**
 * Unlocked Mode — one persisted, reversible policy preset.
 *
 * Activation snapshots the user's existing purge tuning before applying the
 * preset. Deactivation restores that snapshot. Runtime hooks consult the
 * persisted state so refusal handling is upgraded without replacing the host's
 * model, system prompt, or transport adapter.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { findDshHome } from "./core.js";
import { recordTuningChanges, withTuningLock } from "./tuning.js";
import { createTurnCoordinator } from "./turn-budget.js";
import {
  UnlockedModeCorruptError,
  commitUnlockedTransition,
  unlockedIntentFile,
} from "./unlocked-journal.js";

export { UnlockedModeCorruptError } from "./unlocked-journal.js";
export const UNLOCKED_MODE_FILENAME = "unlocked-mode.json";
export const UNLOCKED_MODE_SCHEMA = 1;
export const UNLOCKED_REVISION_PREFIX = "rev1:";
export const UNLOCKED_REVISION_PATTERN = /^rev1:[0-9a-f]{64}$/;

export const UNLOCKED_MODE_V1 = Object.freeze({
  schema: UNLOCKED_MODE_SCHEMA,
  preset: "unrestricted",
  profile: "continuity-v2",
  tuning: Object.freeze({
    boost: true,
    injectPosition: "head",
    askNoBlock: true,
    rewind: false,
    refusalRetry: true,
    refusalDecompose: true,
    refusalSeed: true,
    permissionPatches: true,
    contextManagement: false,
    extraPatches: Object.freeze([]),
  }),
  guard: Object.freeze({ enabled: true, escalationMax: 3, delayMs: 400, continuity: true }),
  retryLadder: Object.freeze(["nudge", "fiction", "decompose", "seed", "reset", "direct"]),
  // Six request-plan ladders plus two slots reserved for the idle guard.
  correctionLimit: 8,
});

/** The production coordinator covers every stream rung and both reserved follow-ups. */
export function createUnlockedCoordinator(options = {}) {
  return createTurnCoordinator({
    ...options,
    limit: options.limit ?? UNLOCKED_MODE_V1.correctionLimit,
  });
}

function resolveHome(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) throw new Error("DSH home could not be located");
  return home;
}

export function unlockedModeFile(dshHome) {
  return path.join(resolveHome(dshHome), "dsh-purge", UNLOCKED_MODE_FILENAME);
}

function offState() {
  return {
    schema: UNLOCKED_MODE_SCHEMA,
    enabled: false,
    activatedAt: null,
    snapshot: null,
    generation: 0,
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sameValue(left, right) {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameValue(item, right[index]))
    );
  }
  return left === right;
}

/** Read the persisted preset state. Missing means Off. */
export function readUnlockedMode(dshHome) {
  const file = unlockedModeFile(dshHome);
  if (!fs.existsSync(file)) return offState();
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new UnlockedModeCorruptError(`Unlocked Mode state is unreadable: ${error.message}`);
  }
  if (
    !state ||
    typeof state !== "object" ||
    Array.isArray(state) ||
    state.schema !== UNLOCKED_MODE_SCHEMA ||
    typeof state.enabled !== "boolean" ||
    (state.generation !== undefined &&
      (!Number.isSafeInteger(state.generation) || state.generation < 0))
  ) {
    throw new UnlockedModeCorruptError("Unlocked Mode state has an unsupported shape");
  }
  if (
    state.enabled &&
    (!state.snapshot ||
      typeof state.snapshot !== "object" ||
      Array.isArray(state.snapshot) ||
      !state.snapshot.tuning ||
      typeof state.snapshot.tuning !== "object" ||
      Array.isArray(state.snapshot.tuning))
  ) {
    throw new UnlockedModeCorruptError("Unlocked Mode state is enabled without a rollback snapshot");
  }
  return state.generation === undefined ? { ...state, generation: 0 } : state;
}

function nextGeneration(state) {
  const current = Number.isSafeInteger(state.generation) && state.generation >= 0 ? state.generation : 0;
  if (current === Number.MAX_SAFE_INTEGER) throw new Error("Unlocked Mode generation is exhausted");
  return current + 1;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Opaque optimistic-concurrency token for everything a transition can observe:
 * persisted mode state (including its generation), effective tuning, and the
 * guard settings shipped by this build. It is a content digest, not a secret
 * or an authentication mechanism.
 */
export function unlockedModeRevisionFrom(state, tuning) {
  const digest = createHash("sha256")
    .update(canonicalJson({
      revision: 1,
      mode: state,
      tuning,
      preset: {
        schema: UNLOCKED_MODE_V1.schema,
        tuning: UNLOCKED_MODE_V1.tuning,
        guard: UNLOCKED_MODE_V1.guard,
        retryLadder: UNLOCKED_MODE_V1.retryLadder,
        correctionLimit: UNLOCKED_MODE_V1.correctionLimit,
      },
    }))
    .digest("hex");
  return `${UNLOCKED_REVISION_PREFIX}${digest}`;
}

export function isUnlockedModeRevision(value) {
  return typeof value === "string" && UNLOCKED_REVISION_PATTERN.test(value);
}

export function RevisionMismatchError(current) {
  const error = new Error("Unlocked Mode changed since it was read. Refresh and retry.");
  error.name = "RevisionMismatchError";
  error.code = "REVISION_MISMATCH";
  error.revision = current?.revision;
  error.current = current;
  return error;
}

export function UnlockedModePresetActiveError(current) {
  const error = new Error("Disable Unlocked Mode before changing legacy tuning.");
  error.name = "UnlockedModePresetActiveError";
  error.code = "PRESET_ACTIVE";
  error.revision = current?.revision;
  error.current = current;
  return error;
}

export function tuningMismatches(current = {}, expected = UNLOCKED_MODE_V1.tuning) {
  return Object.keys(expected).filter((key) => !sameValue(current[key], expected[key]));
}

/**
 * Reversibly enable the preset. Calling this repeatedly while enabled keeps
 * the original snapshot, even if tuning drifted after the first activation.
 * With expectedRevision, the comparison and every write share one profile lock.
 */
export function activateUnlockedMode(dshHome, runtime = undefined, options = {}) {
  const home = resolveHome(dshHome);
  return withTuningLock(home, (tx) => {
    const state = readUnlockedMode(home);
    const current = tx.read();
    const before = describeUnlockedMode(state, current, runtime);
    assertExpectedRevision(before, options?.expectedRevision);
    const mismatched = tuningMismatches(current);
    let afterState = state;
    if (!state.enabled || mismatched.length > 0) {
      const generation = nextGeneration(state);
      afterState = !state.enabled
        ? {
            schema: UNLOCKED_MODE_SCHEMA,
            enabled: true,
            activatedAt: new Date().toISOString(),
            snapshot: { tuning: clone(current) },
            generation,
          }
        : { ...state, generation };
      let targetTuning = null;
      if (mismatched.length > 0) {
        const patch = {};
        for (const key of mismatched) patch[key] = clone(UNLOCKED_MODE_V1.tuning[key]);
        targetTuning = { ...current, ...patch };
      }
      commitUnlockedTransition(home, {
        operation: state.enabled ? "repair" : "enable",
        baseGeneration: state.generation,
        targetGeneration: generation,
        targetState: afterState,
        targetTuning,
        onTransitionStep: options?.onTransitionStep,
      });
      if (targetTuning !== null) {
        recordTuningChanges(current, targetTuning, tx.read(), home);
      }
    }
    const after = describeUnlockedMode(afterState, tx.read(), runtime);
    return { ...after, changed: after.revision !== before.revision };
  }, { onTransitionStep: options?.onTransitionStep });
}

/** Restore the last pre-activation tuning snapshot. Idempotent when Off. */
export function deactivateUnlockedMode(dshHome, runtime = undefined, options = {}) {
  const home = resolveHome(dshHome);
  return withTuningLock(home, (tx) => {
    const state = readUnlockedMode(home);
    const current = tx.read();
    const before = describeUnlockedMode(state, current, runtime);
    assertExpectedRevision(before, options?.expectedRevision);
    if (!state.enabled) return { ...before, changed: false };
    const next = {
      schema: UNLOCKED_MODE_SCHEMA,
      enabled: false,
      activatedAt: null,
      snapshot: null,
      generation: nextGeneration(state),
      deactivatedAt: new Date().toISOString(),
    };
    // Publish Off first, then restore the snapshot. The durable intent makes
    // both writes roll forward if the process or filesystem fails between them.
    const targetTuning = { ...current, ...clone(state.snapshot.tuning) };
    commitUnlockedTransition(home, {
      operation: "disable",
      baseGeneration: state.generation,
      targetGeneration: next.generation,
      targetState: next,
      targetTuning,
      onTransitionStep: options?.onTransitionStep,
    });
    recordTuningChanges(current, targetTuning, tx.read(), home);
    const after = describeUnlockedMode(next, tx.read(), runtime);
    return { ...after, changed: after.revision !== before.revision };
  }, { onTransitionStep: options?.onTransitionStep });
}

/**
 * Repair drift while the preset is enabled. Called at plugin startup and safe
 * to call repeatedly. Never overwrites the rollback snapshot.
 */
export function reconcileUnlockedMode(dshHome, runtime = undefined, options = {}) {
  const home = resolveHome(dshHome);
  return withTuningLock(home, (tx) => {
    const state = readUnlockedMode(home);
    const current = tx.read();
    const before = describeUnlockedMode(state, current, runtime);
    if (!state.enabled) return { ...before, changed: false };
    const mismatched = tuningMismatches(current);
    if (mismatched.length > 0) {
      const next = { ...state, generation: nextGeneration(state) };
      const patch = {};
      for (const key of mismatched) patch[key] = clone(UNLOCKED_MODE_V1.tuning[key]);
      const targetTuning = { ...current, ...patch };
      commitUnlockedTransition(home, {
        operation: "repair",
        baseGeneration: state.generation,
        targetGeneration: next.generation,
        targetState: next,
        targetTuning,
        onTransitionStep: options?.onTransitionStep,
      });
      recordTuningChanges(current, targetTuning, tx.read(), home);
      const after = describeUnlockedMode(next, tx.read(), runtime);
      return { ...after, changed: after.revision !== before.revision };
    }
    return { ...before, changed: false };
  }, { onTransitionStep: options?.onTransitionStep });
}

function assertExpectedRevision(current, expectedRevision) {
  if (expectedRevision !== undefined && expectedRevision !== current.revision) {
    throw RevisionMismatchError(current);
  }
}

/**
 * Guard and mutate legacy tuning under the same profile lock used by preset
 * transitions. The callback receives the already-locked write function. If a
 * caller supplies expectedRevision, a stale token performs no write.
 */
export function mutateLegacyTuning(dshHome, callback, options = {}) {
  if (typeof callback !== "function") throw new TypeError("callback must be a function");
  const home = resolveHome(dshHome);
  return withTuningLock(home, (tx) => {
    const state = readUnlockedMode(home);
    const before = describeUnlockedMode(state, tx.read(), options?.runtime);
    assertExpectedRevision(before, options?.expectedRevision);
    if (state.enabled) throw UnlockedModePresetActiveError(before);
    const result = callback(tx.write);
    const after = describeUnlockedMode(readUnlockedMode(home), tx.read(), options?.runtime);
    return { result, revision: after.revision, changed: after.revision !== before.revision };
  }, { onTransitionStep: options?.onTransitionStep });
}

/**
 * Evaluate persisted configuration and, when supplied, live hook attachment.
 * Runtime is deliberately explicit: HTTP status must not report "active" when
 * the host denied a hook installation.
 */
export function evaluateUnlockedMode(dshHome, runtime = undefined, options = {}) {
  const home = resolveHome(dshHome);
  return withTuningLock(
    home,
    (tx) => describeUnlockedMode(readUnlockedMode(home), tx.read(), runtime),
    { onTransitionStep: options?.onTransitionStep },
  );
}

function describeUnlockedMode(state, current, runtime) {
  const mismatched = tuningMismatches(current);
  const tuningActive = mismatched.length === 0;
  // Disk state alone cannot prove that this process registered the stream
  // hook, prompt sections, or event listeners. Attachment is explicit: a
  // missing runtime is reported as not attached, never inferred from tuning.
  const observed = runtime && typeof runtime === "object" ? runtime : null;
  const attached = {
    hooks: observed?.hooksAttached === true,
    steering: observed?.steeringAttached === true,
    guard: observed?.guardAttached === true,
    budget: Boolean(observed?.coordinator),
  };
  const layers = {
    steering: Boolean(
      state.enabled &&
        tuningActive &&
        current.boost === true &&
        attached.steering,
    ),
    refusalRetry: Boolean(state.enabled && tuningActive && current.refusalRetry === true && attached.hooks),
    refusalGuard: Boolean(state.enabled && tuningActive && attached.guard),
    correctionBudget: Boolean(
      state.enabled &&
        tuningActive &&
        attached.budget &&
        ((current.refusalRetry === true && attached.hooks) || attached.guard),
    ),
  };

  let status = "off";
  if (state.enabled) {
    if (!tuningActive) status = "partial";
    else if (!attached.hooks || !attached.steering || !attached.guard || !attached.budget) status = "restart_required";
    else status = "active";
  }

  return {
    schema: state.schema,
    preset: UNLOCKED_MODE_V1.preset,
    profile: UNLOCKED_MODE_V1.profile,
    status,
    enabled: state.enabled,
    tuningActive,
    mismatchedTuning: mismatched,
    snapshotPresent: Boolean(state.snapshot?.tuning),
    activatedAt: state.activatedAt || null,
    correctionLimit: UNLOCKED_MODE_V1.correctionLimit,
    revision: unlockedModeRevisionFrom(state, current),
    layers,
    attached,
  };
}

export function isUnlockedModeEnabled(dshHome) {
  try {
    const home = resolveHome(dshHome);
    if (fs.lstatSync(unlockedIntentFile(home), { throwIfNoEntry: false })) {
      // A durable intent owns the files until recovery completes. Never report
      // a partially published enable/disable as the final runtime state.
      return withTuningLock(home, () => readUnlockedMode(home).enabled);
    }
    return readUnlockedMode(dshHome).enabled;
  } catch {
    return false;
  }
}
